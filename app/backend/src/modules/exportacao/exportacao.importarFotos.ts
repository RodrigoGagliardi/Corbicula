import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/database";
import { env } from "../../shared/env";
import { erroConflito, erroGrandeDemais, erroRequisicao } from "../../shared/errors";
import { apagarArquivos } from "../fotos/fotos.service";
import { EXTENSOES_POR_MIME, TAMANHO_MAX_BYTES } from "../fotos/fotos.types";
import { normalizarNome } from "../parametros/parametros.conjuntos";
import { INDICE_FOTOS } from "./exportacao.service";
import { abrirZip, ErroZip, type EntradaZip, type ZipAberto } from "./zip";

// ─── Restaurar fotos (POST /exportacao/fotos/importar) ───────────────────────
// Traz de volta as imagens do zip de GET /exportacao/fotos para uma conta SEM
// fotos (em geral, uma conta restaurada do backup, com ids novos).
//
// Regras:
// - O zip vai para um arquivo temporário sob UPLOADS_DIR (nunca inteiro na
//   memória) e é apagado ao fim, com sucesso ou erro. Leitura pelo diretório
//   central (zip.ts): STORE ou deflate, CRC conferido, teto de 5 MB por foto
//   descomprimida (o de POST /fotos).
// - O índice fotos.json diz a que registro cada imagem pertence. O casamento
//   usa os dados do registro, nunca os ids antigos: colônia pelo código;
//   avaliação pela colônia + data exata; parâmetro avaliado pelo nome
//   normalizado (sem maiúsculas/acentos) dentro da avaliação; colheita pela
//   colônia + data exata + produto. Foto só da colônia casa só pela colônia.
//   Sempre só entre os registros da conta (userId).
// - As que casam entram; as outras voltam em `ignoradas` com o motivo. Nenhum
//   registro é recriado.
// - Tipo (JPEG/PNG/WebP) conferido pelos bytes iniciais; ids e nomes de arquivo
//   novos; legenda e createdAt do índice mantidos; tamanhoKb recalculado.
// - Arquivos gravados antes das linhas, numa transação só; se ela falhar, os
//   arquivos são apagados. A conferência de "conta sem fotos" se repete dentro
//   da transação (com a conta travada).

export const MSG_CONTA_COM_FOTOS = "A conta já tem fotos: restaurar só é possível numa conta sem fotos.";
export const MSG_NAO_E_ZIP_FOTOS = "O arquivo não é um zip de fotos do Corbicula.";

export const MOTIVOS_IGNORADA = {
  colonia: "Colônia não encontrada",
  avaliacao: "Avaliação não encontrada",
  parametro: "Parâmetro não encontrado",
  colheita: "Colheita não encontrada",
  ambiguo: "Mais de um registro igual",
  ausente: "Arquivo ausente no zip",
  tipo: "Tipo de arquivo inválido (aceitos: JPEG, PNG e WebP)",
  tamanho: "Arquivo maior que 5 MB",
  corrompido: "Arquivo corrompido no zip",
} as const;

export interface FotoIgnorada {
  arquivo: string;
  motivo: string;
}

export interface ResumoImportacaoFotos {
  importadas: number;
  ignoradas: FotoIgnorada[];
  // Fotos que já não tinham o arquivo quando o zip foi exportado (`ausentes` do
  // índice): não estão no zip e não voltam.
  ausentesNaExportacao: number;
}

// Temporário de uma importação interrompida (o processo morreu no meio): apagado
// na próxima importação. Nunca um mais novo, que pode ser de uma em andamento.
export const IDADE_MAX_TEMPORARIO_MS = 24 * 60 * 60 * 1000;
const TEMPORARIO = /^importar-fotos-.*\.zip$/;

// Objeto (e não constantes soltas) para os testes poderem baixar os limites.
export const LIMITES_IMPORTAR_FOTOS = {
  zipBytes: 4 * 1024 ** 3, // o zip sem ZIP64 não passa de 4 GB
  indiceBytes: 64 * 1024 * 1024,
  fotoBytes: TAMANHO_MAX_BYTES,
};

