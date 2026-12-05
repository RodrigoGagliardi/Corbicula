import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify/types/instance";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fotosRepository } from "../../src/modules/fotos/fotos.repository";
import { env } from "../../src/shared/env";
import {
  PNG,
  criarApp,
  criarAvaliacao,
  criarColonia,
  criarParametros,
  formFoto,
  novoUsuario,
  type Cliente,
} from "../helpers";

let app: FastifyInstance;
let api: Cliente;
let params: string[];

beforeAll(async () => {
  app = await criarApp();
  ({ api } = await novoUsuario(app));
  params = await criarParametros(api, 2);
});
afterAll(async () => {
  await app.close();
});

async function avaliacaoCompleta() {
  const colonia = await criarColonia(api);
  const av = await criarAvaliacao(api, colonia.id, [
    { parametroId: params[0]!, classificacao: "bom" },
    { parametroId: params[1]!, classificacao: "ruim" },
  ]);
  return { colonia, avaliacao: av.body, parametroAvaliado: av.body.parametros[0] };
}

async function arquivoExiste(url: string) {
  return (await app.inject({ method: "GET", url })).statusCode === 200;
}

// PNG com um sufixo único: identifica no disco os arquivos de um teste, mesmo
// com outros arquivos de teste gravando fotos em paralelo.
const conteudoUnico = () => Buffer.concat([PNG, Buffer.from(randomUUID())]);
const png = (conteudo: Buffer) => ({ conteudo, tipo: "image/png" });

async function arquivosComConteudo(conteudo: Buffer) {
  const dir = path.join(env.UPLOADS_DIR, "fotos");
  const nomes = await readdir(dir).catch(() => [] as string[]);
  let iguais = 0;
  for (const nome of nomes) {
    const bytes = await readFile(path.join(dir, nome)).catch(() => null);
    if (bytes?.equals(conteudo)) iguais += 1;
  }
  return iguais;
}

describe("fotos — regra de integridade", () => {
  it("recusa foto sem nenhum vínculo (400) — nenhuma foto órfã", async () => {
    const res = await api.post("/fotos", formFoto({}));
    expect(res.status).toBe(400);
  });

  it("deriva avaliação e colônia a partir do parâmetro avaliado", async () => {
    const { colonia, avaliacao, parametroAvaliado } = await avaliacaoCompleta();
    const res = await api.post("/fotos", formFoto({ avaliacaoParametroId: parametroAvaliado.id }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      avaliacaoParametroId: parametroAvaliado.id,
      avaliacaoId: avaliacao.id,
      coloniaId: colonia.id,
      producaoId: null,
    });
  });

  it("deriva a colônia a partir da colheita", async () => {
    const colonia = await criarColonia(api);
    const prod = await api.post("/producoes", {
      coloniaId: colonia.id,
      dataColheita: "2026-03-01T12:00:00.000Z",
      tipoProduto: "mel",
      quantidade: 100,
      unidade: "ml",
    });
    const res = await api.post("/fotos", formFoto({ producaoId: prod.body.id }));
    expect(res.status).toBe(201);
    expect(res.body.coloniaId).toBe(colonia.id);
  });

  it("recusa vínculos incoerentes entre si (400)", async () => {
    const { avaliacao } = await avaliacaoCompleta();
    const outraColonia = await criarColonia(api);
    const res = await api.post("/fotos", formFoto({ avaliacaoId: avaliacao.id, coloniaId: outraColonia.id }));
    expect(res.status).toBe(400);
  });

  it("recusa foto de avaliação e colheita ao mesmo tempo (400)", async () => {
    const { colonia, avaliacao } = await avaliacaoCompleta();
    const prod = await api.post("/producoes", {
      coloniaId: colonia.id,
      dataColheita: "2026-03-01T12:00:00.000Z",
      tipoProduto: "mel",
      quantidade: 1,
      unidade: "ml",
    });
    const res = await api.post("/fotos", formFoto({ avaliacaoId: avaliacao.id, producaoId: prod.body.id }));
    expect(res.status).toBe(400);
  });

  it("não permite vincular a registros de outro usuário (404)", async () => {
    const outro = await novoUsuario(app);
    const alheia = await criarColonia(outro.api);
    expect((await api.post("/fotos", formFoto({ coloniaId: alheia.id }))).status).toBe(404);
  });
});

