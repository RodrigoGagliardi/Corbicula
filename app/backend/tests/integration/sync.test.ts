import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify/types/instance";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/config/database";
import { coloniasService } from "../../src/modules/colonias/colonias.service";
import { producoesService } from "../../src/modules/producoes/producoes.service";
import { criarApp, criarColonia, criarParametros, idEspecie, novoUsuario, type Cliente } from "../helpers";

let app: FastifyInstance;

beforeAll(async () => {
  app = await criarApp();
});
afterAll(async () => {
  await app.close();
});

const agora = () => new Date().toISOString();

// updatedAt tem resolução de milissegundo: a pausa garante que a próxima escrita
// fique estritamente depois do instante comparado.
const pausa = () => new Promise((r) => setTimeout(r, 10));

// Fábricas de operações como o cliente offline as montaria.
const op = {
  criarColonia: (entidadeId: string, dados: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    tipo: "colonia",
    operacao: "create",
    entidadeId,
    criadoEm: agora(),
    dados: { dataEntrada: "2026-02-01T10:00:00.000Z", origem: "divisao", tipoCaixa: "INPA", ...dados },
  }),
  criarAvaliacao: (entidadeId: string, coloniaId: string, parametroId: string, classificacao = "bom") => ({
    id: randomUUID(),
    tipo: "avaliacao",
    operacao: "create",
    entidadeId,
    coloniaId,
    criadoEm: agora(),
    dados: { dataAvaliacao: "2026-02-01T10:30:00.000Z", parametros: [{ parametroId, classificacao }] },
  }),
  criarProducao: (entidadeId: string, coloniaId: string, quantidade = 100) => ({
    id: randomUUID(),
    tipo: "producao",
    operacao: "create",
    entidadeId,
    criadoEm: agora(),
    dados: { coloniaId, dataColheita: "2026-02-01T11:00:00.000Z", tipoProduto: "mel", quantidade, unidade: "ml" },
  }),
  atualizar: (tipo: string, entidadeId: string, dados: Record<string, unknown>, baseUpdatedAt?: string) => ({
    id: randomUUID(),
    tipo,
    operacao: "update",
    entidadeId,
    criadoEm: agora(),
    dados,
    ...(baseUpdatedAt && { baseUpdatedAt }),
  }),
  excluir: (tipo: string, entidadeId: string, coloniaId?: string) => ({
    id: randomUUID(),
    tipo,
    operacao: "delete",
    entidadeId,
    criadoEm: agora(),
    ...(coloniaId && { coloniaId }),
  }),
};

const status = (res: { body: { resultados: { status: string }[] } }) => res.body.resultados.map((r) => r.status);