const LOTE = 1000;
const OPCOES_TRANSACAO = { timeout: 120_000, maxWait: 10_000 };

// ─── Índice ───────────────────────────────────────────────────────────────────

const dataIso = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)))
  .transform((s) => new Date(s));

const fotoDoIndiceSchema = z
  .object({
    arquivo: z.string().min(1),
    legenda: z.string().max(300).nullish(),
    createdAt: dataIso.nullish(),
    colonia: z.object({ codigo: z.string().min(1) }),
    avaliacao: z.object({ dataAvaliacao: dataIso }).nullish(),
    parametro: z.object({ nome: z.string().min(1) }).nullish(),
    colheita: z.object({ dataColheita: dataIso, tipoProduto: z.string().min(1) }).nullish(),
  })
  .refine((f) => !(f.avaliacao && f.colheita) && (!f.parametro || f.avaliacao));

const indiceSchema = z.object({
  metadados: z.object({ fonte: z.literal("Corbicula"), recurso: z.literal("fotos") }),
  fotos: z.array(fotoDoIndiceSchema),
  ausentes: z.array(z.unknown()).optional(),
});

type FotoDoIndice = z.infer<typeof fotoDoIndiceSchema>;

// O índice na raiz do zip ou, se o conteúdo foi recompactado dentro de uma
// pasta, numa pasta só: os caminhos do índice são relativos a ela.
function acharIndice(entradas: EntradaZip[]): { indice: EntradaZip; prefixo: string } | null {
  const raiz = entradas.find((e) => e.nome === INDICE_FOTOS);
  if (raiz) return { indice: raiz, prefixo: "" };
  const emPasta = entradas.filter((e) => e.nome.endsWith(`/${INDICE_FOTOS}`));
  if (emPasta.length !== 1) return null;
  const indice = emPasta[0]!;
  return { indice, prefixo: indice.nome.slice(0, -INDICE_FOTOS.length) };
}

async function lerIndice(zip: ZipAberto) {
  const achado = acharIndice(zip.entradas);
  if (!achado) throw erroRequisicao(MSG_NAO_E_ZIP_FOTOS);
  const lido = await zip.ler(achado.indice, LIMITES_IMPORTAR_FOTOS.indiceBytes);
  if ("erro" in lido) throw erroRequisicao(MSG_NAO_E_ZIP_FOTOS);
  let json: unknown;
  try {
    // Um editor de texto pode ter gravado o índice com BOM.
    json = JSON.parse(lido.conteudo.toString("utf8").replace(/^﻿/, ""));
  } catch {
    throw erroRequisicao(MSG_NAO_E_ZIP_FOTOS);
  }
  const indice = indiceSchema.safeParse(json);
  if (!indice.success) throw erroRequisicao(MSG_NAO_E_ZIP_FOTOS);
  return { fotos: indice.data.fotos, ausentes: indice.data.ausentes?.length ?? 0, prefixo: achado.prefixo };
}

