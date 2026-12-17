import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify/types/instance";
import fastify from "fastify";
import jwt from "jsonwebtoken";
import pino from "pino";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CAMINHOS_LINK,
  MSG_CAMINHO_NAO_PERMITIDO,
  MSG_LINK_INVALIDO,
  redigirTokenDownload,
  VALIDADE_LINK_S,
} from "../../src/modules/exportacao/exportacao.link";
import { opcoesLogger } from "../../src/app";
import {
  cliente,
  criarApp,
  criarAvaliacao,
  criarColonia,
  criarParametros,
  formFoto,
  lerZip,
  novoUsuario,
  PNG,
  type Cliente,
} from "../helpers";

// Link de download (POST /exportacao/link): uso único, 60 s, preso ao usuário e
// ao caminho com a consulta exata; vale só nos GET de /exportacao/*.

let app: FastifyInstance;
let dono: Cliente;
let token: string;
let anonimo: Cliente;
const FALHA_LINK = `Não foi possível baixar: ${MSG_LINK_INVALIDO}`;

beforeAll(async () => {
  app = await criarApp();
  const u = await novoUsuario(app);
  dono = u.api;
  token = (await cliente(app).post("/auth/login", { email: u.email, password: "senha123" })).body.token;
  anonimo = cliente(app);

  const params = await criarParametros(dono, 2);
  const colonia = await criarColonia(dono);
  const av = await criarAvaliacao(dono, colonia.id, [
    { parametroId: params[0]!, classificacao: "bom" },
    { parametroId: params[1]!, classificacao: "ruim" },
  ]);
  for (const campos of [{ coloniaId: colonia.id }, { avaliacaoId: av.body.id as string }]) {
    const conteudo = Buffer.concat([PNG, Buffer.from(randomUUID())]);
    const res = await dono.post("/fotos", formFoto(campos, { conteudo, tipo: "image/png" }));
    if (res.status !== 201) throw new Error(`foto falhou: ${res.status} ${res.texto}`);
  }
});

afterAll(async () => {
  await app.close();
});

afterEach(() => {
  vi.useRealTimers();
});

async function pedirLink(cli: Cliente, caminho: unknown) {
  return cli.post<{ url: string; expiraEm: string }>("/exportacao/link", { caminho });
}

async function urlDe(caminho: string) {
  const res = await pedirLink(dono, caminho);
  expect(res.status).toBe(200);
  return res.body.url;
}

describe("POST /exportacao/link", () => {
  it("devolve a url (caminho + download=<token>) e a validade de 60 s", async () => {
    const antes = Date.now();
    const res = await pedirLink(dono, "/exportacao/fotos");
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^\/exportacao\/fotos\?download=[\w-]+\.[\w-]+\.[\w-]+$/);
    const expira = new Date(res.body.expiraEm).getTime();
    expect(expira - antes).toBeGreaterThan((VALIDADE_LINK_S - 2) * 1000);
    expect(expira - antes).toBeLessThanOrEqual((VALIDADE_LINK_S + 1) * 1000);

    const comConsulta = await urlDe("/exportacao/avaliacoes?formato=csv&status=boa");
    expect(comConsulta).toMatch(/^\/exportacao\/avaliacoes\?formato=csv&status=boa&download=/);
  });

  it("aceita todos os GET de exportação", async () => {
    for (const caminho of CAMINHOS_LINK) expect((await pedirLink(dono, caminho)).status).toBe(200);
  });

  it("caminho fora da lista, com .., com download= ou malformado: 400 e nada assinado", async () => {
    for (const caminho of [
      "/users/me",
      "/sync/alteracoes",
      "/exportacao/backup/importar",
      "/exportacao/link",
      "/exportacao/../users/me",
      "/exportacao/fotos/..",
      "/exportacao/colonias?formato=../csv",
      "/exportacao/colonias?download=x",
      "/exportacao/colonias?formato=csv&download",
      "/exportacao/fotos#x",
      "/exportacao/fotos ",
      "exportacao/fotos",
      "http://outro/exportacao/fotos",
      // Caracteres que o navegador recodifica ao navegar: o link nunca bateria.
      '/exportacao/colonias?formato="csv"',
      "/exportacao/colonias?formato=<csv>",
      "/exportacao/colonias?formato=`csv`",
      "/exportacao/colonias?formato='csv'",
      "/exportacao/avaliacoes?coloniaId=ç",
      "/exportacao/avaliacoes?coloniaId={x}|^[y]",
      "",
      42,
      null,
    ]) {
      const res = await pedirLink(dono, caminho);
      expect(res.status, String(caminho)).toBe(400);
      expect(res.body).toEqual({ error: MSG_CAMINHO_NAO_PERMITIDO });
    }
    for (const corpo of [undefined, {}, { caminho: ["/exportacao/fotos", "/users/me"] }, { outro: "/exportacao/fotos" }]) {
      const res = await dono.post("/exportacao/link", corpo);
      expect(res.status, JSON.stringify(corpo)).toBe(400);
      expect(res.body).toEqual({ error: MSG_CAMINHO_NAO_PERMITIDO });
    }
    // Percent-encoding já pronto (como o app manda) é aceito.
    expect((await pedirLink(dono, "/exportacao/avaliacoes?desde=2026-01-01T00%3A00%3A00.000Z&formato=csv")).status).toBe(200);
  });

  it("exige login", async () => {
    expect((await pedirLink(anonimo, "/exportacao/fotos")).status).toBe(401);
  });
});