describe("sync — push", () => {
  let api: Cliente;
  let parametroId: string;

  beforeAll(async () => {
    ({ api } = await novoUsuario(app));
    [parametroId] = (await criarParametros(api, 1)) as [string];
  });

  it("aplica em ordem: colônia criada offline + avaliação e colheita que a referenciam", async () => {
    const coloniaId = randomUUID();
    const avaliacaoId = randomUUID();
    const producaoId = randomUUID();
    const jatai = await idEspecie(api, "TETRANGU");

    const res = await api.post("/sync", {
      operacoes: [
        op.criarColonia(coloniaId, { especieId: jatai }),
        op.criarAvaliacao(avaliacaoId, coloniaId, parametroId, "medio"),
        op.criarProducao(producaoId, coloniaId),
      ],
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ processadas: 3, aplicadas: 3, erros: 0, conflitos: 0 });
    const colonia = await api.get(`/colonias/${coloniaId}`);
    expect(colonia.body.codigo).toMatch(/^TETRANGU-\d{3}$/);
    const av = await api.get(`/colonias/${coloniaId}/avaliacoes/${avaliacaoId}`);
    expect(av.body.scoreGeral).toBe(50); // mesmas regras da API REST
    expect((await api.get(`/producoes/${producaoId}`)).status).toBe(200);
  });

  it("é idempotente: reenviar a mesma operação não duplica nada", async () => {
    const coloniaId = randomUUID();
    const operacao = op.criarColonia(coloniaId);

    await api.post("/sync", { operacoes: [operacao] });
    const antes = (await api.get("/colonias")).body.length;
    const res = await api.post("/sync", { operacoes: [operacao, operacao] });

    expect(status(res)).toEqual(["duplicado", "duplicado"]);
    expect((await api.get("/colonias")).body.length).toBe(antes);
    expect(await prisma.syncQueue.count({ where: { id: operacao.id } })).toBe(1);
  });

  it("create repetido com outro id de operação conta como aplicado (a entidade já existe)", async () => {
    const coloniaId = randomUUID();
    await api.post("/sync", { operacoes: [op.criarColonia(coloniaId)] });
    const antes = (await api.get("/colonias")).body.length;

    const res = await api.post("/sync", { operacoes: [op.criarColonia(coloniaId)] });

    expect(status(res)).toEqual(["aplicado"]);
    expect((await api.get("/colonias")).body.length).toBe(antes);
  });

  it("uma operação com erro não interrompe o lote", async () => {
    const colonia = await criarColonia(api);
    const valida = op.criarProducao(randomUUID(), colonia.id, 10);
    const invalida = op.criarProducao(randomUUID(), colonia.id, -5);
    const semColonia = { ...op.criarAvaliacao(randomUUID(), colonia.id, parametroId), coloniaId: undefined };
    const coloniaInexistente = op.criarAvaliacao(randomUUID(), randomUUID(), parametroId);

    const res = await api.post("/sync", {
      operacoes: [invalida, semColonia, coloniaInexistente, valida],
    });

    expect(status(res)).toEqual(["erro", "erro", "erro", "aplicado"]);
    expect(res.body.resultados[0].erro).toContain("quantidade");
    expect(res.body.resultados[1].erro).toContain("coloniaId");
    expect(res.body.resultados[2].erro).toContain("Colônia não encontrada");
    expect((await api.get(`/producoes/${valida.entidadeId}`)).status).toBe(200);
  });

  it("operação que falhou pode ser reenviada com o mesmo id e corrigida", async () => {
    const colonia = await criarColonia(api);
    const operacao = op.criarProducao(randomUUID(), colonia.id, -1);

    expect(status(await api.post("/sync", { operacoes: [operacao] }))).toEqual(["erro"]);
    const corrigida = { ...operacao, dados: { ...operacao.dados, quantidade: 80 } };
    expect(status(await api.post("/sync", { operacoes: [corrigida] }))).toEqual(["aplicado"]);

    const registro = await prisma.syncQueue.findUnique({ where: { id: operacao.id } });
    expect(registro).toMatchObject({ tentativas: 2, sincronizado: true, resultado: "aplicado", ultimoErro: null });
  });

  it("erro inesperado volta como retentável, o resto do lote é aplicado e o reenvio depois aplica", async () => {
    const colonia = await criarColonia(api);
    const antes = op.criarProducao(randomUUID(), colonia.id, 10);
    const falha = op.criarProducao(randomUUID(), colonia.id, 20);
    const depois = op.criarProducao(randomUUID(), colonia.id, 30);
    const criarReal = producoesService.criar.bind(producoesService);
    const espiao = vi
      .spyOn(producoesService, "criar")
      .mockImplementationOnce(criarReal)
      .mockRejectedValueOnce(new Error("connection terminated unexpectedly"));

    try {
      const res = await api.post("/sync", { operacoes: [antes, falha, depois] });

      expect(res.status).toBe(200);
      expect(status(res)).toEqual(["aplicado", "erro", "aplicado"]);
      expect(res.body.resultados[1]).toMatchObject({ erro: "Erro interno ao aplicar a operação", retentavel: true });
      expect(res.body.resultados[0]).not.toHaveProperty("retentavel");
      expect(res.body.resultados[2]).not.toHaveProperty("retentavel");
      expect((await api.get(`/producoes/${falha.entidadeId}`)).status).toBe(404);
      expect((await api.get(`/producoes/${depois.entidadeId}`)).status).toBe(200);
      expect(await prisma.syncQueue.findUnique({ where: { id: falha.id } })).toMatchObject({
        resultado: "erro",
        sincronizado: false,
      });
    } finally {
      espiao.mockRestore();
    }

    // Servidor voltou: o mesmo id de operação é aplicado.
    expect(status(await api.post("/sync", { operacoes: [falha] }))).toEqual(["aplicado"]);
    expect((await api.get(`/producoes/${falha.entidadeId}`)).status).toBe(200);
  });

  it("depois de um erro retentável, as operações seguintes da mesma entidade ficam sem resultado e sem registro", async () => {
    const coloniaId = randomUUID();
    const criar = op.criarColonia(coloniaId);
    const excluir = op.excluir("colonia", coloniaId);
    const outra = op.criarColonia(randomUUID());
    const espiao = vi.spyOn(coloniasService, "criar").mockRejectedValueOnce(new Error("connection terminated unexpectedly"));

    try {
      const res = await api.post("/sync", { operacoes: [criar, excluir, outra] });

      expect(res.body.resultados.map((r: { id: string }) => r.id)).toEqual([criar.id, outra.id]);
      expect(res.body.resultados[0]).toMatchObject({ status: "erro", retentavel: true });
      expect(res.body.resultados[1]).toMatchObject({ status: "aplicado" });
      expect(res.body.processadas).toBe(2);
      expect(await prisma.syncQueue.findUnique({ where: { id: excluir.id } })).toBeNull();
    } finally {
      espiao.mockRestore();
    }

    // Reenvio na ordem: a colônia é criada e depois excluída (não volta à vida).
    expect(status(await api.post("/sync", { operacoes: [criar, excluir] }))).toEqual(["aplicado", "aplicado"]);
    expect((await api.get(`/colonias/${coloniaId}`)).status).toBe(404);
  });

  it("recusas não são retentáveis: validação, id malformado e erro 4xx", async () => {
    const colonia = await criarColonia(api);
    const invalida = op.criarProducao(randomUUID(), colonia.id, -1);
    const idMalformado = op.criarProducao(randomUUID(), colonia.id);
    const erro4xx = op.criarProducao(randomUUID(), colonia.id);
    // Como o Prisma devolve um id que não é UUID (P2007 / 22P02).
    const uuidInvalido = Object.assign(new Error("Inconsistent column data"), {
      code: "P2007",
      meta: { driverAdapterError: { cause: { originalCode: "22P02", originalMessage: 'invalid input syntax for type uuid: "abc"' } } },
    });
    const espiao = vi
      .spyOn(producoesService, "criar")
      .mockRejectedValueOnce(uuidInvalido)
      .mockRejectedValueOnce(Object.assign(new Error("Arquivo grande demais"), { statusCode: 413 }));

    try {
      const res = await api.post("/sync", { operacoes: [invalida, idMalformado, erro4xx] });

      expect(status(res)).toEqual(["erro", "erro", "erro"]);
      expect(res.body.resultados[1].erro).toBe("Registro não encontrado");
      expect(res.body.resultados[2].erro).toBe("Arquivo grande demais");
      for (const r of res.body.resultados) expect(r).not.toHaveProperty("retentavel");
    } finally {
      espiao.mockRestore();
    }
  });

  it("delete de entidade inexistente conta como aplicado; delete real remove", async () => {
    const colonia = await criarColonia(api);
    const res = await api.post("/sync", {
      operacoes: [op.excluir("producao", randomUUID()), op.excluir("colonia", colonia.id)],
    });
    expect(status(res)).toEqual(["aplicado", "aplicado"]);
    expect((await api.get(`/colonias/${colonia.id}`)).status).toBe(404);
  });

  it("delete respeita as regras da API (colônia com avaliações não é excluída)", async () => {
    const coloniaId = randomUUID();
    await api.post("/sync", {
      operacoes: [op.criarColonia(coloniaId), op.criarAvaliacao(randomUUID(), coloniaId, parametroId)],
    });
    const res = await api.post("/sync", { operacoes: [op.excluir("colonia", coloniaId)] });
    expect(status(res)).toEqual(["erro"]);
    expect((await api.get(`/colonias/${coloniaId}`)).status).toBe(200);
  });

  it("valida o lote (vazio ou acima de 500 operações → 400)", async () => {
    expect((await api.post("/sync", { operacoes: [] })).status).toBe(400);
    const muitas = Array.from({ length: 501 }, () => op.excluir("colonia", randomUUID()));
    expect((await api.post("/sync", { operacoes: muitas })).status).toBe(400);
  });
});

