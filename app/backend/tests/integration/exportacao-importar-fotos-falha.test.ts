import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify/types/instance";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/config/database";
import {
  IDADE_MAX_TEMPORARIO_MS,
  LIMITES_IMPORTAR_FOTOS,
  MSG_CONTA_COM_FOTOS,
} from "../../src/modules/exportacao/exportacao.importarFotos";
import { env } from "../../src/shared/env";
import { criarApp, criarColonia, formFoto, formZip, montarZip, novoUsuario } from "../helpers";

// Arquivo separado: os mocks valem só aqui.
// - $transaction pode falhar no meio (depois dos INSERTs, antes do commit).
// - createWriteStream registra os caminhos, para conferir que o temporário do
//   zip foi apagado em cada desfecho (sem depender do que outros arquivos de
//   teste gravam ao mesmo tempo em UPLOADS_DIR).
// - fotoNaCorrida: id de uma colônia; uma foto é criada nela (prisma real) logo
//   antes da transação, depois da conferência inicial da rota (corrida).
const controle = vi.hoisted(() => ({ falharTransacao: false, fotoNaCorrida: null as string | null, escritos: [] as string[] }));

vi.mock("../../src/config/database", async (importOriginal) => {
  const { prisma: real } = await importOriginal<typeof import("../../src/config/database")>();
  type Transacao = (fn: (tx: unknown) => Promise<unknown>, opcoes?: unknown) => Promise<unknown>;
  const transacao = (real.$transaction as unknown as Transacao).bind(real);
  const prisma = new Proxy(real, {
    get(alvo, chave) {
      if (chave === "$transaction") {
        return async (fn: unknown, opcoes?: unknown) => {
          if (typeof fn !== "function") return (transacao as (...a: unknown[]) => unknown)(fn, opcoes);
          if (controle.fotoNaCorrida) {
            const coloniaId = controle.fotoNaCorrida;
            controle.fotoNaCorrida = null;
            await real.foto.create({ data: { url: "/uploads/fotos/corrida.jpg", coloniaId } });
          }
          if (!controle.falharTransacao) return transacao(fn as (tx: unknown) => Promise<unknown>, opcoes);
          return transacao(async (tx) => {
            await (fn as (tx: unknown) => Promise<unknown>)(tx);
            throw new Error("falha simulada no meio da transação");
          }, opcoes);
        };
      }
      const valor = Reflect.get(alvo, chave, alvo);
      return typeof valor === "function" ? valor.bind(alvo) : valor;
    },
  });
  return { prisma };
});

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  const createWriteStream = ((caminho: Parameters<typeof original.createWriteStream>[0], ...resto: unknown[]) => {
    controle.escritos.push(String(caminho));
    return (original.createWriteStream as (...a: unknown[]) => unknown)(caminho, ...resto);
  }) as typeof original.createWriteStream;
  return { ...original, default: { ...original, createWriteStream }, createWriteStream };
});

let app: FastifyInstance;

beforeAll(async () => {
  app = await criarApp();
});
afterAll(async () => {
  controle.falharTransacao = false;
  await app.close();
});
beforeEach(() => {
  controle.escritos.length = 0;
});

const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(randomUUID())]);

function zipDaColonia(codigo: string, imagens: Buffer[]) {
  const fotos = imagens.map((_, i) => ({
    arquivo: `${codigo}/${i}.jpg`,
    legenda: null,
    createdAt: "2026-05-01T08:00:00.000Z",
    colonia: { codigo },
    avaliacao: null,
    parametro: null,
    colheita: null,
  }));
  return montarZip([
    ...imagens.map((conteudo, i) => ({ nome: `${codigo}/${i}.jpg`, conteudo })),
    { nome: "fotos.json", conteudo: Buffer.from(JSON.stringify({ metadados: { fonte: "Corbicula", recurso: "fotos" }, fotos })) },
  ]);
}

// Temporários do zip criados nesta requisição: todos já apagados.
function temporarios(): string[] {
  const tmp = path.join(env.UPLOADS_DIR, "tmp");
  return controle.escritos.filter((c) => path.dirname(c) === tmp);
}

async function arquivosComConteudo(conteudos: Buffer[]): Promise<string[]> {
  const dir = path.join(env.UPLOADS_DIR, "fotos");
  const nomes = existsSync(dir) ? await readdir(dir) : [];
  const achados: string[] = [];
  for (const nome of nomes) {
    const bytes = await readFile(path.join(dir, nome)).catch(() => null);
    if (bytes && conteudos.some((c) => c.equals(bytes))) achados.push(nome);
  }
  return achados;
}

