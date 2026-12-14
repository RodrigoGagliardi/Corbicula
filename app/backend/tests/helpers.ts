import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify/types/instance";
import { buildApp } from "../src/app";

// PNG 1×1 válido — suficiente para testar upload sem arquivos de fixture.
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

export async function criarApp(): Promise<FastifyInstance> {
  const app = await buildApp({ logger: false });
  await app.ready();
  return app;
}

type Metodo = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface Resposta<T = any> {
  status: number;
  body: T;
  texto: string;
  bruto: Buffer; // corpo em bytes (zip)
  headers: Record<string, unknown>;
}

// Cliente HTTP autenticado sobre app.inject (sem rede, sem porta aberta).
export function cliente(app: FastifyInstance, token?: string) {
  async function req<T = any>(metodo: Metodo, url: string, payload?: unknown): Promise<Resposta<T>> {
    const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
    const res = await app.inject({
      method: metodo,
      url,
      headers,
      ...(payload !== undefined && { payload: payload as never }),
    });
    let body: any = res.body;
    try {
      body = res.json();
    } catch {
      // resposta não-JSON (CSV, 204 etc.)
    }
    return { status: res.statusCode, body, texto: res.body, bruto: res.rawPayload, headers: res.headers };
  }

  return {
    get: <T = any>(url: string) => req<T>("GET", url),
    post: <T = any>(url: string, body?: unknown) => req<T>("POST", url, body),
    patch: <T = any>(url: string, body?: unknown) => req<T>("PATCH", url, body),
    put: <T = any>(url: string, body?: unknown) => req<T>("PUT", url, body),
    delete: <T = any>(url: string, body?: unknown) => req<T>("DELETE", url, body),
  };
}

export type Cliente = ReturnType<typeof cliente>;

// Cria um usuário novo (e-mail único) e devolve um cliente autenticado.
// Cada teste/arquivo trabalha com seus próprios usuários → isolamento de dados.
export async function novoUsuario(app: FastifyInstance) {
  const email = `teste-${randomUUID()}@corbicula.test`;
  const res = await cliente(app).post("/auth/register", {
    name: "Usuária de Teste",
    email,
    password: "senha123",
  });
  if (res.status !== 201) throw new Error(`register falhou: ${res.status} ${res.texto}`);
  return { api: cliente(app, res.body.token), userId: res.body.user.id as string, email };
}

export async function criarParametros(api: Cliente, quantidade = 3) {
  const ids: string[] = [];
  for (let i = 0; i < quantidade; i++) {
    const res = await api.post("/parametros", {
      nome: `Parâmetro ${i + 1}`,
      ordem: i,
      criterioBom: "bom",
      criterioMedio: "médio",
      criterioRuim: "ruim",
    });
    if (res.status !== 201) throw new Error(`parametro falhou: ${res.status} ${res.texto}`);
    ids.push(res.body.id);
  }
  return ids;
}

export async function idEspecie(api: Cliente, codigo: string): Promise<string> {
  const res = await api.get(`/especies/${codigo}`);
  if (res.status !== 200) throw new Error(`espécie ${codigo} não encontrada`);
  return res.body.id;
}

export async function criarColonia(api: Cliente, dados: Record<string, unknown> = {}) {
  const res = await api.post("/colonias", {
    dataEntrada: "2026-01-10T12:00:00.000Z",
    origem: "compra",
    tipoCaixa: "INPA",
    ...dados,
  });
  if (res.status !== 201) throw new Error(`colonia falhou: ${res.status} ${res.texto}`);
  return res.body;
}

export async function criarAvaliacao(
  api: Cliente,
  coloniaId: string,
  classificacoes: { parametroId: string; classificacao: "bom" | "medio" | "ruim" }[],
  extra: Record<string, unknown> = {}
) {
  return api.post(`/colonias/${coloniaId}/avaliacoes`, {
    dataAvaliacao: "2026-02-01T10:00:00.000Z",
    parametros: classificacoes,
    ...extra,
  });
}

// Monta um corpo multipart para POST /fotos.
export function formFoto(
  campos: Record<string, string>,
  arquivo: { conteudo: Buffer; tipo: string; nome?: string } | null = { conteudo: PNG, tipo: "image/png" }
): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(campos)) form.append(k, v);
  if (arquivo) {
    form.append("arquivo", new Blob([new Uint8Array(arquivo.conteudo)], { type: arquivo.tipo }), arquivo.nome ?? "foto");
  }
  return form;
}

// ─── Leitor de zip (só para os testes) ────────────────────────────────────────
// Independente de src/modules/exportacao/zip.ts: CRC32 próprio (tabela) e leitura
// pelo diretório central, como um descompactador faz. Confere assinaturas, que o
// cabeçalho local bate com o central e o CRC de cada arquivo.

const TABELA_CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32Teste(dados: Buffer): number {
  let c = 0xffffffff;
  for (const byte of dados) c = TABELA_CRC[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface EntradaLida {
  nome: string;
  conteudo: Buffer;
  crc: number;
  metodo: number;
  flags: number;
  hora: number;
  dia: number;
}

export function lerZip(zip: Buffer): EntradaLida[] {
  const fim = zip.length - 22;
  if (fim < 0 || zip.readUInt32LE(fim) !== 0x06054b50) throw new Error("zip sem fim do diretório central");
  const total = zip.readUInt16LE(fim + 10);
  if (zip.readUInt16LE(fim + 8) !== total) throw new Error("contagens divergentes");
  const tamanhoCentral = zip.readUInt32LE(fim + 12);
  let p = zip.readUInt32LE(fim + 16);
  if (p + tamanhoCentral !== fim) throw new Error("diretório central fora do lugar");

  const entradas: EntradaLida[] = [];
  for (let i = 0; i < total; i++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error(`entrada central ${i} sem assinatura`);
    const flags = zip.readUInt16LE(p + 8);
    const metodo = zip.readUInt16LE(p + 10);
    const hora = zip.readUInt16LE(p + 12);
    const dia = zip.readUInt16LE(p + 14);
    const crc = zip.readUInt32LE(p + 16);
    const comprimido = zip.readUInt32LE(p + 20);
    const tamanho = zip.readUInt32LE(p + 24);
    const n = zip.readUInt16LE(p + 28);
    const extra = zip.readUInt16LE(p + 30);
    const comentario = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const nome = zip.subarray(p + 46, p + 46 + n).toString("utf8");
    p += 46 + n + extra + comentario;

    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`${nome}: cabeçalho local sem assinatura`);
    const nLocal = zip.readUInt16LE(local + 26);
    const extraLocal = zip.readUInt16LE(local + 28);
    if (zip.subarray(local + 30, local + 30 + nLocal).toString("utf8") !== nome) throw new Error(`${nome}: nome local diferente`);
    if (zip.readUInt32LE(local + 14) !== crc || zip.readUInt32LE(local + 22) !== tamanho) {
      throw new Error(`${nome}: cabeçalho local diferente do central`);
    }
    if (comprimido !== tamanho) throw new Error(`${nome}: tamanho comprimido diferente do original num STORE`);
    const inicio = local + 30 + nLocal + extraLocal;
    const conteudo = Buffer.from(zip.subarray(inicio, inicio + tamanho));
    if (crc32Teste(conteudo) !== crc) throw new Error(`${nome}: CRC não confere`);
    entradas.push({ nome, conteudo, crc, metodo, flags, hora, dia });
  }
  if (p !== fim) throw new Error("sobra no diretório central");
  return entradas;
}
