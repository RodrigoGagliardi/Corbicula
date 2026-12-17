import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify/types/request";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { prisma } from "../../config/database";
import { env } from "../../shared/env";
import { erroRequisicao } from "../../shared/errors";

// Link de download (docs/exportacao.md, "Baixar por link"): o app pede um
// endereço de uso único, válido por 60 s e preso ao usuário e ao caminho com a
// consulta exata, e o abre numa aba nova. O navegador baixa direto para o disco,
// em fluxo, sem o arquivo inteiro passar pela memória do app.

// Os GET de /exportacao/* que aceitam o link. Importar, sync, usuários etc. nunca.
export const CAMINHOS_LINK: readonly string[] = [
  "/exportacao/colonias",
  "/exportacao/avaliacoes",
  "/exportacao/producoes",
  "/exportacao/historico-status",
  "/exportacao/protocolos",
  "/exportacao/backup",
  "/exportacao/fotos",
];

export const PARAMETRO_LINK = "download";
export const VALIDADE_LINK_S = 60;
const TIPO_TOKEN = "download";
const TAMANHO_MAX_CAMINHO = 2048;

export const MSG_CAMINHO_NAO_PERMITIDO = "Este endereço não pode ser baixado por link.";
export const MSG_LINK_INVALIDO = "Link de download expirado ou já usado. Baixe de novo pelo app.";

interface TokenDownload {
  tipo: typeof TIPO_TOKEN;
  caminho: string;
  sub: string;
  jti: string;
  exp: number;
}

const ehParametroLink = (parte: string) => parte === PARAMETRO_LINK || parte.startsWith(`${PARAMETRO_LINK}=`);

// Corpo de POST /exportacao/link. Sem `caminho` texto: a mesma recusa (400).
export const pedidoLinkSchema = z.object({ caminho: z.string() });

// Só ASCII que o navegador não recodifica ao navegar (aspas, <, >, crase, espaço,
// acentos... viram %XX, e a URL pedida deixaria de bater com a assinada).
const CARACTERES_SEGUROS = /^[A-Za-z0-9\-._~%!$&()*+,;=:@/?]*$/;

// Caminho aceito: um dos da lista, com uma consulta opcional sem `download`,
// só com caracteres seguros (sem fragmento, barra invertida nem espaços) e sem `..`.
function caminhoPermitido(caminho: string): boolean {
  if (caminho.length > TAMANHO_MAX_CAMINHO) return false;
  if (caminho.includes("..") || !CARACTERES_SEGUROS.test(caminho)) return false;
  const i = caminho.indexOf("?");
  const rota = i < 0 ? caminho : caminho.slice(0, i);
  if (!CAMINHOS_LINK.includes(rota)) return false;
  return i < 0 || !caminho.slice(i + 1).split("&").some(ehParametroLink);
}

// Usados uma vez: jti → fim da validade (ms). Só em memória; cada um sai
// depois de expirar, quando o próprio token já seria recusado.
const usados = new Map<string, number>();

function limparUsados(agora: number) {
  for (const [jti, expiraEm] of usados) if (expiraEm <= agora) usados.delete(jti);
}

export function criarLinkDownload(userId: string, corpo: unknown): { url: string; expiraEm: string } {
  const pedido = pedidoLinkSchema.safeParse(corpo);
  if (!pedido.success || !caminhoPermitido(pedido.data.caminho)) throw erroRequisicao(MSG_CAMINHO_NAO_PERMITIDO);
  const { caminho } = pedido.data;
  const token = jwt.sign({ tipo: TIPO_TOKEN, caminho }, env.JWT_SECRET, {
    subject: userId,
    jwtid: randomUUID(),
    expiresIn: VALIDADE_LINK_S,
  });
  const { exp } = jwt.decode(token) as { exp: number };
  const separador = caminho.includes("?") ? "&" : "?";
  return { url: `${caminho}${separador}${PARAMETRO_LINK}=${token}`, expiraEm: new Date(exp * 1000).toISOString() };
}

// Separa o token da URL pedida e devolve o caminho com o resto da consulta,
// na mesma forma em que o link foi montado (null sem exatamente um `download=`).
function separarToken(url: string): { caminho: string; token: string } | null {
  const i = url.indexOf("?");
  if (i < 0) return null;
  const partes = url.slice(i + 1).split("&");
  const doLink = partes.filter(ehParametroLink);
  if (doLink.length !== 1) return null;
  const resto = partes.filter((p) => !ehParametroLink(p));
  const rota = url.slice(0, i);
  return {
    caminho: resto.length > 0 ? `${rota}?${resto.join("&")}` : rota,
    token: doLink[0]!.slice(PARAMETRO_LINK.length + 1),
  };
}

// Requisições autenticadas (ou tentando se autenticar) por link: os erros delas
// saem em text/plain, legíveis na aba aberta pelo app (ver app.ts).
const requisicoesPorLink = new WeakSet<FastifyRequest>();
export const ehRequisicaoPorLink = (request: FastifyRequest) => requisicoesPorLink.has(request);

// GET de um dos caminhos da lista com `download` na consulta: autenticado pelo link.
export function querAutenticarPorLink(request: FastifyRequest): boolean {
  if (request.method !== "GET" || !CAMINHOS_LINK.includes(request.routeOptions.url ?? "")) return false;
  const i = request.url.indexOf("?");
  return i >= 0 && request.url.slice(i + 1).split("&").some(ehParametroLink);
}

function erroLink(): Error {
  const err = new Error(MSG_LINK_INVALIDO);
  (err as NodeJS.ErrnoException).code = "UNAUTHORIZED";
  return err;
}

export async function autenticarPorLink(request: FastifyRequest): Promise<void> {
  requisicoesPorLink.add(request);
  const separado = separarToken(request.url);
  if (!separado) throw erroLink();

  let payload: TokenDownload;
  try {
    payload = jwt.verify(separado.token, env.JWT_SECRET) as TokenDownload;
  } catch {
    throw erroLink();
  }
  // Token de login no lugar do de download, outro caminho ou outra consulta.
  if (payload.tipo !== TIPO_TOKEN || !payload.sub || !payload.jti || payload.caminho !== separado.caminho) {
    throw erroLink();
  }

  const agora = Date.now();
  limparUsados(agora);
  if (usados.has(payload.jti)) throw erroLink();
  usados.set(payload.jti, payload.exp * 1000);

  // Conta apagada depois de pedir o link: nada é exportado.
  const usuario = await prisma.user.findUnique({ where: { id: payload.sub }, select: { id: true } });
  if (!usuario) throw erroLink();
  request.userId = payload.sub;
}

// Log de requisições: o valor de `download=` nunca aparece (o token vale por 60 s,
// mas o log dura mais). Mesmo formato do serializador padrão do Fastify.
export function redigirTokenDownload(url: string): string {
  return url.replace(/([?&]download=)[^&#]*/g, "$1[redigido]");
}

export function serializarRequisicao(request: FastifyRequest) {
  return {
    method: request.method,
    url: redigirTokenDownload(request.url),
    version: request.headers["accept-version"],
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  };
}