describe("restaurar fotos (zip) — falhas e temporário", () => {
  it("a transação falha no meio: nenhuma linha, nenhum arquivo novo em uploads/fotos, nenhum temporário", async () => {
    const { api, userId } = await novoUsuario(app);
    const col = await criarColonia(api);
    const imagens = [jpeg(), jpeg()];
    const zip = zipDaColonia(col.codigo, imagens);

    controle.falharTransacao = true;
    try {
      const res = await api.post("/exportacao/fotos/importar", formZip(zip));
      expect(res.status).toBe(500);
    } finally {
      controle.falharTransacao = false;
    }
    expect(await prisma.foto.count({ where: { colonia: { userId } } })).toBe(0);
    expect(await arquivosComConteudo(imagens)).toEqual([]);
    expect(temporarios()).toHaveLength(1);
    expect(temporarios().filter(existsSync)).toEqual([]);

    // Nada ficou para trás: a mesma importação passa depois.
    const ok = await api.post("/exportacao/fotos/importar", formZip(zip));
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ importadas: 2, ignoradas: [], ausentesNaExportacao: 0 });
    expect(await arquivosComConteudo(imagens)).toHaveLength(2);
  });

  it("o temporário é apagado em todo desfecho: sucesso, 400 e 413", async () => {
    const { api } = await novoUsuario(app);
    const col = await criarColonia(api);

    const ok = await api.post("/exportacao/fotos/importar", formZip(zipDaColonia(col.codigo, [])));
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ importadas: 0, ignoradas: [], ausentesNaExportacao: 0 });

    const invalido = await api.post("/exportacao/fotos/importar", formZip(Buffer.from("não sou zip")));
    expect(invalido.status).toBe(400);

    const original = LIMITES_IMPORTAR_FOTOS.zipBytes;
    LIMITES_IMPORTAR_FOTOS.zipBytes = 1024;
    try {
      const grande = await api.post("/exportacao/fotos/importar", formZip(Buffer.alloc(5000, 1)));
      expect(grande.status).toBe(413);
      expect(grande.body).toEqual({ error: "Arquivo grande demais: o limite é 1 KB." });
    } finally {
      LIMITES_IMPORTAR_FOTOS.zipBytes = original;
    }

    expect(temporarios()).toHaveLength(3);
    expect(temporarios().filter(existsSync)).toEqual([]);
  });

  it("foto criada depois da conferência inicial e antes da transação: 409 dentro da transação, nada gravado", async () => {
    const { api, userId } = await novoUsuario(app);
    const col = await criarColonia(api);
    const imagens = [jpeg(), jpeg()];

    controle.fotoNaCorrida = col.id;
    const res = await api.post("/exportacao/fotos/importar", formZip(zipDaColonia(col.codigo, imagens))).finally(() => {
      controle.fotoNaCorrida = null;
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(MSG_CONTA_COM_FOTOS);
    expect(await prisma.foto.count({ where: { colonia: { userId } } })).toBe(1);
    expect(await arquivosComConteudo(imagens)).toEqual([]);
    expect(temporarios().filter(existsSync)).toEqual([]);
  });

  it("apaga temporários de importações interrompidas há mais de 24 h; nunca os mais novos nem outros arquivos", async () => {
    const dir = path.join(env.UPLOADS_DIR, "tmp");
    await mkdir(dir, { recursive: true });
    const velho = path.join(dir, `importar-fotos-${randomUUID()}.zip`);
    const novo = path.join(dir, `importar-fotos-${randomUUID()}.zip`);
    const outro = path.join(dir, `outro-${randomUUID()}.zip`);
    for (const caminho of [velho, novo, outro]) await writeFile(caminho, "zip interrompido");
    const antigo = new Date(Date.now() - IDADE_MAX_TEMPORARIO_MS - 60_000);
    const recente = new Date(Date.now() - IDADE_MAX_TEMPORARIO_MS + 60 * 60_000);
    await utimes(velho, antigo, antigo);
    await utimes(outro, antigo, antigo);
    await utimes(novo, recente, recente);
    try {
      const { api } = await novoUsuario(app);
      const col = await criarColonia(api);
      const res = await api.post("/exportacao/fotos/importar", formZip(zipDaColonia(col.codigo, [])));
      expect(res.status).toBe(200);
      expect(existsSync(velho)).toBe(false);
      expect(existsSync(novo)).toBe(true);
      expect(existsSync(outro)).toBe(true);
    } finally {
      for (const caminho of [velho, novo, outro]) await unlink(caminho).catch(() => undefined);
    }
  });

  it("conta com fotos: 409 antes de receber o zip (nenhum temporário criado)", async () => {
    const { api } = await novoUsuario(app);
    const col = await criarColonia(api);
    expect((await api.post("/fotos", formFoto({ coloniaId: col.id }))).status).toBe(201);
    controle.escritos.length = 0;
    const res = await api.post("/exportacao/fotos/importar", formZip(zipDaColonia(col.codigo, [jpeg()])));
    expect(res.status).toBe(409);
    expect(temporarios()).toEqual([]);
  });
});
