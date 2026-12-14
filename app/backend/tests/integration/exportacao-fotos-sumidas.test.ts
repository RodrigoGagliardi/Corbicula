import { randomUUID } from "node:crypto";
import path from "node:path";
import type { FastifyInstance } from "fastify/types/instance";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "../../src/shared/env";
import { criarApp, criarColonia, formFoto, lerZip, novoUsuario, PNG, type Cliente } from "../helpers";

// Arquivo separado: o mock de node:fs/promises vale só para este arquivo.
// O readFile falha para o caminho escolhido (o stat continua o real): a foto
// existe na conferência antes do envio e some antes de ser lida.
const falhar = vi.hoisted(() => ({ caminho: null as string | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = ((alvo: Parameters<typeof original.readFile>[0], ...resto: unknown[]) => {
    if (falhar.caminho !== null && String(alvo) === falhar.caminho) {
      return Promise.reject(Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }));
    }
    return (original.readFile as (...a: unknown[]) => Promise<unknown>)(alvo, ...resto);
  }) as typeof original.readFile;
  return { ...original, default: { ...original, readFile }, readFile };
});

let app: FastifyInstance;
let api: Cliente;

beforeAll(async () => {
  app = await criarApp();
  ({ api } = await novoUsuario(app));
});
afterAll(async () => {
  falhar.caminho = null;
  await app.close();
});

async function enviar(coloniaId: string, legenda: string) {
  const conteudo = Buffer.concat([PNG, Buffer.from(randomUUID())]);
  const res = await api.post("/fotos", formFoto({ coloniaId, legenda }, { conteudo, tipo: "image/jpeg" }));
  if (res.status !== 201) throw new Error(`foto falhou: ${res.status} ${res.texto}`);
  return { ...(res.body as { id: string; url: string }), conteudo };
}

describe("exportação — foto que some entre a conferência e a leitura", () => {
  it("fica fora do zip e do índice de fotos, entra em ausentes, e o zip continua válido", async () => {
    const col = await criarColonia(api);
    const fica = await enviar(col.id, "fica");
    const some = await enviar(col.id, "some");
    falhar.caminho = path.join(env.UPLOADS_DIR, some.url.slice("/uploads/".length));

    const res = await api.get("/exportacao/fotos");
    expect(res.status).toBe(200);
    const entradas = lerZip(res.bruto); // lança se o zip não for válido
    expect(entradas).toHaveLength(2);
    expect(entradas.some((e) => e.conteudo.equals(some.conteudo))).toBe(false);
    expect(entradas[0]!.conteudo.equals(fica.conteudo)).toBe(true);

    const indice = JSON.parse(entradas.find((e) => e.nome === "fotos.json")!.conteudo.toString("utf8"));
    expect(indice.fotos.map((f: { id: string }) => f.id)).toEqual([fica.id]);
    expect(indice.ausentes).toEqual([expect.objectContaining({ id: some.id, legenda: "some", url: some.url })]);
    expect(indice.metadados.totalRegistros).toBe(1);
  });
});