describe("sync — conflitos", () => {
  let api: Cliente;

  beforeAll(async () => {
    ({ api } = await novoUsuario(app));
  });

  it("sem baseUpdatedAt: last-write-wins", async () => {
    const colonia = await criarColonia(api);
    const res = await api.post("/sync", {
      operacoes: [op.atualizar("colonia", colonia.id, { observacoes: "offline" })],
    });
    expect(status(res)).toEqual(["aplicado"]);
    expect((await api.get(`/colonias/${colonia.id}`)).body.observacoes).toBe("offline");
  });

  it("baseUpdatedAt anterior à versão do servidor: conflito, não aplica e devolve a versão atual", async () => {
    const colonia = await criarColonia(api);
    const versaoVista = colonia.updatedAt;
    await pausa();
    await api.patch(`/colonias/${colonia.id}`, { observacoes: "editado online" });

    const res = await api.post("/sync", {
      operacoes: [op.atualizar("colonia", colonia.id, { observacoes: "editado offline" }, versaoVista)],
    });

    expect(res.body.conflitos).toBe(1);
    expect(res.body.resultados[0]).toMatchObject({
      status: "conflito",
      servidor: { id: colonia.id, observacoes: "editado online" },
    });
    expect((await api.get(`/colonias/${colonia.id}`)).body.observacoes).toBe("editado online");
  });

  it("baseUpdatedAt igual à versão do servidor: aplica", async () => {
    const colonia = await criarColonia(api);
    const res = await api.post("/sync", {
      operacoes: [op.atualizar("colonia", colonia.id, { observacoes: "ok" }, colonia.updatedAt)],
    });
    expect(status(res)).toEqual(["aplicado"]);
  });

  it("conflito pode ser resolvido reenviando o mesmo id com a base atualizada", async () => {
    const colonia = await criarColonia(api);
    await pausa();
    await api.patch(`/colonias/${colonia.id}`, { observacoes: "online" });
    const operacao = op.atualizar("colonia", colonia.id, { observacoes: "offline" }, colonia.updatedAt);

    const r1 = await api.post("/sync", { operacoes: [operacao] });
    expect(status(r1)).toEqual(["conflito"]);

    const resolvida = { ...operacao, baseUpdatedAt: r1.body.resultados[0].servidor.updatedAt };
    expect(status(await api.post("/sync", { operacoes: [resolvida] }))).toEqual(["aplicado"]);
    expect((await api.get(`/colonias/${colonia.id}`)).body.observacoes).toBe("offline");
  });

  it("update de registro inexistente é erro", async () => {
    const res = await api.post("/sync", {
      operacoes: [op.atualizar("producao", randomUUID(), { quantidade: 1 })],
    });
    expect(status(res)).toEqual(["erro"]);
  });
});

