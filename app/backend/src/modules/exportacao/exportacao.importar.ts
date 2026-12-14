import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z, ZodError } from "zod";
import { prisma } from "../../config/database";
import { erroConflito, erroRequisicao } from "../../shared/errors";
import { normalizarNome } from "../parametros/parametros.conjuntos";
import { backupSchema, MSG_NAO_E_BACKUP, type Backup } from "./exportacao.types";

// ─── Restaurar backup (POST /exportacao/backup/importar) ─────────────────────
// Traz de volta o arquivo de GET /exportacao/backup para uma conta SEM
// colônias, avaliações nem colheitas (parâmetros e meliponário podem existir).
//
// Regras:
// - Valida tudo antes de gravar: o formato (schema) e as relações internas
//   (avaliação de colônia ausente, parâmetro sem par etc.). Erro = 400 com o
//   registro e o campo; nada é gravado.
// - Grava numa transação só: ou o backup inteiro entra, ou nada.
// - Nada é recalculado: score, status, clima, protocolo e histórico de status
//   entram como vieram (sem busca de clima). Por isso não passa pelos services
//   de create (que geram código, exigem parâmetro ativo, buscam clima e limitam
//   a data). Os códigos das colônias são mantidos.
// - Ids novos para todos os registros, com as relações remapeadas.
// - `createdAt` original; `updatedAt` = agora, para o pull incremental do PWA
//   trazer tudo. Exceção: o histórico de status (fora do pull) mantém o
//   `updatedAt`, que indica uma entrada corrigida.
// - Parâmetros casados pelo nome normalizado (regra de parametros.conjuntos.ts):
//   o que já existe na conta fica com os critérios da conta (reativado se o do
//   backup estava ativo); os demais são criados, inclusive os inativos.
// - Espécies pelo código Kew; código fora do catálogo = colônia sem espécie
//   (listada no resumo). Protocolos casados pelo hash.
// - Meliponário: o da conta é mantido; sem ele, entra o do backup.
// - Fotos não entram (os arquivos não estão no JSON): só são contadas.
// - Nunca altera e-mail, nome ou senha da conta.

export const MSG_CONTA_COM_DADOS = "Só dá para restaurar um backup numa conta sem colônias, avaliações nem colheitas.";

export interface ResumoImportacao {
  colonias: number;
  avaliacoes: number;
  producoes: number;
  historicoStatus: number;
  protocolos: { criados: number; existentes: number };
  parametros: { criados: string[]; existentes: string[]; reativados: string[] };
  meliponario: "importado" | "mantido" | "ausente";
  // Registradas no backup, mas não importadas (os arquivos não vêm no JSON).
  fotosNaoImportadas: number;
  // Códigos Kew que não estão no catálogo desta instalação.
  especiesIgnoradas: string[];
  // Colônias gravadas sem espécie por causa disso (códigos das colônias).
  coloniasSemEspecie: string[];
}

// Máximo de problemas devolvidos num 400 (o arquivo pode ter milhares).
const MAX_PROBLEMAS = 10;
// Linhas por INSERT (abaixo do limite de parâmetros do Postgres).
const LOTE = 1000;
// Um backup grande grava milhares de linhas: mais que os 5 s padrão do Prisma.
const OPCOES_TRANSACAO = { timeout: 120_000, maxWait: 10_000 };

type Caminho = PropertyKey[];

const rotulo = (caminho: Caminho) =>
  caminho.reduce<string>((acc, p) => (typeof p === "number" ? `${acc}[${p}]` : acc ? `${acc}.${String(p)}` : String(p)), "");

// 400 no formato do error handler para Zod (`detalhes: [{ campo, mensagem }]`).
// A mensagem já traz o registro e o campo: a tela mostra só a mensagem.
function erroValidacao(problemas: { caminho: Caminho; mensagem: string }[]): ZodError {
  return new ZodError(
    problemas.slice(0, MAX_PROBLEMAS).map(({ caminho, mensagem }) => ({
      code: "custom" as const,
      path: caminho as (string | number)[],
      message: `${rotulo(caminho)}: ${mensagem}`,
      input: undefined,
    }))
  );
}