describe("GET por link", () => {
  it("baixa sem Authorization o mesmo corpo e os mesmos cabeçalhos do GET com Bearer", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-17T12:00:00.000Z") });
    for (const caminho of [
      "/exportacao/colonias",
      "/exportacao/colonias?formato=json",
      "/exportacao/avaliacoes?formato=csv&status=atencao",
      "/exportacao/producoes?formato=json",
      "/exportacao/historico-status",
      "/exportacao/protocolos",
    ]) {
      const comBearer = await dono.get(caminho);
      const porLink = await anonimo.get(await urlDe(caminho));
      expect(porLink.status, caminho).toBe(200);
      expect(porLink.bruto.equals(comBearer.bruto), caminho).toBe(true);
      expect(porLink.headers["content-type"]).toBe(comBearer.headers["content-type"]);
      expect(porLink.headers["content-disposition"]).toBe(comBearer.headers["content-disposition"]);
    }
  });

  it("zip de fotos e backup por link: os mesmos bytes do Bearer", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-17T12:00:00.000Z") });
    for (const caminho of ["/exportacao/fotos", "/exportacao/backup"]) {
      const comBearer = await dono.get(caminho);
      expect(comBearer.status).toBe(200);
      const porLink = await anonimo.get(await urlDe(caminho));
      expect(porLink.status, caminho).toBe(200);
      expect(porLink.bruto.equals(comBearer.bruto), caminho).toBe(true);
      expect(porLink.headers["content-disposition"]).toBe(comBearer.headers["content-disposition"]);
      expect(porLink.headers["content-type"]).toBe(comBearer.headers["content-type"]);
    }
    // Conferência de conteúdo: o zip tem as duas imagens e o índice.
    const zip = lerZip((await anonimo.get(await urlDe("/exportacao/fotos"))).bruto);
    expect(zip.map((e) => e.nome).filter((n) => n.endsWith(".png"))).toHaveLength(2);
    expect(zip[zip.length - 1]!.nome).toBe("fotos.json");
  });

  it("o JSON não leva o token nos filtros dos metadados", async () => {
    const res = await anonimo.get(await urlDe("/exportacao/colonias?formato=json"));
    expect(res.body.metadados.filtros).toEqual({});
    expect(res.texto).not.toContain("download");
  });

  it("reuso: 401 em text/plain com a mensagem, nada exportado", async () => {
    const url = await urlDe("/exportacao/backup");
    expect((await anonimo.get(url)).status).toBe(200);
    const segunda = await anonimo.get(url);
    expect(segunda.status).toBe(401);
    expect(segunda.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(segunda.headers["content-disposition"]).toBeUndefined();
    expect(segunda.texto).toBe(FALHA_LINK);
  });

  it("reuso com o Bearer junto também é recusado", async () => {
    const url = await urlDe("/exportacao/colonias");
    expect((await anonimo.get(url)).status).toBe(200);
    expect((await dono.get(url)).status).toBe(401);
  });

  it("expirado depois de 60 s: 401, mesma mensagem", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-17T12:00:00.000Z") });
    const url = await urlDe("/exportacao/fotos");
    vi.setSystemTime(new Date(Date.now() + (VALIDADE_LINK_S + 1) * 1000));
    const res = await anonimo.get(url);
    expect(res.status).toBe(401);
    expect(res.texto).toBe(FALHA_LINK);
  });

  it("consulta alterada, consulta a mais ou outro caminho: 401, e o link não é gasto", async () => {
    const url = await urlDe("/exportacao/colonias?formato=csv");
    const tok = new URL(url, "http://x").searchParams.get("download")!;
    for (const outra of [
      `/exportacao/colonias?formato=json&download=${tok}`,
      `/exportacao/colonias?download=${tok}`,
      `/exportacao/colonias?formato=csv&status=ativa&download=${tok}`,
      `/exportacao/backup?formato=csv&download=${tok}`,
      `/exportacao/fotos?formato=csv&download=${tok}`,
    ]) {
      const res = await anonimo.get(outra);
      expect(res.status, outra).toBe(401);
      expect(res.texto).toBe(FALHA_LINK);
    }
    // A ordem dos parâmetros também conta (consulta exata).
    const doisParams = await urlDe("/exportacao/avaliacoes?formato=csv&status=boa");
    const tok2 = new URL(doisParams, "http://x").searchParams.get("download")!;
    expect((await anonimo.get(`/exportacao/avaliacoes?status=boa&formato=csv&download=${tok2}`)).status).toBe(401);
    expect((await anonimo.get(doisParams)).status).toBe(200);
    expect((await anonimo.get(url)).status).toBe(200);
  });

  it("dois download= na consulta ou token adulterado: 401", async () => {
    const url = await urlDe("/exportacao/colonias");
    expect((await anonimo.get(`${url}&download=x`)).status).toBe(401);
    expect((await anonimo.get(`${url}x`)).status).toBe(401);
    expect((await anonimo.get("/exportacao/colonias?download=")).status).toBe(401);
  });

  it("token de login como download=: 401", async () => {
    const res = await anonimo.get(`/exportacao/colonias?download=${token}`);
    expect(res.status).toBe(401);
    expect(res.texto).toBe(FALHA_LINK);
  });

  it("token de download assinado com outro segredo: 401", async () => {
    const falso = jwt.sign({ tipo: "download", caminho: "/exportacao/backup" }, "outro-segredo", {
      subject: randomUUID(),
      jwtid: randomUUID(),
      expiresIn: 60,
    });
    expect((await anonimo.get(`/exportacao/backup?download=${falso}`)).status).toBe(401);
  });

  it("conta apagada depois de pedir o link: nada exportado", async () => {
    const outra = await novoUsuario(app);
    const url = (await pedirLink(outra.api, "/exportacao/backup")).body.url;
    expect((await outra.api.delete("/users/me", { senha: "senha123" })).status).toBe(204);
    const res = await anonimo.get(url);
    expect(res.status).toBe(401);
    expect(res.texto).toBe(FALHA_LINK);
  });

  it("o link de uma conta exporta só os dados dela", async () => {
    const outra = await novoUsuario(app);
    const url = (await pedirLink(outra.api, "/exportacao/colonias?formato=json")).body.url;
    const res = await anonimo.get(url);
    expect(res.status).toBe(200);
    expect(res.body.dados).toEqual([]);
  });

  it("erro da exportação por link sai em text/plain legível, sem Content-Disposition", async () => {
    const res = await anonimo.get(await urlDe("/exportacao/colonias?formato=xml"));
    expect(res.status).toBe(400);
    expect(res.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(res.headers["content-disposition"]).toBeUndefined();
    expect(res.texto).toMatch(/^Não foi possível baixar: Dados inválidos \(formato: /);
  });

  it("o Bearer continua funcionando, e o erro dele continua em JSON", async () => {
    expect((await dono.get("/exportacao/fotos")).status).toBe(200);
    const res = await dono.get("/exportacao/colonias?formato=xml");
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Dados inválidos");
  });
});