describe("sync — isolamento entre usuários", () => {
  it("não altera nem exclui registros de outro usuário", async () => {
    const dono = await novoUsuario(app);
    const intruso = await novoUsuario(app);
    const colonia = await criarColonia(dono.api);

    const res = await intruso.api.post("/sync", {
      operacoes: [
        op.atualizar("colonia", colonia.id, { status: "morta" }),
        op.excluir("colonia", colonia.id),
      ],
    });

    expect(res.body.resultados[0].status).toBe("erro");
    const depois = await dono.api.get(`/colonias/${colonia.id}`);
    expect(depois.status).toBe(200);
    expect(depois.body.status).toBe("ativa");
  });

  it("não aceita create com id de entidade que pertence a outro usuário", async () => {
    const dono = await novoUsuario(app);
    const intruso = await novoUsuario(app);
    const colonia = await criarColonia(dono.api);

    const res = await intruso.api.post("/sync", { operacoes: [op.criarColonia(colonia.id)] });
    expect(res.body.resultados[0].status).toBe("erro");
  });

  it("não reaproveita id de operação usado por outro usuário", async () => {
    const a = await novoUsuario(app);
    const b = await novoUsuario(app);
    const operacao = op.criarColonia(randomUUID());
    await a.api.post("/sync", { operacoes: [operacao] });

    const res = await b.api.post("/sync", { operacoes: [{ ...operacao, entidadeId: randomUUID() }] });
    expect(res.body.resultados[0]).toMatchObject({ status: "erro", erro: "id de operação já utilizado" });
  });
});