function ehBackup(corpo: unknown): boolean {
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return false;
  const meta = (corpo as { metadados?: unknown }).metadados as { fonte?: unknown; recurso?: unknown } | null | undefined;
  return !!meta && typeof meta === "object" && meta.fonte === "Corbicula" && meta.recurso === "backup";
}

// Relações internas do arquivo. Cada problema aponta o registro e o campo.
export function conferirRelacoes(b: Backup): { caminho: Caminho; mensagem: string }[] {
  const problemas: { caminho: Caminho; mensagem: string }[] = [];
  const problema = (caminho: Caminho, mensagem: string) => problemas.push({ caminho, mensagem });

  // Chave repetida na lista; devolve as chaves vistas.
  const unicos = <T>(lista: T[], base: Caminho, campo: string, chave: (r: T) => string, descricao: (r: T) => string) => {
    const vistos = new Set<string>();
    lista.forEach((r, i) => {
      const k = chave(r);
      if (vistos.has(k)) problema([...base, i, campo], `${descricao(r)} repetido no arquivo.`);
      vistos.add(k);
    });
    return vistos;
  };
  const ids = <T extends { id: string }>(lista: T[], colecao: string) =>
    unicos(lista, [colecao], "id", (r) => r.id, (r) => `id "${r.id}"`);

  const colonias = ids(b.colonias, "colonias");
  const parametros = ids(b.parametros, "parametros");
  const protocolos = ids(b.protocolos, "protocolos");
  ids(b.avaliacoes, "avaliacoes");
  ids(b.producoes, "producoes");
  ids(b.historicoStatus, "historicoStatus");
  unicos(b.colonias, ["colonias"], "codigo", (c) => c.codigo, (c) => `código "${c.codigo}"`);
  unicos(b.parametros, ["parametros"], "nome", (p) => normalizarNome(p.nome), (p) => `parâmetro "${p.nome}"`);
  unicos(b.protocolos, ["protocolos"], "hash", (p) => p.hash, (p) => `hash "${p.hash}"`);
  b.parametros.forEach((p, i) =>
    unicos(
      p.criteriosEspecie,
      ["parametros", i, "criteriosEspecie"],
      "especie",
      (c) => c.especie.codigo.toUpperCase(),
      (c) => `critério da espécie "${c.especie.codigo}"`
    )
  );

  const colonia = (caminho: Caminho, id: string | null | undefined, papel: string) => {
    if (id != null && !colonias.has(id)) problema(caminho, `${papel} "${id}" não está nas colônias do arquivo.`);
  };

  b.colonias.forEach((c, i) => {
    colonia(["colonias", i, "coloniaMaeId"], c.coloniaMaeId, "a colônia mãe");
    colonia(["colonias", i, "coloniaDoadoraCampeirasId"], c.coloniaDoadoraCampeirasId, "a colônia doadora");
  });

  b.avaliacoes.forEach((a, i) => {
    colonia(["avaliacoes", i, "coloniaId"], a.coloniaId, "a colônia");
    if (a.protocoloId != null && !protocolos.has(a.protocoloId)) {
      problema(["avaliacoes", i, "protocoloId"], `o protocolo "${a.protocoloId}" não está nos protocolos do arquivo.`);
    }
    const avaliados = new Set<string>();
    a.parametros.forEach((p, j) => {
      const caminho = ["avaliacoes", i, "parametros", j, "parametroId"];
      if (!parametros.has(p.parametroId)) problema(caminho, `o parâmetro "${p.parametroId}" não está nos parâmetros do arquivo.`);
      else if (avaliados.has(p.parametroId)) problema(caminho, `o parâmetro "${p.parametroId}" aparece duas vezes na avaliação.`);
      avaliados.add(p.parametroId);
    });
  });

  b.producoes.forEach((p, i) => colonia(["producoes", i, "coloniaId"], p.coloniaId, "a colônia"));
  b.historicoStatus.forEach((h, i) => colonia(["historicoStatus", i, "coloniaId"], h.coloniaId, "a colônia"));

  return problemas;
}

async function emLotes<T>(linhas: T[], gravar: (lote: T[]) => Promise<unknown>) {
  for (let i = 0; i < linhas.length; i += LOTE) await gravar(linhas.slice(i, i + LOTE));
}