describe("o token de download fora do lugar", () => {
  it("como Bearer, em qualquer rota (inclusive as de exportação): 401 Token inválido ou expirado", async () => {
    const url = await urlDe("/exportacao/colonias");
    const tok = new URL(url, "http://x").searchParams.get("download")!;
    const comTokenDeDownload = cliente(app, tok);
    for (const rota of ["/exportacao/colonias", "/users/me", "/colonias", "/sync/alteracoes"]) {
      const res = await comTokenDeDownload.get(rota);
      expect(res.status, rota).toBe(401);
      expect(res.body).toEqual({ error: "Token inválido ou expirado" });
    }
    expect((await comTokenDeDownload.post("/exportacao/link", { caminho: "/exportacao/fotos" })).status).toBe(401);
    // O link continua valendo: a tentativa como Bearer não o gastou.
    expect((await anonimo.get(url)).status).toBe(200);
  });

  it("na consulta de rota que não é GET de /exportacao/*: ignorado (exige Bearer)", async () => {
    const url = await urlDe("/exportacao/backup");
    const tok = new URL(url, "http://x").searchParams.get("download")!;
    for (const [metodo, rota] of [
      ["GET", `/users/me?download=${tok}`],
      ["GET", `/sync/alteracoes?download=${tok}`],
      ["GET", `/parametros/exportar?download=${tok}`],
      ["POST", `/exportacao/backup/importar?download=${tok}`],
      ["POST", `/exportacao/fotos/importar?download=${tok}`],
      ["POST", `/exportacao/link?download=${tok}`],
      ["POST", `/sync?download=${tok}`],
    ] as const) {
      const res = await app.inject({ method: metodo, url: rota, ...(metodo === "POST" && { payload: {} }) });
      expect(res.statusCode, rota).toBe(401);
      expect(res.json()).toEqual({ error: "Token não fornecido" });
    }
    expect((await anonimo.get(url)).status).toBe(200);
  });
});