describe("sync — pull e status", () => {
  it("carga inicial traz tudo; incremental traz só o que mudou desde servidorEm", async () => {
    const { api } = await novoUsuario(app);
    const [parametroId] = await criarParametros(api, 1);
    const antiga = await criarColonia(api);

    const inicial = await api.get("/sync/alteracoes");
    expect(inicial.body.desde).toBeNull();
    expect(inicial.body.colonias.map((c: { id: string }) => c.id)).toEqual([antiga.id]);
    expect(inicial.body.parametros).toHaveLength(1);

    await pausa();
    const nova = await criarColonia(api);
    await api.post(`/colonias/${nova.id}/avaliacoes`, {
      dataAvaliacao: "2026-02-01T10:00:00.000Z",
      parametros: [{ parametroId, classificacao: "bom" }],
      acoesTomadas: ["alimentação"],
    });

    const incremental = await api.get(`/sync/alteracoes?desde=${encodeURIComponent(inicial.body.servidorEm)}`);
    expect(incremental.body.colonias.map((c: { id: string }) => c.id)).toEqual([nova.id]);
    expect(incremental.body.avaliacoes).toHaveLength(1);
    expect(incremental.body.avaliacoes[0].acoesTomadas).toEqual(["alimentação"]);
    expect(incremental.body.avaliacoes[0].parametros).toHaveLength(1);
    expect(incremental.body.parametros).toEqual([]);
    expect(incremental.body.idsAtuais.colonias.sort()).toEqual([antiga.id, nova.id].sort());
  });

  it("idsAtuais permite ao cliente detectar exclusões", async () => {
    const { api } = await novoUsuario(app);
    const c = await criarColonia(api);
    const antes = (await api.get("/sync/alteracoes")).body;
    await api.delete(`/colonias/${c.id}`);
    const depois = (await api.get(`/sync/alteracoes?desde=${encodeURIComponent(antes.servidorEm)}`)).body;
    expect(depois.idsAtuais.colonias).not.toContain(c.id);
  });

  it("criar, editar e excluir um critério por espécie faz o parâmetro voltar no pull incremental", async () => {
    const { api } = await novoUsuario(app);
    const [parametroId] = (await criarParametros(api, 1)) as [string];
    const jatai = await idEspecie(api, "TETRANGU");
    const mandacaia = await idEspecie(api, "MELIQUAD");
    const criterios = (texto: string) => ({ criterioBom: `${texto} bom`, criterioMedio: `${texto} médio`, criterioRuim: `${texto} ruim` });

    // Pull incremental a partir de um `desde` tirado logo antes da mudança.
    const puxarDepoisDe = async (mudar: () => Promise<unknown>) => {
      const { servidorEm } = (await api.get("/sync/alteracoes")).body;
      await pausa();
      await mudar();
      return (await api.get(`/sync/alteracoes?desde=${encodeURIComponent(servidorEm)}`)).body;
    };
    type CriterioPull = { especieId: string; criterioBom: string; criterioMedio: string; criterioRuim: string };
    const criteriosDoPull = (body: { parametros: { id: string; criteriosEspecie: CriterioPull[] }[] }) => {
      expect(body.parametros.map((p) => p.id)).toEqual([parametroId]);
      return Object.fromEntries(
        body.parametros[0]!.criteriosEspecie.map(({ especieId, criterioBom, criterioMedio, criterioRuim }) => [
          especieId,
          { criterioBom, criterioMedio, criterioRuim },
        ])
      );
    };

    // Criar
    const aposCriar = await puxarDepoisDe(async () => {
      const criado = await api.put(`/parametros/${parametroId}/especies/${jatai}`, criterios("jataí"));
      expect(criado.status).toBe(200);
      // A resposta do PUT continua trazendo a espécie embutida.
      expect(criado.body).toMatchObject({
        parametroId,
        especieId: jatai,
        ...criterios("jataí"),
        especie: { id: jatai, codigo: "TETRANGU", nomePopular: expect.any(String) },
      });
      expect(Object.keys(criado.body.especie).sort()).toEqual(["codigo", "id", "nomePopular"]);
      expect((await api.put(`/parametros/${parametroId}/especies/${mandacaia}`, criterios("mandaçaia"))).status).toBe(200);
    });
    expect(criteriosDoPull(aposCriar)).toEqual({ [jatai]: criterios("jataí"), [mandacaia]: criterios("mandaçaia") });

    // Editar
    const aposEditar = await puxarDepoisDe(() => api.put(`/parametros/${parametroId}/especies/${jatai}`, criterios("jataí v2")));
    expect(criteriosDoPull(aposEditar)).toEqual({ [jatai]: criterios("jataí v2"), [mandacaia]: criterios("mandaçaia") });

    // Excluir
    const aposExcluir = await puxarDepoisDe(async () => {
      expect((await api.delete(`/parametros/${parametroId}/especies/${mandacaia}`)).status).toBe(204);
    });
    expect(criteriosDoPull(aposExcluir)).toEqual({ [jatai]: criterios("jataí v2") });

    // Excluir um critério inexistente continua 404 e não toca no parâmetro.
    const semMudanca = await puxarDepoisDe(async () => {
      expect((await api.delete(`/parametros/${parametroId}/especies/${mandacaia}`)).status).toBe(404);
    });
    expect(semMudanca.parametros).toEqual([]);

    // Espécie inexistente (UUID válido, P2003): 404 e a transação não toca no parâmetro.
    const especieInexistente = await puxarDepoisDe(async () => {
      const res = await api.put(`/parametros/${parametroId}/especies/00000000-0000-4000-8000-000000000000`, criterios("fantasma"));
      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Espécie não encontrada");
    });
    expect(especieInexistente.parametros).toEqual([]);
  });

  it("status mostra a última sincronização e as operações não aplicadas", async () => {
    const { api } = await novoUsuario(app);
    expect((await api.get("/sync/status")).body).toEqual({ ultimaSincronizacao: null, naoAplicadas: [] });

    const colonia = await criarColonia(api);
    const falha = op.criarProducao(randomUUID(), colonia.id, -1);
    await api.post("/sync", { operacoes: [op.criarColonia(randomUUID()), falha] });

    const { body } = await api.get("/sync/status");
    expect(body.ultimaSincronizacao).toEqual(expect.any(String));
    expect(body.naoAplicadas).toEqual([
      expect.objectContaining({ id: falha.id, resultado: "erro", tipo: "producao" }),
    ]);
  });
});