export async function importarBackup(userId: string, corpo: unknown): Promise<ResumoImportacao> {
  if (!ehBackup(corpo)) throw erroRequisicao(MSG_NAO_E_BACKUP);

  const lido = backupSchema.safeParse(corpo, { error: z.locales.pt().localeError });
  if (!lido.success) {
    throw erroValidacao(lido.error.issues.map((i) => ({ caminho: i.path, mensagem: i.message })));
  }
  const b = lido.data;
  const problemas = conferirRelacoes(b);
  if (problemas.length) throw erroValidacao(problemas);

  // Catálogo fixo (seed): lido fora da transação.
  const codigos = [
    ...new Set([
      ...b.colonias.flatMap((c) => (c.especie ? [c.especie.codigo.toUpperCase()] : [])),
      ...b.parametros.flatMap((p) => p.criteriosEspecie.map((c) => c.especie.codigo.toUpperCase())),
    ]),
  ];
  const especies = codigos.length
    ? await prisma.especie.findMany({ where: { codigo: { in: codigos } }, select: { id: true, codigo: true } })
    : [];
  const especiePorCodigo = new Map(especies.map((e) => [e.codigo, e.id]));
  const especiesIgnoradas = new Set<string>();
  const especieId = (codigo: string) => {
    const id = especiePorCodigo.get(codigo.toUpperCase());
    if (!id) especiesIgnoradas.add(codigo.toUpperCase());
    return id ?? null;
  };

  const agora = new Date();

  return prisma.$transaction(async (tx) => {
    // Trava a conta: duas importações simultâneas não passam juntas pela
    // conferência de conta vazia.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;

    const daConta = { colonia: { userId } };
    const temDados =
      (await tx.colonia.count({ where: { userId } })) > 0 ||
      (await tx.avaliacao.count({ where: daConta })) > 0 ||
      (await tx.producao.count({ where: daConta })) > 0;
    if (temDados) throw erroConflito(MSG_CONTA_COM_DADOS);

    // ── Meliponário ────────────────────────────────────────────────────────
    let meliponario: ResumoImportacao["meliponario"] = "ausente";
    if (await tx.meliponario.findUnique({ where: { userId }, select: { id: true } })) {
      meliponario = "mantido";
    } else if (b.usuario?.meliponario) {
      const m = b.usuario.meliponario;
      await tx.meliponario.create({
        data: {
          userId,
          nome: m.nome,
          endereco: m.endereco ?? null,
          cidade: m.cidade ?? null,
          estado: m.estado ?? null,
          latitude: m.latitude ?? null,
          longitude: m.longitude ?? null,
          bioma: m.bioma ?? null,
          areaTotal: m.areaTotal ?? null,
          createdAt: m.createdAt ?? agora,
          updatedAt: agora,
        },
      });
      meliponario = "importado";
    }

    // ── Parâmetros (+ critérios por espécie) ────────────────────────────────
    const resumoParametros: ResumoImportacao["parametros"] = { criados: [], existentes: [], reativados: [] };
    const atuais = await tx.parametro.findMany({ where: { userId } });
    const atualPorNome = new Map(atuais.map((p) => [normalizarNome(p.nome), p]));
    // Conta sem parâmetros: a ordem do backup; senão, os novos vão para o fim.
    const manterOrdem = atuais.length === 0;
    let proximaOrdem = atuais.reduce((max, p) => Math.max(max, p.ordem), 0) + 1;
    const idParametro = new Map<string, string>();
    const reativar: string[] = [];
    const novosParametros: Prisma.ParametroCreateManyInput[] = [];
    const novosCriterios: Prisma.ParametroEspecieCreateManyInput[] = [];

    for (const p of b.parametros) {
      const existente = atualPorNome.get(normalizarNome(p.nome));
      if (existente) {
        idParametro.set(p.id, existente.id);
        resumoParametros.existentes.push(existente.nome);
        if (p.ativo && !existente.ativo) {
          reativar.push(existente.id);
          resumoParametros.reativados.push(existente.nome);
        }
        continue;
      }
      const id = randomUUID();
      idParametro.set(p.id, id);
      novosParametros.push({
        id,
        userId,
        nome: p.nome,
        ordem: manterOrdem ? p.ordem : proximaOrdem++,
        criterioBom: p.criterioBom,
        criterioMedio: p.criterioMedio,
        criterioRuim: p.criterioRuim,
        ativo: p.ativo,
        createdAt: p.createdAt ?? agora,
        updatedAt: agora,
      });
      for (const c of p.criteriosEspecie) {
        const especie = especieId(c.especie.codigo);
        if (!especie) continue;
        novosCriterios.push({
          parametroId: id,
          especieId: especie,
          criterioBom: c.criterioBom,
          criterioMedio: c.criterioMedio,
          criterioRuim: c.criterioRuim,
          createdAt: c.createdAt ?? agora,
          updatedAt: agora,
        });
      }
      resumoParametros.criados.push(p.nome);
    }
    await emLotes(novosParametros, (data) => tx.parametro.createMany({ data }));
    await emLotes(novosCriterios, (data) => tx.parametroEspecie.createMany({ data }));
    if (reativar.length) await tx.parametro.updateMany({ where: { id: { in: reativar } }, data: { ativo: true } });

    // ── Protocolos (casados pelo hash) ──────────────────────────────────────
    const protocolosAtuais = b.protocolos.length
      ? await tx.protocolo.findMany({
          where: { userId, hash: { in: b.protocolos.map((p) => p.hash) } },
          select: { id: true, hash: true },
        })
      : [];
    const protocoloPorHash = new Map(protocolosAtuais.map((p) => [p.hash, p.id]));
    const idProtocolo = new Map<string, string>();
    const novosProtocolos: Prisma.ProtocoloCreateManyInput[] = [];
    for (const p of b.protocolos) {
      const existente = protocoloPorHash.get(p.hash);
      if (existente) {
        idProtocolo.set(p.id, existente);
        continue;
      }
      const id = randomUUID();
      idProtocolo.set(p.id, id);
      novosProtocolos.push({
        id,
        userId,
        hash: p.hash,
        conteudo: p.conteudo as Prisma.InputJsonObject,
        templateCodigo: p.templateCodigo ?? null,
        templateVersao: p.templateVersao ?? null,
        createdAt: p.createdAt ?? agora,
      });
    }
    await emLotes(novosProtocolos, (data) => tx.protocolo.createMany({ data }));

    // ── Colônias (mãe e doadora numa segunda passada) ───────────────────────
    const idColonia = new Map(b.colonias.map((c) => [c.id, randomUUID()]));
    const coloniasSemEspecie: string[] = [];
    const novasColonias: Prisma.ColoniaCreateManyInput[] = b.colonias.map((c) => {
      const especie = c.especie ? especieId(c.especie.codigo) : null;
      if (c.especie && !especie) coloniasSemEspecie.push(c.codigo);
      return {
        id: idColonia.get(c.id)!,
        userId,
        codigo: c.codigo,
        dataEntrada: c.dataEntrada,
        origem: c.origem,
        tipoCaixa: c.tipoCaixa,
        dimensoesCaixa: c.dimensoesCaixa ? JSON.stringify(c.dimensoesCaixa) : null,
        localizacao: c.localizacao ?? null,
        latitude: c.latitude ?? null,
        longitude: c.longitude ?? null,
        observacoes: c.observacoes ?? null,
        status: c.status,
        statusDesde: c.statusDesde ?? null,
        motivoStatus: c.motivoStatus ?? null,
        motivoStatusDetalhe: c.motivoStatusDetalhe ?? null,
        frequenciaInspecaoDias: c.frequenciaInspecaoDias ?? null,
        especieId: especie,
        createdAt: c.createdAt ?? agora,
        updatedAt: agora,
      };
    });
    await emLotes(novasColonias, (data) => tx.colonia.createMany({ data }));
    for (const c of b.colonias) {
      if (c.coloniaMaeId == null && c.coloniaDoadoraCampeirasId == null) continue;
      await tx.colonia.update({
        where: { id: idColonia.get(c.id)! },
        data: {
          coloniaMaeId: c.coloniaMaeId != null ? idColonia.get(c.coloniaMaeId)! : null,
          coloniaDoadoraCampeirasId: c.coloniaDoadoraCampeirasId != null ? idColonia.get(c.coloniaDoadoraCampeirasId)! : null,
          updatedAt: agora,
        },
      });
    }

    // ── Histórico de status ─────────────────────────────────────────────────
    await emLotes(
      b.historicoStatus.map((h) => ({
        coloniaId: idColonia.get(h.coloniaId)!,
        statusAnterior: h.statusAnterior ?? null,
        statusNovo: h.statusNovo,
        dataPercebida: h.dataPercebida,
        motivo: h.motivo ?? null,
        motivoDetalhe: h.motivoDetalhe ?? null,
        createdAt: h.createdAt ?? agora,
        updatedAt: h.updatedAt ?? h.createdAt ?? agora,
      })),
      (data) => tx.coloniaStatusHistorico.createMany({ data })
    );

    // ── Avaliações (+ parâmetros avaliados) ─────────────────────────────────
    const avaliacoes: Prisma.AvaliacaoCreateManyInput[] = [];
    const avaliados: Prisma.AvaliacaoParametroCreateManyInput[] = [];
    for (const a of b.avaliacoes) {
      const id = randomUUID();
      avaliacoes.push({
        id,
        coloniaId: idColonia.get(a.coloniaId)!,
        protocoloId: a.protocoloId != null ? idProtocolo.get(a.protocoloId)! : null,
        dataAvaliacao: a.dataAvaliacao,
        duracaoMinutos: a.duracaoMinutos ?? null,
        temperatura: a.temperatura ?? null,
        umidade: a.umidade ?? null,
        condicaoClimatica: a.condicaoClimatica ?? null,
        observacoesGerais: a.observacoesGerais ?? null,
        acoesTomadas: a.acoesTomadas?.length ? JSON.stringify(a.acoesTomadas) : null,
        motivoInspecao: a.motivoInspecao ?? null,
        motivoInspecaoDetalhe: a.motivoInspecaoDetalhe ?? null,
        motivosAcoes: a.motivosAcoes ?? Prisma.DbNull,
        climaFonte: a.climaFonte ?? null,
        scoreGeral: a.scoreGeral,
        statusGeral: a.statusGeral,
        createdAt: a.createdAt ?? agora,
        updatedAt: agora,
      });
      for (const p of a.parametros) {
        avaliados.push({
          avaliacaoId: id,
          parametroId: idParametro.get(p.parametroId)!,
          classificacao: p.classificacao,
          valorNumerico: p.valorNumerico ?? null,
          observacoes: p.observacoes ?? null,
          createdAt: p.createdAt ?? a.createdAt ?? agora,
        });
      }
    }
    await emLotes(avaliacoes, (data) => tx.avaliacao.createMany({ data }));
    await emLotes(avaliados, (data) => tx.avaliacaoParametro.createMany({ data }));

    // ── Colheitas ───────────────────────────────────────────────────────────
    await emLotes(
      b.producoes.map((p) => ({
        coloniaId: idColonia.get(p.coloniaId)!,
        dataColheita: p.dataColheita,
        tipoProduto: p.tipoProduto,
        quantidade: p.quantidade,
        unidade: p.unidade,
        caracteristicas: p.caracteristicas ? JSON.stringify(p.caracteristicas) : null,
        observacoes: p.observacoes ?? null,
        createdAt: p.createdAt ?? agora,
        updatedAt: agora,
      })),
      (data) => tx.producao.createMany({ data })
    );

    return {
      colonias: b.colonias.length,
      avaliacoes: b.avaliacoes.length,
      producoes: b.producoes.length,
      historicoStatus: b.historicoStatus.length,
      protocolos: { criados: novosProtocolos.length, existentes: b.protocolos.length - novosProtocolos.length },
      parametros: resumoParametros,
      meliponario,
      fotosNaoImportadas: b.fotos.length,
      especiesIgnoradas: [...especiesIgnoradas].sort(),
      coloniasSemEspecie,
    };
  }, OPCOES_TRANSACAO);
}