describe("log", () => {
  it("o valor de download= sai redigido da URL", () => {
    expect(redigirTokenDownload("/exportacao/fotos?download=aaa.bbb.ccc")).toBe("/exportacao/fotos?download=[redigido]");
    expect(redigirTokenDownload("/exportacao/avaliacoes?formato=csv&download=a.b.c&x=1")).toBe(
      "/exportacao/avaliacoes?formato=csv&download=[redigido]&x=1"
    );
    expect(redigirTokenDownload("/exportacao/colonias?formato=csv")).toBe("/exportacao/colonias?formato=csv");
  });

  it("as opções de logger do app não levam o token ao log", async () => {
    // O app usa pino-pretty (transporte em outra thread); aqui, os serializadores
    // das mesmas opções (opcoesLogger, usadas pelo buildApp) num logger em memória.
    const { serializers } = opcoesLogger();
    const linhas: string[] = [];
    const instancia = fastify({ loggerInstance: pino({ serializers }, { write: (l: string) => linhas.push(l) }) });
    instancia.get("/exportacao/avaliacoes", async () => "ok");
    const url = await urlDe("/exportacao/avaliacoes?formato=csv");
    const tok = new URL(url, "http://x").searchParams.get("download")!;
    await instancia.inject({ method: "GET", url });
    await instancia.close();
    const log = linhas.join("");
    expect(log).toContain("/exportacao/avaliacoes?formato=csv&download=[redigido]");
    expect(log).not.toContain(tok);
  });
});