describe("sync — dados de desfecho e contexto", () => {
  it("os campos novos passam pelo /sync com o mesmo resultado da rota REST", async () => {
    const { api } = await novoUsuario(app);
    const [parametroId] = (await criarParametros(api, 1)) as [string];
    const coloniaId = randomUUID();
    const avaliacaoId = randomUUID();
    const criar = op.criarAvaliacao(avaliacaoId, coloniaId, parametroId);
    criar.dados = {
      ...criar.dados,
      motivoInspecao: "retorno_acao",
      acoesTomadas: ["Alimentação artificial"],
      motivosAcoes: { "Alimentação artificial": "preventiva" },
    } as typeof criar.dados;

    const res = await api.post("/sync", {
      operacoes: [
        op.criarColonia(coloniaId),
        criar,
        op.atualizar("colonia", coloniaId, {
          status: "morta",
          motivoStatus: "frio",
          statusDesde: "2026-06-20T12:00:00.000Z",
        }),
        // Motivo incompatível: erro, nada aplicado.
        op.atualizar("colonia", coloniaId, { motivoStatus: "venda_doacao" }),
      ],
    });
    expect(status(res)).toEqual(["aplicado", "aplicado", "aplicado", "erro"]);
    expect(res.body.resultados[3].erro).toContain("venda_doacao");

    const av = (await api.get(`/colonias/${coloniaId}/avaliacoes/${avaliacaoId}`)).body;
    expect(av).toMatchObject({
      motivoInspecao: "retorno_acao",
      motivosAcoes: { "Alimentação artificial": "preventiva" },
      protocoloId: expect.any(String),
    });
    const colonia = (await api.get(`/colonias/${coloniaId}`)).body;
    expect(colonia).toMatchObject({ status: "morta", motivoStatus: "frio", statusDesde: "2026-06-20T12:00:00.000Z" });
    expect(colonia.historicoStatus).toHaveLength(1);

    // O pull traz a cópia do estado atual na colônia e os campos da avaliação.
    const pull = (await api.get("/sync/alteracoes")).body;
    expect(pull.colonias.find((c: { id: string }) => c.id === coloniaId)).toMatchObject({ motivoStatus: "frio" });
    expect(pull.avaliacoes.find((a: { id: string }) => a.id === avaliacaoId)).toMatchObject({
      motivoInspecao: "retorno_acao",
      motivosAcoes: { "Alimentação artificial": "preventiva" },
    });
  });

  it("payloads antigos na fila continuam válidos", async () => {
    const { api } = await novoUsuario(app);
    const [parametroId] = (await criarParametros(api, 1)) as [string];
    const coloniaId = randomUUID();
    const avaliacaoId = randomUUID();
    const res = await api.post("/sync", {
      operacoes: [
        op.criarColonia(coloniaId),
        op.criarAvaliacao(avaliacaoId, coloniaId, parametroId),
        op.atualizar("colonia", coloniaId, { status: "inativa" }),
      ],
    });
    expect(status(res)).toEqual(["aplicado", "aplicado", "aplicado"]);
    const av = (await api.get(`/colonias/${coloniaId}/avaliacoes/${avaliacaoId}`)).body;
    expect(av).toMatchObject({ motivoInspecao: null, motivosAcoes: null, climaFonte: null });
    expect((await api.get(`/colonias/${coloniaId}`)).body.historicoStatus).toHaveLength(1);
  });
});