describe("fotos — arquivo", () => {
  it("recusa requisição sem arquivo ou com formato não suportado (400)", async () => {
    const colonia = await criarColonia(api);
    expect((await api.post("/fotos", formFoto({ coloniaId: colonia.id }, null))).status).toBe(400);

    const texto = formFoto({ coloniaId: colonia.id }, { conteudo: Buffer.from("oi"), tipo: "text/plain" });
    expect((await api.post("/fotos", texto)).status).toBe(400);

    const heic = formFoto({ coloniaId: colonia.id }, { conteudo: PNG, tipo: "image/heic" });
    expect((await api.post("/fotos", heic)).status).toBe(400);
  });

  it("recusa mais de um arquivo por requisição (413, limite do multipart)", async () => {
    const colonia = await criarColonia(api);
    const dois = formFoto({ coloniaId: colonia.id });
    dois.append("arquivo", new Blob([new Uint8Array(PNG)], { type: "image/png" }), "b.png");
    const res = await api.post("/fotos", dois);
    expect(res.status).toBe(413);
    expect((await api.get(`/fotos?coloniaId=${colonia.id}`)).body).toEqual([]);
  });

  it("recusa arquivo acima de 5 MB (413)", async () => {
    const colonia = await criarColonia(api);
    const grande = formFoto(
      { coloniaId: colonia.id },
      { conteudo: Buffer.alloc(5 * 1024 * 1024 + 1), tipo: "image/jpeg" }
    );
    expect((await api.post("/fotos", grande)).status).toBe(413);
  });

  it("salva, serve estaticamente com nome UUID e registra o tamanho", async () => {
    const colonia = await criarColonia(api);
    const res = await api.post("/fotos", formFoto({ coloniaId: colonia.id, legenda: "entrada" }));
    expect(res.body.url).toMatch(/^\/uploads\/fotos\/[0-9a-f-]{36}\.png$/);
    expect(res.body).toMatchObject({ legenda: "entrada", tamanhoKb: 1 });

    const arquivo = await app.inject({ method: "GET", url: res.body.url });
    expect(arquivo.statusCode).toBe(200);
    expect(arquivo.headers["content-type"]).toBe("image/png");
  });
});

describe("fotos — ciclo de vida", () => {
  it("lista por vínculo, altera legenda e exclui (registro + arquivo)", async () => {
    const colonia = await criarColonia(api);
    const foto = (await api.post("/fotos", formFoto({ coloniaId: colonia.id }))).body;

    const lista = await api.get(`/fotos?coloniaId=${colonia.id}`);
    expect(lista.body.map((f: { id: string }) => f.id)).toEqual([foto.id]);

    expect((await api.patch(`/fotos/${foto.id}`, { legenda: "nova" })).body.legenda).toBe("nova");

    expect((await api.delete(`/fotos/${foto.id}`)).status).toBe(204);
    expect(await arquivoExiste(foto.url)).toBe(false);
    expect((await api.get(`/fotos/${foto.id}`)).status).toBe(404);
  });

  it("foto de parâmetro sobrevive quando o parâmetro sai da avaliação (fica na avaliação)", async () => {
    const { colonia, avaliacao, parametroAvaliado } = await avaliacaoCompleta();
    const foto = (await api.post("/fotos", formFoto({ avaliacaoParametroId: parametroAvaliado.id }))).body;

    const outroParametro = avaliacao.parametros[1].parametroId;
    await api.patch(`/colonias/${colonia.id}/avaliacoes/${avaliacao.id}`, {
      parametros: [{ parametroId: outroParametro, classificacao: "bom" }],
    });

    const depois = await api.get(`/fotos/${foto.id}`);
    expect(depois.status).toBe(200);
    expect(depois.body).toMatchObject({ avaliacaoParametroId: null, avaliacaoId: avaliacao.id });
    expect(await arquivoExiste(foto.url)).toBe(true);
  });

  it("excluir a avaliação apaga as fotos dela e os arquivos", async () => {
    const { colonia, avaliacao, parametroAvaliado } = await avaliacaoCompleta();
    const fotoAv = (await api.post("/fotos", formFoto({ avaliacaoId: avaliacao.id }))).body;
    const fotoParam = (await api.post("/fotos", formFoto({ avaliacaoParametroId: parametroAvaliado.id }))).body;
    const fotoColonia = (await api.post("/fotos", formFoto({ coloniaId: colonia.id }))).body;

    await api.delete(`/colonias/${colonia.id}/avaliacoes/${avaliacao.id}`);

    expect(await arquivoExiste(fotoAv.url)).toBe(false);
    expect(await arquivoExiste(fotoParam.url)).toBe(false);
    expect(await arquivoExiste(fotoColonia.url)).toBe(true); // foto da colônia não pertence à avaliação
  });

  it("excluir a colônia apaga todas as fotos dela", async () => {
    const colonia = await criarColonia(api);
    const foto = (await api.post("/fotos", formFoto({ coloniaId: colonia.id }))).body;
    expect((await api.delete(`/colonias/${colonia.id}`)).status).toBe(204);
    expect(await arquivoExiste(foto.url)).toBe(false);
  });

  it("outro usuário não vê, edita nem exclui a foto", async () => {
    const colonia = await criarColonia(api);
    const foto = (await api.post("/fotos", formFoto({ coloniaId: colonia.id }))).body;
    const intruso = await novoUsuario(app);

    expect((await intruso.api.get(`/fotos/${foto.id}`)).status).toBe(404);
    expect((await intruso.api.patch(`/fotos/${foto.id}`, { legenda: "x" })).status).toBe(404);
    expect((await intruso.api.delete(`/fotos/${foto.id}`)).status).toBe(404);
    expect((await intruso.api.get(`/fotos?coloniaId=${colonia.id}`)).body).toEqual([]);
  });
});