// ─── Tipo pelos bytes iniciais ────────────────────────────────────────────────

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function tipoDaImagem(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= PNG.length && b.subarray(0, PNG.length).equals(PNG)) return "image/png";
  if (b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

// ─── Casamento com os registros da conta ──────────────────────────────────────

type Vinculos = Pick<Prisma.FotoCreateManyInput, "coloniaId" | "avaliacaoId" | "avaliacaoParametroId" | "producaoId">;

async function casador(userId: string, fotos: FotoDoIndice[]) {
  const codigos = [...new Set(fotos.map((f) => f.colonia.codigo))];
  const colonias = await prisma.colonia.findMany({
    where: { userId, codigo: { in: codigos } },
    select: { id: true, codigo: true },
  });
  const idsColonias = colonias.map((c) => c.id);
  const [avaliacoes, producoes] = await Promise.all([
    prisma.avaliacao.findMany({
      where: { coloniaId: { in: idsColonias }, colonia: { userId } },
      select: {
        id: true,
        coloniaId: true,
        dataAvaliacao: true,
        parametros: { select: { id: true, parametro: { select: { nome: true } } } },
      },
    }),
    prisma.producao.findMany({
      where: { coloniaId: { in: idsColonias }, colonia: { userId } },
      select: { id: true, coloniaId: true, dataColheita: true, tipoProduto: true },
    }),
  ]);

  const agrupar = <T>(lista: T[], chave: (r: T) => string) => {
    const mapa = new Map<string, T[]>();
    for (const r of lista) mapa.set(chave(r), [...(mapa.get(chave(r)) ?? []), r]);
    return mapa;
  };
  const coloniaPorCodigo = new Map(colonias.map((c) => [c.codigo, c.id]));
  const avaliacoesPorChave = agrupar(avaliacoes, (a) => `${a.coloniaId}|${a.dataAvaliacao.getTime()}`);
  const producoesPorChave = agrupar(producoes, (p) => `${p.coloniaId}|${p.dataColheita.getTime()}|${p.tipoProduto}`);

  // O vínculo da foto, ou o motivo de ela ficar de fora.
  return (f: FotoDoIndice): Vinculos | { motivo: string } => {
    const coloniaId = coloniaPorCodigo.get(f.colonia.codigo);
    if (!coloniaId) return { motivo: MOTIVOS_IGNORADA.colonia };

    if (f.avaliacao) {
      const achadas = avaliacoesPorChave.get(`${coloniaId}|${f.avaliacao.dataAvaliacao.getTime()}`) ?? [];
      if (achadas.length === 0) return { motivo: MOTIVOS_IGNORADA.avaliacao };
      if (achadas.length > 1) return { motivo: MOTIVOS_IGNORADA.ambiguo };
      const avaliacao = achadas[0]!;
      let avaliacaoParametroId: string | null = null;
      if (f.parametro) {
        const nome = normalizarNome(f.parametro.nome);
        const avaliados = avaliacao.parametros.filter((p) => normalizarNome(p.parametro.nome) === nome);
        if (avaliados.length === 0) return { motivo: MOTIVOS_IGNORADA.parametro };
        if (avaliados.length > 1) return { motivo: MOTIVOS_IGNORADA.ambiguo };
        avaliacaoParametroId = avaliados[0]!.id;
      }
      return { coloniaId, avaliacaoId: avaliacao.id, avaliacaoParametroId, producaoId: null };
    }

    if (f.colheita) {
      const achadas =
        producoesPorChave.get(`${coloniaId}|${f.colheita.dataColheita.getTime()}|${f.colheita.tipoProduto}`) ?? [];
      if (achadas.length === 0) return { motivo: MOTIVOS_IGNORADA.colheita };
      if (achadas.length > 1) return { motivo: MOTIVOS_IGNORADA.ambiguo };
      return { coloniaId, avaliacaoId: null, avaliacaoParametroId: null, producaoId: achadas[0]!.id };
    }

    return { coloniaId, avaliacaoId: null, avaliacaoParametroId: null, producaoId: null };
  };
}

// ─── Importação ───────────────────────────────────────────────────────────────

async function contaTemFotos(userId: string, cliente: Pick<typeof prisma, "foto"> = prisma): Promise<boolean> {
  return (await cliente.foto.count({ where: { colonia: { userId } } })) > 0;
}

// Antes de receber o zip: uma conta com fotos não precisa enviar gigabytes para
// ouvir o 409.
export async function conferirContaSemFotos(userId: string): Promise<void> {
  if (await contaTemFotos(userId)) throw erroConflito(MSG_CONTA_COM_FOTOS);
}

const formatarLimite = (bytes: number) => {
  if (bytes >= 1024 ** 3) return `${Math.round(bytes / 1024 ** 3)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

async function importarDoArquivo(userId: string, caminhoZip: string): Promise<ResumoImportacaoFotos> {
  let zip: ZipAberto;
  try {
    zip = await abrirZip(caminhoZip);
  } catch (err) {
    if (err instanceof ErroZip) throw erroRequisicao(err.message);
    throw err;
  }

  const gravadas: string[] = []; // urls dos arquivos já escritos
  try {
    const { fotos, ausentes, prefixo } = await lerIndice(zip);
    const entradaPorNome = new Map<string, EntradaZip>();
    for (const e of zip.entradas) if (!entradaPorNome.has(e.nome)) entradaPorNome.set(e.nome, e);
    const vincular = await casador(userId, fotos);

    const dir = path.join(env.UPLOADS_DIR, "fotos");
    await mkdir(dir, { recursive: true });
    const agora = new Date();
    const novas: Prisma.FotoCreateManyInput[] = [];
    const ignoradas: FotoIgnorada[] = [];
    const ignorar = (f: FotoDoIndice, motivo: string) => ignoradas.push({ arquivo: f.arquivo, motivo });

    // Uma imagem na memória por vez.
    for (const f of fotos) {
      const vinculos = vincular(f);
      if ("motivo" in vinculos) {
        ignorar(f, vinculos.motivo);
        continue;
      }
      const entrada = entradaPorNome.get(prefixo + f.arquivo);
      if (!entrada) {
        ignorar(f, MOTIVOS_IGNORADA.ausente);
        continue;
      }
      const lido = await zip.ler(entrada, LIMITES_IMPORTAR_FOTOS.fotoBytes);
      if ("erro" in lido) {
        ignorar(f, lido.erro === "grande" ? MOTIVOS_IGNORADA.tamanho : MOTIVOS_IGNORADA.corrompido);
        continue;
      }
      const tipo = tipoDaImagem(lido.conteudo);
      if (!tipo) {
        ignorar(f, MOTIVOS_IGNORADA.tipo);
        continue;
      }

      const nome = `${randomUUID()}.${EXTENSOES_POR_MIME[tipo]}`;
      const url = `/uploads/fotos/${nome}`;
      gravadas.push(url);
      await writeFile(path.join(dir, nome), lido.conteudo);
      novas.push({
        id: randomUUID(),
        url,
        legenda: f.legenda ?? null,
        tamanhoKb: Math.ceil(lido.conteudo.length / 1024),
        createdAt: f.createdAt ?? agora,
        ...vinculos,
      });
    }

    if (novas.length > 0) {
      await prisma.$transaction(async (tx) => {
        // Trava a conta: duas restaurações simultâneas não passam juntas pela
        // conferência de conta sem fotos.
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
        if (await contaTemFotos(userId, tx)) throw erroConflito(MSG_CONTA_COM_FOTOS);
        for (let i = 0; i < novas.length; i += LOTE) await tx.foto.createMany({ data: novas.slice(i, i + LOTE) });
      }, OPCOES_TRANSACAO);
    }

    return { importadas: novas.length, ignoradas, ausentesNaExportacao: ausentes };
  } catch (err) {
    await apagarArquivos(gravadas);
    throw err;
  } finally {
    await zip.fechar();
  }
}

// Erros aqui nunca impedem a importação: no pior caso o arquivo fica para a próxima.
async function apagarTemporariosAntigos(dir: string): Promise<void> {
  const limite = Date.now() - IDADE_MAX_TEMPORARIO_MS;
  const nomes = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(
    nomes
      .filter((nome) => TEMPORARIO.test(nome))
      .map(async (nome) => {
        const caminho = path.join(dir, nome);
        const info = await stat(caminho).catch(() => null);
        if (info?.isFile() && info.mtimeMs < limite) await unlink(caminho).catch(() => undefined);
      })
  );
}

// Recebe o fluxo do arquivo enviado (multipart), grava no temporário e importa.
// `truncated` vem do @fastify/multipart quando o arquivo passa do limite.
export async function importarFotosZip(
  userId: string,
  fluxo: Readable & { truncated?: boolean }
): Promise<ResumoImportacaoFotos> {
  const dir = path.join(env.UPLOADS_DIR, "tmp");
  await mkdir(dir, { recursive: true });
  await apagarTemporariosAntigos(dir);
  const temporario = path.join(dir, `importar-fotos-${randomUUID()}.zip`);
  try {
    await pipeline(fluxo, createWriteStream(temporario));
    if (fluxo.truncated) {
      throw erroGrandeDemais(`Arquivo grande demais: o limite é ${formatarLimite(LIMITES_IMPORTAR_FOTOS.zipBytes)}.`);
    }
    return await importarDoArquivo(userId, temporario);
  } finally {
    await unlink(temporario).catch(() => undefined);
  }
}