describe("sync — data da mudança de status feita offline", () => {
  it("sem statusDesde, a data percebida é o instante da operação no cliente, não o da sincronização", async () => {
    const { api } = await novoUsuario(app);
    const coloniaId = randomUUID();
    await api.post("/sync", { operacoes: [op.criarColonia(coloniaId)] });

    const mudanca = { ...op.atualizar("colonia", coloniaId, { status: "inativa" }), criadoEm: "2026-06-01T10:00:00.000Z" };
    const res = await api.post("/sync", { operacoes: [mudanca] });

    expect(status(res)).toEqual(["aplicado"]);
    const colonia = (await api.get(`/colonias/${coloniaId}`)).body;
    expect(colonia.statusDesde).toBe("2026-06-01T10:00:00.000Z");
    expect(colonia.historicoStatus[0]).toMatchObject({ statusNovo: "inativa", dataPercebida: "2026-06-01T10:00:00.000Z" });
  });

  it("create já morta só com o motivo: a data percebida é o criadoEm da operação (no futuro, vale agora)", async () => {
    const { api } = await novoUsuario(app);
    const coloniaId = randomUUID();
    const criacao = { ...op.criarColonia(coloniaId, { status: "morta", motivoStatus: "frio" }), criadoEm: "2026-06-01T10:00:00.000Z" };

    expect(status(await api.post("/sync", { operacoes: [criacao] }))).toEqual(["aplicado"]);
    const colonia = (await api.get(`/colonias/${coloniaId}`)).body;
    expect(colonia).toMatchObject({ status: "morta", motivoStatus: "frio", statusDesde: "2026-06-01T10:00:00.000Z" });
    expect(colonia.historicoStatus).toHaveLength(1);
    expect(colonia.historicoStatus[0]).toMatchObject({
      statusAnterior: null,
      statusNovo: "morta",
      motivo: "frio",
      dataPercebida: "2026-06-01T10:00:00.000Z",
    });

    // Relógio do aparelho adiantado: criadoEm no futuro não vira data percebida.
    const outraId = randomUUID();
    const adiantada = {
      ...op.criarColonia(outraId, { status: "inativa", motivoStatus: "uniao" }),
      criadoEm: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    };
    expect(status(await api.post("/sync", { operacoes: [adiantada] }))).toEqual(["aplicado"]);
    const desde = new Date((await api.get(`/colonias/${outraId}`)).body.statusDesde).getTime();
    expect(desde).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("create já inativa com statusDesde: vale a data informada, não o criadoEm; sem data nem motivo, nada", async () => {
    const { api } = await novoUsuario(app);
    const comData = randomUUID();
    const semNada = randomUUID();
    const res = await api.post("/sync", {
      operacoes: [
        { ...op.criarColonia(comData, { status: "inativa", statusDesde: "2026-05-10T12:00:00.000Z" }), criadoEm: "2026-06-01T10:00:00.000Z" },
        op.criarColonia(semNada, { status: "morta" }),
      ],
    });

    expect(status(res)).toEqual(["aplicado", "aplicado"]);
    const colonia = (await api.get(`/colonias/${comData}`)).body;
    expect(colonia).toMatchObject({ statusDesde: "2026-05-10T12:00:00.000Z", motivoStatus: null });
    expect(colonia.historicoStatus[0]).toMatchObject({ statusAnterior: null, dataPercebida: "2026-05-10T12:00:00.000Z" });
    expect((await api.get(`/colonias/${semNada}`)).body).toMatchObject({ statusDesde: null, historicoStatus: [] });
  });

  it("create ativa com motivo: recusado com a mensagem do REST e nada criado", async () => {
    const { api } = await novoUsuario(app);
    const coloniaId = randomUUID();
    const res = await api.post("/sync", { operacoes: [op.criarColonia(coloniaId, { motivoStatus: "recuperada" })] });

    expect(res.body.resultados[0]).toMatchObject({
      status: "erro",
      erro: "Data e motivo do status só valem na criação de colônia inativa ou morta.",
    });
    expect(res.body.resultados[0]).not.toHaveProperty("retentavel");
    expect((await api.get(`/colonias/${coloniaId}`)).status).toBe(404);
  });
});