describe("fotos — id gerado no aparelho (reenvio idempotente)", () => {
  const CONFLITO = { error: "Já existe um registro com este id." };

  it("primeiro envio com id: 201, a foto fica com esse id e o arquivo tem nome aleatório", async () => {
    const colonia = await criarColonia(api);
    const id = randomUUID();
    const conteudo = conteudoUnico();
    const res = await api.post("/fotos", formFoto({ id, coloniaId: colonia.id }, png(conteudo)));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id, coloniaId: colonia.id });
    expect(res.body.url).toMatch(/^\/uploads\/fotos\/[0-9a-f-]{36}\.png$/);
    expect(res.body.url).not.toContain(id);
    expect(await arquivosComConteudo(conteudo)).toBe(1);
  });

  it("reenvio igual: 200 com a mesma foto, sem linha nem arquivo novos; a legenda do reenvio é ignorada", async () => {
    const colonia = await criarColonia(api);
    const id = randomUUID();
    const conteudo = conteudoUnico();
    const primeiro = await api.post("/fotos", formFoto({ id, coloniaId: colonia.id, legenda: "primeira" }, png(conteudo)));
    expect(primeiro.status).toBe(201);

    const reenvio = await api.post("/fotos", formFoto({ id, coloniaId: colonia.id, legenda: "outra" }, png(conteudo)));
    expect(reenvio.status).toBe(200);
    expect(reenvio.body).toEqual(primeiro.body);
    expect(await arquivosComConteudo(conteudo)).toBe(1);
    expect(await arquivoExiste(primeiro.body.url)).toBe(true);
    expect((await api.get(`/fotos?coloniaId=${colonia.id}`)).body).toEqual([primeiro.body]);
  });

  it("reenvio igual compara o vínculo resolvido (FKs derivadas), não só os campos enviados", async () => {
    const { avaliacao, parametroAvaliado } = await avaliacaoCompleta();
    const id = randomUUID();
    const primeiro = await api.post("/fotos", formFoto({ id, avaliacaoParametroId: parametroAvaliado.id }));
    expect(primeiro.status).toBe(201);
    const reenvio = await api.post(
      "/fotos",
      formFoto({ id, avaliacaoParametroId: parametroAvaliado.id, avaliacaoId: avaliacao.id })
    );
    expect(reenvio.status).toBe(200);
    expect(reenvio.body).toEqual(primeiro.body);
    // Mesma avaliação, sem o parâmetro: é outro vínculo.
    expect((await api.post("/fotos", formFoto({ id, avaliacaoId: avaliacao.id }))).status).toBe(409);
  });

  it("mesmo id com outro vínculo: 409 e a foto continua como estava", async () => {
    const colonia = await criarColonia(api);
    const outra = await criarColonia(api);
    const id = randomUUID();
    const conteudo = conteudoUnico();
    const primeiro = await api.post("/fotos", formFoto({ id, coloniaId: colonia.id }, png(conteudo)));

    const res = await api.post("/fotos", formFoto({ id, coloniaId: outra.id }, png(conteudo)));
    expect(res.status).toBe(409);
    expect(res.body).toEqual(CONFLITO);
    expect(await arquivosComConteudo(conteudo)).toBe(1);
    expect((await api.get(`/fotos?coloniaId=${outra.id}`)).body).toEqual([]);
    expect((await api.get(`/fotos/${id}`)).body).toEqual(primeiro.body);
  });

  it("id de foto de outra conta: 409 sem nenhum dado da foto dela", async () => {
    const colonia = await criarColonia(api);
    const id = randomUUID();
    const conteudo = conteudoUnico();
    const dela = await api.post("/fotos", formFoto({ id, coloniaId: colonia.id, legenda: "particular" }, png(conteudo)));

    const intruso = await novoUsuario(app);
    const propria = await criarColonia(intruso.api);
    const res = await intruso.api.post("/fotos", formFoto({ id, coloniaId: propria.id }, png(conteudo)));
    expect(res.status).toBe(409);
    expect(res.body).toEqual(CONFLITO);
    expect(await arquivosComConteudo(conteudo)).toBe(1);
    expect((await api.get(`/fotos/${id}`)).body).toEqual(dela.body);
    expect((await intruso.api.get(`/fotos?coloniaId=${propria.id}`)).body).toEqual([]);
  });

  it("sem id (app antigo): como hoje, cada envio cria uma foto com id do servidor", async () => {
    const colonia = await criarColonia(api);
    const conteudo = conteudoUnico();
    const a = await api.post("/fotos", formFoto({ coloniaId: colonia.id }, png(conteudo)));
    const b = await api.post("/fotos", formFoto({ coloniaId: colonia.id }, png(conteudo)));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).not.toBe(b.body.id);
    expect(await arquivosComConteudo(conteudo)).toBe(2);
  });

  it("id malformado: 400 e nenhum arquivo gravado", async () => {
    const colonia = await criarColonia(api);
    const conteudo = conteudoUnico();
    const res = await api.post("/fotos", formFoto({ id: "abc", coloniaId: colonia.id }, png(conteudo)));
    expect(res.status).toBe(400);
    expect(await arquivosComConteudo(conteudo)).toBe(0);
  });

  it("reenvio de foto cuja colônia foi excluída: 404 (as validações vêm antes do id)", async () => {
    const colonia = await criarColonia(api);
    const id = randomUUID();
    expect((await api.post("/fotos", formFoto({ id, coloniaId: colonia.id }))).status).toBe(201);
    await api.delete(`/colonias/${colonia.id}`);
    expect((await api.post("/fotos", formFoto({ id, coloniaId: colonia.id }))).status).toBe(404);
  });

  it("dois envios simultâneos do mesmo id: um cria (201), o outro é reenvio (200); uma linha, um arquivo", async () => {
    const colonia = await criarColonia(api);
    const id = randomUUID();
    const conteudo = conteudoUnico();
    const enviar = () => api.post("/fotos", formFoto({ id, coloniaId: colonia.id }, png(conteudo)));
    const respostas = await Promise.all([enviar(), enviar()]);

    expect(respostas.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(respostas[0]!.body).toEqual(respostas[1]!.body);
    expect((await api.get(`/fotos?coloniaId=${colonia.id}`)).body).toHaveLength(1);
    expect(await arquivosComConteudo(conteudo)).toBe(1); // o arquivo do perdedor foi apagado
  });

  it("dois envios simultâneos do mesmo id com vínculos diferentes: um cria (201), o outro 409; um arquivo", async () => {
    const colonia = await criarColonia(api);
    const outra = await criarColonia(api);
    const id = randomUUID();
    const conteudo = conteudoUnico();
    const respostas = await Promise.all([
      api.post("/fotos", formFoto({ id, coloniaId: colonia.id }, png(conteudo))),
      api.post("/fotos", formFoto({ id, coloniaId: outra.id }, png(conteudo))),
    ]);

    expect(respostas.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await arquivosComConteudo(conteudo)).toBe(1);
  });

  // Corrida forçada: a checagem antes do insert não vê a foto (como se o outro
  // envio ainda não tivesse gravado) e o insert dá P2002.
  async function reenvioComCorrida(campos: Record<string, string>, conteudo: Buffer) {
    const espiao = vi.spyOn(fotosRepository, "buscarComDono").mockResolvedValueOnce(null);
    try {
      const res = await api.post("/fotos", formFoto(campos, png(conteudo)));
      expect(espiao).toHaveBeenCalledTimes(2); // antes do insert (simulada) e depois do P2002
      return res;
    } finally {
      espiao.mockRestore();
    }
  }

  it("P2002 no insert com o mesmo vínculo: 200 com a foto existente; o arquivo do perdedor é apagado", async () => {
    const colonia = await criarColonia(api);
    const id = randomUUID();
    const conteudo = conteudoUnico();
    const primeiro = await api.post("/fotos", formFoto({ id, coloniaId: colonia.id }, png(conteudo)));

    const res = await reenvioComCorrida({ id, coloniaId: colonia.id }, conteudo);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(primeiro.body);
    expect((await api.get(`/fotos?coloniaId=${colonia.id}`)).body).toEqual([primeiro.body]);
    expect(await arquivosComConteudo(conteudo)).toBe(1);
  });

  it("P2002 no insert com outro vínculo: 409 e nenhum arquivo a mais", async () => {
    const colonia = await criarColonia(api);
    const outra = await criarColonia(api);
    const id = randomUUID();
    const conteudo = conteudoUnico();
    await api.post("/fotos", formFoto({ id, coloniaId: colonia.id }, png(conteudo)));

    const res = await reenvioComCorrida({ id, coloniaId: outra.id }, conteudo);
    expect(res.status).toBe(409);
    expect(res.body).toEqual(CONFLITO);
    expect((await api.get(`/fotos?coloniaId=${outra.id}`)).body).toEqual([]);
    expect(await arquivosComConteudo(conteudo)).toBe(1);
  });
});
