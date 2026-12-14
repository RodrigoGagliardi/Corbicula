import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify/types/instance";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../../src/config/database";
import { LIMITES_ZIP } from "../../src/modules/exportacao/zip";
import { env } from "../../src/shared/env";
import { MSG_CONTA_COM_DADOS } from "../../src/modules/exportacao/exportacao.importar";
import { MSG_NAO_E_BACKUP } from "../../src/modules/exportacao/exportacao.types";
import {
  COLUNAS_AVALIACOES,
  COLUNAS_COLONIAS,
  COLUNAS_HISTORICO_STATUS,
  COLUNAS_PRODUCOES,
} from "../../src/modules/exportacao/exportacao.service";
import {
  cliente,
  criarApp,
  criarAvaliacao,
  criarColonia,
  criarParametros,
  formFoto,
  idEspecie,
  lerZip,
  novoUsuario,
  PNG,
  type Cliente,
} from "../helpers";

// Parser CSV mínimo (RFC 4180) só para os testes: lê de volta o que o app exporta,
// como R/pandas fariam, e devolve objetos {coluna: valor}.
function lerCsv(texto: string): Record<string, string>[] {
  const linhas: string[][] = [];
  let campo = "";
  let linha: string[] = [];
  let aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i]!;
    if (aspas) {
      if (ch === '"' && texto[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (ch === '"') aspas = false;
      else campo += ch;
    } else if (ch === '"') aspas = true;
    else if (ch === ",") {
      linha.push(campo);
      campo = "";
    } else if (ch === "\r" && texto[i + 1] === "\n") {
      linha.push(campo);
      linhas.push(linha);
      linha = [];
      campo = "";
      i++;
    } else campo += ch;
  }
  const [cabecalho, ...dados] = linhas;
  return dados.map((l) => Object.fromEntries(cabecalho!.map((c, j) => [c, l[j]!])));
}

let app: FastifyInstance;
let api: Cliente;
let params: string[];
let colA: { id: string; codigo: string };
let colB: { id: string; codigo: string };
let avJan: string;

beforeAll(async () => {
  app = await criarApp();
  ({ api } = await novoUsuario(app));
  params = await criarParametros(api, 3);
  const jatai = await idEspecie(api, "TETRANGU");
  colA = await criarColonia(api, { especieId: jatai, latitude: -30.03, longitude: -51.22 });
  colB = await criarColonia(api, { status: "morta", origem: "divisao", coloniaMaeId: colA.id });

  avJan = (
    await criarAvaliacao(
      api,
      colA.id,
      [
        { parametroId: params[0]!, classificacao: "bom" },
        { parametroId: params[1]!, classificacao: "medio" },
        { parametroId: params[2]!, classificacao: "ruim" },
      ],
      {
        dataAvaliacao: "2026-01-10T09:00:00.000Z",
        temperatura: 24.5,
        umidade: 65,
        condicaoClimatica: "ensolarado",
        acoesTomadas: ["alimentação", "limpeza"],
        observacoesGerais: 'rainha vista, "postura boa"',
      }
    )
  ).body.id;
  await criarAvaliacao(api, colB.id, [{ parametroId: params[0]!, classificacao: "ruim" }], {
    dataAvaliacao: "2026-05-10T09:00:00.000Z",
    temperatura: 12,
    umidade: 90,
    condicaoClimatica: "chuvoso",
  });

  const prod = await api.post("/producoes", {
    coloniaId: colA.id,
    dataColheita: "2026-03-01T12:00:00.000Z",
    tipoProduto: "mel",
    quantidade: 350.5,
    unidade: "ml",
    caracteristicas: { cor: "âmbar, claro", aroma: "floral" },
  });
  await api.post("/fotos", formFoto({ producaoId: prod.body.id }));
});
afterAll(async () => {
  await app.close();
});

describe("exportação — avaliações (formato longo)", () => {
  it("uma linha por avaliação × parâmetro, com as colunas documentadas", async () => {
    const res = await api.get("/exportacao/avaliacoes");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="corbicula_avaliacoes_\d{4}-\d{2}-\d{2}\.csv"/);
    expect(res.texto.split("\r\n")[0]).toBe(COLUNAS_AVALIACOES.join(","));

    const linhas = lerCsv(res.texto);
    expect(linhas).toHaveLength(4); // 3 parâmetros + 1 parâmetro
    const jan = linhas.filter((l) => l["avaliacao_id"] === avJan);
    expect(jan).toHaveLength(3);
    expect(jan.map((l) => [l["classificacao"], l["classificacao_pontos"]])).toEqual([
      ["bom", "100"],
      ["medio", "50"],
      ["ruim", "0"],
    ]);
    expect(jan[0]).toMatchObject({
      colonia_codigo: "TETRANGU-001",
      especie_codigo: "TETRANGU",
      data_avaliacao: "2026-01-10T09:00:00.000Z",
      temperatura_c: "24.5",
      umidade_pct: "65",
      score_geral: "50",
      status_geral: "atencao",
      n_parametros: "3",
      acoes_tomadas: "alimentação | limpeza",
      observacoes_gerais: 'rainha vista, "postura boa"',
      duracao_minutos: "",
    });
  });

  it("filtra por período e colônia", async () => {
    const periodo = lerCsv((await api.get("/exportacao/avaliacoes?desde=2026-04-01")).texto);
    expect(periodo).toHaveLength(1);
    expect(periodo[0]!["colonia_id"]).toBe(colB.id);

    const porColonia = lerCsv((await api.get(`/exportacao/avaliacoes?coloniaId=${colA.id}`)).texto);
    expect(new Set(porColonia.map((l) => l["colonia_id"]))).toEqual(new Set([colA.id]));

    const criticas = lerCsv((await api.get("/exportacao/avaliacoes?status=critica")).texto);
    expect(criticas).toHaveLength(1);
    expect(criticas[0]).toMatchObject({ colonia_id: colB.id, status_geral: "critica" });
  });

  it("JSON traz metadados, filtros e a metodologia do score", async () => {
    const res = await api.get("/exportacao/avaliacoes?formato=json&desde=2026-01-01");
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.body.metadados).toMatchObject({
      fonte: "Corbicula",
      recurso: "avaliacoes",
      totalRegistros: 4,
      metodologia: { classificacaoPontos: { bom: 100, medio: 50, ruim: 0 } },
    });
    expect(res.body.metadados.metodologia.score).toContain("n_bom × 100");
    expect(res.body.metadados.metodologia.clima).toContain("CC BY 4.0");
    expect(res.body.dados).toHaveLength(4);
  });

  it("recusa formato desconhecido (400)", async () => {
    expect((await api.get("/exportacao/avaliacoes?formato=xlsx")).status).toBe(400);
  });
});

describe("exportação — colônias e produções", () => {
  it("colônias: colunas documentadas, genealogia e filtro por status", async () => {
    const res = await api.get("/exportacao/colonias");
    expect(res.texto.split("\r\n")[0]).toBe(COLUNAS_COLONIAS.join(","));
    const linhas = lerCsv(res.texto);
    const filha = linhas.find((l) => l["colonia_id"] === colB.id)!;
    expect(filha).toMatchObject({ colonia_mae_codigo: "TETRANGU-001", status: "morta", n_avaliacoes: "1" });
    expect(linhas.find((l) => l["colonia_id"] === colA.id)).toMatchObject({ latitude: "-30.03", n_producoes: "1" });

    expect(lerCsv((await api.get("/exportacao/colonias?status=morta")).texto)).toHaveLength(1);
  });

  it("produções: escapa vírgulas e decompõe características em colunas", async () => {
    const res = await api.get("/exportacao/producoes");
    expect(res.texto.split("\r\n")[0]).toBe(COLUNAS_PRODUCOES.join(","));
    expect(res.texto).toContain('"âmbar, claro"');
    expect(lerCsv(res.texto)[0]).toMatchObject({
      quantidade: "350.5",
      unidade: "ml",
      cor: "âmbar, claro",
      aroma: "floral",
      sabor: "",
      n_fotos: "1",
    });
  });
});

describe("exportação — backup completo", () => {
  it("contém todos os dados do usuário, com JSON parseado e sem senha", async () => {
    const res = await api.get("/exportacao/backup");
    expect(res.headers["content-disposition"]).toMatch(/corbicula_backup_.*\.json/);
    const b = res.body;
    expect(b.metadados.recurso).toBe("backup");
    expect(b.colonias).toHaveLength(2);
    expect(b.avaliacoes).toHaveLength(2);
    expect(b.avaliacoes.find((a: { id: string }) => a.id === avJan).acoesTomadas).toEqual(["alimentação", "limpeza"]);
    expect(b.producoes[0].caracteristicas).toEqual({ cor: "âmbar, claro", aroma: "floral" });
    expect(b.parametros).toHaveLength(3);
    expect(b.fotos).toHaveLength(1);
    expect(res.texto).not.toMatch(/password|senha123|\$2[aby]\$/);
  });

  it("não inclui dados de outros usuários", async () => {
    const outro = await novoUsuario(app);
    const b = (await outro.api.get("/exportacao/backup")).body;
    expect(b.colonias).toEqual([]);
    expect(b.avaliacoes).toEqual([]);
    expect(b.producoes).toEqual([]);
    expect(b.fotos).toEqual([]);
    expect(lerCsv((await outro.api.get("/exportacao/avaliacoes")).texto)).toEqual([]);
  });
});

describe("exportação — dados de desfecho e contexto", () => {
  let u: Cliente;
  let ps: string[];
  let morta: { id: string; codigo: string };
  let viva: { id: string; codigo: string };
  let avContexto: string;
  let avAntiga: string;
  let avDepois: string;

  beforeAll(async () => {
    ({ api: u } = await novoUsuario(app));
    ps = await criarParametros(u, 2);
    morta = await criarColonia(u);
    viva = await criarColonia(u);

    // 1. Perda com data percebida e motivo.
    await u.patch(`/colonias/${morta.id}`, {
      status: "morta",
      statusDesde: "2026-06-15T12:00:00.000Z",
      motivoStatus: "fome_escassez",
    });
    // Saída do manejo (censura) e volta.
    await u.patch(`/colonias/${viva.id}`, { status: "inativa", motivoStatus: "venda_doacao", statusDesde: "2026-07-01T12:00:00.000Z" });
    await u.patch(`/colonias/${viva.id}`, { status: "ativa", motivoStatus: "correcao_registro", statusDesde: "2026-07-02T12:00:00.000Z" });

    const classif = [
      { parametroId: ps[0]!, classificacao: "bom" as const },
      { parametroId: ps[1]!, classificacao: "ruim" as const },
    ];
    // Registro "antigo": sem nenhum dos campos novos (protocolo apagado como antes da migration).
    avAntiga = (await criarAvaliacao(u, viva.id, classif, { dataAvaliacao: "2026-05-01T10:00:00.000Z" })).body.id;
    await prisma.avaliacao.update({ where: { id: avAntiga }, data: { protocoloId: null } });

    // 2. Inspeção porque algo chamou atenção, com alimentação como resposta.
    avContexto = (
      await criarAvaliacao(u, viva.id, classif, {
        dataAvaliacao: "2026-07-10T10:00:00.000Z",
        motivoInspecao: "problema_observado",
        temperatura: 19,
        acoesTomadas: ["Alimentação artificial", "Limpeza realizada"],
        motivosAcoes: { "Alimentação artificial": "resposta_problema" },
      })
    ).body.id;

    // 3. Critério editado: a próxima inspeção tem outro protocolo.
    await u.patch(`/parametros/${ps[0]}`, { criterioBom: "critério novo" });
    avDepois = (await criarAvaliacao(u, viva.id, classif, { dataAvaliacao: "2026-07-20T10:00:00.000Z" })).body.id;
  });

  it("colônias: status_desde, motivo e classe; colônias sem mudança ficam vazias", async () => {
    const res = await u.get("/exportacao/colonias");
    expect(res.texto.split("\r\n")[0]).toBe(COLUNAS_COLONIAS.join(","));
    const linhas = lerCsv(res.texto);
    expect(linhas.find((l) => l["colonia_id"] === morta.id)).toMatchObject({
      status: "morta",
      status_desde: "2026-06-15T12:00:00.000Z",
      motivo_status: "fome_escassez",
      classe_motivo_status: "evento",
    });
    expect(linhas.find((l) => l["colonia_id"] === viva.id)).toMatchObject({
      status: "ativa",
      motivo_status: "correcao_registro",
      classe_motivo_status: "",
    });

    // Colônia de outro arquivo/usuário sem mudança: campos vazios.
    const sem = lerCsv((await api.get("/exportacao/colonias")).texto).find((l) => l["colonia_id"] === colA.id)!;
    expect(sem).toMatchObject({ status_desde: "", motivo_status: "", motivo_status_detalhe: "", classe_motivo_status: "" });
  });

  it("avaliações: motivo da inspeção, motivos das ações, procedência do clima e protocolo", async () => {
    const res = await u.get("/exportacao/avaliacoes");
    expect(res.texto.split("\r\n")[0]).toBe(COLUNAS_AVALIACOES.join(","));
    const linhas = lerCsv(res.texto);
    const porAvaliacao = (id: string) => linhas.find((l) => l["avaliacao_id"] === id)!;

    const ctx = porAvaliacao(avContexto);
    expect(ctx).toMatchObject({
      motivo_inspecao: "problema_observado",
      clima_fonte: "digitado",
      acoes_tomadas: "Alimentação artificial | Limpeza realizada",
      motivos_acoes: "resposta_problema | ",
    });
    expect(ctx["protocolo_hash"]).toMatch(/^[0-9a-f]{64}$/);
    expect(porAvaliacao(avDepois)["protocolo_hash"]).toMatch(/^[0-9a-f]{64}$/);
    expect(porAvaliacao(avDepois)["protocolo_hash"]).not.toBe(ctx["protocolo_hash"]);
    expect(porAvaliacao(avDepois)["motivos_acoes"]).toBe("");

    expect(porAvaliacao(avAntiga)).toMatchObject({
      motivo_inspecao: "",
      motivo_inspecao_detalhe: "",
      clima_fonte: "",
      protocolo_hash: "",
      motivos_acoes: "",
    });
  });

  it("histórico de status em CSV e JSON, com classe evento/censura", async () => {
    const res = await u.get("/exportacao/historico-status");
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(/corbicula_historico-status_.*\.csv/);
    expect(res.texto.split("\r\n")[0]).toBe(COLUNAS_HISTORICO_STATUS.join(","));
    const linhas = lerCsv(res.texto);
    expect(linhas.map((l) => [l["colonia_codigo"], l["status_anterior"], l["status_novo"], l["motivo"], l["classe_motivo"]])).toEqual([
      [morta.codigo, "ativa", "morta", "fome_escassez", "evento"],
      [viva.codigo, "ativa", "inativa", "venda_doacao", "censura"],
      [viva.codigo, "inativa", "ativa", "correcao_registro", ""],
    ]);
    expect(linhas[0]!["data_percebida"]).toBe("2026-06-15T12:00:00.000Z");

    const json = await u.get(`/exportacao/historico-status?formato=json&coloniaId=${viva.id}`);
    expect(json.body.metadados).toMatchObject({ recurso: "historico-status", totalRegistros: 2 });
    expect(json.body.dados).toHaveLength(2);

    expect(lerCsv((await u.get("/exportacao/historico-status?desde=2026-07-02")).texto)).toHaveLength(1);
    expect((await u.get("/exportacao/historico-status?formato=xml")).status).toBe(400);
  });

  it("protocolos em JSON, com conteúdo e número de avaliações", async () => {
    const res = await u.get("/exportacao/protocolos");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.body.metadados.recurso).toBe("protocolos");
    expect(res.body.metadados.metodologia.protocolo).toContain("SHA-256");
    const dados = res.body.dados as { hash: string; nAvaliacoes: number; conteudo: { versao: number; itens: { criterioBom: string }[] } }[];
    expect(dados).toHaveLength(2);
    expect(dados.map((p) => p.conteudo.itens[0]!.criterioBom)).toEqual(["bom", "critério novo"]);
    expect(dados.map((p) => p.nAvaliacoes)).toEqual([1, 1]);
  });

  it("backup inclui o histórico de status, os protocolos e os campos novos", async () => {
    const b = (await u.get("/exportacao/backup")).body;
    expect(b.historicoStatus).toHaveLength(3);
    expect(b.protocolos).toHaveLength(2);
    expect(b.colonias.find((c: { id: string }) => c.id === morta.id)).toMatchObject({ motivoStatus: "fome_escassez" });
    expect(b.avaliacoes.find((a: { id: string }) => a.id === avContexto)).toMatchObject({
      motivoInspecao: "problema_observado",
      motivosAcoes: { "Alimentação artificial": "resposta_problema" },
      climaFonte: "digitado",
      protocoloId: expect.any(String),
    });

    const outro = (await (await novoUsuario(app)).api.get("/exportacao/backup")).body;
    expect(outro.historicoStatus).toEqual([]);
    expect(outro.protocolos).toEqual([]);
  });
});

describe("exportação — dados de desfecho: formato JSON e isolamento", () => {
  it("motivos_acoes: objeto no JSON, lista no CSV; ação chamada 'constructor' não lê o Object.prototype", async () => {
    const { api: v } = await novoUsuario(app);
    const [pid] = await criarParametros(v, 1);
    const col = await criarColonia(v);
    const av = await criarAvaliacao(v, col.id, [{ parametroId: pid!, classificacao: "bom" }], {
      acoesTomadas: ["constructor", "Alimentação artificial"],
      motivosAcoes: { "Alimentação artificial": "preventiva" },
    });
    expect(av.status).toBe(201);

    const csv = lerCsv((await v.get("/exportacao/avaliacoes")).texto);
    expect(csv[0]!["motivos_acoes"]).toBe(" | preventiva");

    const json = (await v.get("/exportacao/avaliacoes?formato=json")).body;
    expect(json.dados[0].motivos_acoes).toEqual({ "Alimentação artificial": "preventiva" });

    const semMotivo = await criarAvaliacao(v, col.id, [{ parametroId: pid!, classificacao: "bom" }], {
      acoesTomadas: ["constructor"],
    });
    const linhas = lerCsv((await v.get("/exportacao/avaliacoes")).texto);
    expect(linhas.find((l) => l["avaliacao_id"] === semMotivo.body.id)!["motivos_acoes"]).toBe("");
  });

  it("historico-status traz atualizado_em, diferente de registrado_em quando a entrada foi corrigida", async () => {
    const { api: v } = await novoUsuario(app);
    const col = await criarColonia(v);
    await v.patch(`/colonias/${col.id}`, { status: "morta" });
    let [linha] = lerCsv((await v.get("/exportacao/historico-status")).texto);
    expect(linha!["atualizado_em"]).toBe(linha!["registrado_em"]);

    await v.patch(`/colonias/${col.id}`, { motivoStatus: "orfandade" });
    [linha] = lerCsv((await v.get("/exportacao/historico-status")).texto);
    expect(linha!["motivo"]).toBe("orfandade");
    expect(linha!["atualizado_em"]! > linha!["registrado_em"]!).toBe(true);
  });

  it("colônia cadastrada já morta: com data e motivo, a entrada sai com status_anterior vazio; sem eles, status_desde vazio e nenhuma entrada", async () => {
    const { api: v } = await novoUsuario(app);
    const comDados = await criarColonia(v, { status: "morta", statusDesde: "2026-03-01T12:00:00.000Z", motivoStatus: "frio" });
    const semDados = await criarColonia(v, { status: "morta" });

    const historico = lerCsv((await v.get("/exportacao/historico-status")).texto);
    expect(historico).toHaveLength(1);
    expect(historico[0]).toMatchObject({
      colonia_codigo: comDados.codigo,
      status_anterior: "",
      status_novo: "morta",
      data_percebida: "2026-03-01T12:00:00.000Z",
      motivo: "frio",
      classe_motivo: "evento",
    });

    const colonias = lerCsv((await v.get("/exportacao/colonias")).texto);
    expect(colonias.find((l) => l["codigo"] === comDados.codigo)!["status_desde"]).toBe("2026-03-01T12:00:00.000Z");
    expect(colonias.find((l) => l["codigo"] === semDados.codigo)).toMatchObject({ status_desde: "", motivo_status: "" });
  });

  it("historico-status e protocolos nunca trazem dados de outro usuário", async () => {
    const dono = await novoUsuario(app);
    const [pid] = await criarParametros(dono.api, 1);
    const col = await criarColonia(dono.api);
    await dono.api.patch(`/colonias/${col.id}`, { status: "inativa", motivoStatus: "venda_doacao" });
    await criarAvaliacao(dono.api, col.id, [{ parametroId: pid!, classificacao: "bom" }]);
    expect(lerCsv((await dono.api.get("/exportacao/historico-status")).texto)).toHaveLength(1);
    expect((await dono.api.get("/exportacao/protocolos")).body.dados).toHaveLength(1);

    const outro = await novoUsuario(app);
    expect(lerCsv((await outro.api.get("/exportacao/historico-status")).texto)).toEqual([]);
    expect(lerCsv((await outro.api.get(`/exportacao/historico-status?coloniaId=${col.id}`)).texto)).toEqual([]);
    expect((await outro.api.get(`/exportacao/historico-status?formato=json&coloniaId=${col.id}`)).body.dados).toEqual([]);
    expect((await outro.api.get("/exportacao/protocolos")).body.dados).toEqual([]);
  });
});

// ─── Restaurar backup (POST /exportacao/backup/importar) ─────────────────────

type Registro = Record<string, any>;

// O backup sem o que muda de uma conta para outra (ids, userId, updatedAt): as
// relações viram referências estáveis (código da colônia, nome do parâmetro,
// hash do protocolo). Dois backups com o mesmo conteúdo ficam iguais.
function normalizar(b: Registro) {
  const codigo = new Map<string, string>(b.colonias.map((c: Registro) => [c.id, c.codigo]));
  const nomeParametro = new Map<string, string>(b.parametros.map((p: Registro) => [p.id, p.nome]));
  const hash = new Map<string, string>(b.protocolos.map((p: Registro) => [p.id, p.hash]));
  const ref = (mapa: Map<string, string>, id: string | null) => (id === null ? null : (mapa.get(id) ?? `?${id}`));
  const sem = (r: Registro, ...chaves: string[]) => Object.fromEntries(Object.entries(r).filter(([k]) => !chaves.includes(k)));

  return {
    totalRegistros: b.metadados.totalRegistros,
    meliponario: b.usuario.meliponario && sem(b.usuario.meliponario, "id", "userId", "updatedAt"),
    parametros: b.parametros.map((p: Registro) => ({
      ...sem(p, "id", "userId", "updatedAt", "criteriosEspecie"),
      criteriosEspecie: p.criteriosEspecie.map((c: Registro) => sem(c, "id", "parametroId", "updatedAt")),
    })),
    colonias: b.colonias.map((c: Registro) => ({
      ...sem(c, "id", "userId", "updatedAt", "coloniaMaeId", "coloniaDoadoraCampeirasId"),
      mae: ref(codigo, c.coloniaMaeId),
      doadora: ref(codigo, c.coloniaDoadoraCampeirasId),
    })),
    avaliacoes: b.avaliacoes.map((a: Registro) => ({
      ...sem(a, "id", "updatedAt", "coloniaId", "protocoloId", "parametros"),
      colonia: ref(codigo, a.coloniaId),
      protocolo: ref(hash, a.protocoloId),
      parametros: a.parametros
        .map((p: Registro) => ({ ...sem(p, "id", "avaliacaoId", "parametroId"), parametro: ref(nomeParametro, p.parametroId) }))
        .sort((x: Registro, y: Registro) => String(x["parametro"]).localeCompare(String(y["parametro"]))),
    })),
    producoes: b.producoes.map((p: Registro) => ({ ...sem(p, "id", "updatedAt", "coloniaId"), colonia: ref(codigo, p.coloniaId) })),
    // O histórico mantém o updatedAt (indica entrada corrigida).
    historicoStatus: b.historicoStatus.map((h: Registro) => ({ ...sem(h, "id", "coloniaId"), colonia: ref(codigo, h.coloniaId) })),
    protocolos: b.protocolos.map((p: Registro) => sem(p, "id", "userId")),
  };
}

const copia = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

// Conta nova com o token (para chamadas com app.inject e cabeçalhos próprios).
async function contaVazia() {
  const { api, email } = await novoUsuario(app);
  const token = (await cliente(app).post("/auth/login", { email, password: "senha123" })).body.token as string;
  return { api, token };
}

async function contagens(api: Cliente) {
  const b = (await api.get("/exportacao/backup")).body;
  return {
    parametros: b.parametros.length,
    colonias: b.colonias.length,
    avaliacoes: b.avaliacoes.length,
    producoes: b.producoes.length,
    historicoStatus: b.historicoStatus.length,
    protocolos: b.protocolos.length,
    meliponario: b.usuario.meliponario?.nome ?? null,
  };
}

const VAZIA = { parametros: 0, colonias: 0, avaliacoes: 0, producoes: 0, historicoStatus: 0, protocolos: 0, meliponario: null };

describe("restaurar backup", () => {
  let origem: Cliente;
  let backup: Registro;
  const importar = (api: Cliente, corpo: unknown) => api.post("/exportacao/backup/importar", corpo);
  const importarCru = (token: string, payload: string) =>
    app.inject({
      method: "POST",
      url: "/exportacao/backup/importar",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      payload,
    });

  beforeAll(async () => {
    ({ api: origem } = await novoUsuario(app));
    await origem.put("/users/me/meliponario", { nome: "Sítio Jataí", cidade: "Porto Alegre", estado: "RS", areaTotal: 2.5 });
    const ps = await criarParametros(origem, 3);
    const jatai = await idEspecie(origem, "TETRANGU");
    await origem.put(`/parametros/${ps[0]}/especies/${jatai}`, {
      criterioBom: "bom para jataí",
      criterioMedio: "médio para jataí",
      criterioRuim: "ruim para jataí",
    });

    const mae = await criarColonia(origem, {
      especieId: jatai,
      latitude: -30.03,
      longitude: -51.22,
      dimensoesCaixa: { altura: 20, largura: 15, profundidade: 30 },
      frequenciaInspecaoDias: 14,
    });
    const doadora = await criarColonia(origem, { observacoes: "doou campeiras" });
    const filha = await criarColonia(origem, { origem: "divisao", coloniaMaeId: mae.id, coloniaDoadoraCampeirasId: doadora.id });
    await criarColonia(origem, { status: "morta", statusDesde: "2026-03-01T12:00:00.000Z", motivoStatus: "frio" });
    await origem.patch(`/colonias/${doadora.id}`, { status: "inativa", motivoStatus: "venda_doacao", statusDesde: "2026-04-01T12:00:00.000Z" });
    // Correção da entrada: updatedAt ≠ createdAt no histórico.
    await origem.patch(`/colonias/${doadora.id}`, { motivoStatus: "uniao" });

    const clima = { temperatura: 24.5, umidade: 65, condicaoClimatica: "ensolarado" };
    const av1 = await criarAvaliacao(
      origem,
      mae.id,
      [
        { parametroId: ps[0]!, classificacao: "bom" },
        { parametroId: ps[1]!, classificacao: "medio" },
        { parametroId: ps[2]!, classificacao: "ruim" },
      ],
      {
        dataAvaliacao: "2026-01-15T09:00:00.000Z",
        ...clima,
        duracaoMinutos: 25,
        motivoInspecao: "problema_observado",
        acoesTomadas: ["Alimentação artificial", "Limpeza realizada"],
        motivosAcoes: { "Alimentação artificial": "resposta_problema" },
        observacoesGerais: "rainha vista",
      }
    );
    expect(av1.status).toBe(201);
    // Clima da API e avaliação antiga (sem protocolo): entram como estão, sem nova busca.
    await prisma.avaliacao.update({ where: { id: av1.body.id }, data: { climaFonte: "api_historico" } });
    const av2 = await criarAvaliacao(origem, filha.id, [{ parametroId: ps[0]!, classificacao: "ruim" }], {
      dataAvaliacao: "2026-02-15T09:00:00.000Z",
      ...clima,
    });
    await prisma.avaliacao.update({ where: { id: av2.body.id }, data: { protocoloId: null } });
    await origem.patch(`/parametros/${ps[0]}`, { criterioBom: "critério novo" });
    const av3 = await origem.post(`/colonias/${filha.id}/avaliacoes`, {
      dataAvaliacao: "2026-03-15T09:00:00.000Z",
      ...clima,
      parametros: [
        { parametroId: ps[0]!, classificacao: "bom" },
        { parametroId: ps[2]!, classificacao: "bom", valorNumerico: 7, observacoes: "sete potes" },
      ],
    });
    expect(av3.status).toBe(201);
    // Parâmetro desativado depois de usado: entra (inativo) porque as avaliações o referenciam.
    await origem.patch(`/parametros/${ps[2]}`, { ativo: false });

    const prod = await origem.post("/producoes", {
      coloniaId: mae.id,
      dataColheita: "2026-03-01T12:00:00.000Z",
      tipoProduto: "mel",
      quantidade: 350.5,
      unidade: "ml",
      caracteristicas: { cor: "âmbar", aroma: "floral" },
    });
    await origem.post("/producoes", {
      coloniaId: filha.id,
      dataColheita: "2026-04-01T12:00:00.000Z",
      tipoProduto: "polen",
      quantidade: 40,
      unidade: "g",
    });
    await origem.post("/fotos", formFoto({ producaoId: prod.body.id }));

    backup = (await origem.get("/exportacao/backup")).body;
  });

  it("ida e volta: o backup da conta restaurada tem o mesmo conteúdo, com ids novos", async () => {
    expect(backup.colonias).toHaveLength(4);
    expect(backup.avaliacoes).toHaveLength(3);
    expect(backup.historicoStatus).toHaveLength(2);
    // av1, av2 (protocolo ainda gravado, mas desligado da avaliação) e av3 (critério editado).
    expect(backup.protocolos).toHaveLength(3);
    expect(backup.fotos).toHaveLength(1);
    expect(backup.historicoStatus.some((h: Registro) => h.updatedAt !== h.createdAt)).toBe(true);

    const { api: destino } = await contaVazia();
    const perfilAntes = (await destino.get("/users/me")).body;
    const inicio = Date.now();
    const res = await importar(destino, backup);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      colonias: 4,
      avaliacoes: 3,
      producoes: 2,
      historicoStatus: 2,
      protocolos: { criados: 3, existentes: 0 },
      parametros: { criados: ["Parâmetro 1", "Parâmetro 2", "Parâmetro 3"], existentes: [], reativados: [] },
      meliponario: "importado",
      fotosNaoImportadas: 1,
      especiesIgnoradas: [],
      coloniasSemEspecie: [],
    });

    const restaurado = (await destino.get("/exportacao/backup")).body;
    expect(normalizar(restaurado)).toEqual(normalizar(backup));
    expect(restaurado.fotos).toEqual([]);

    // Ids novos; updatedAt = agora (o pull incremental do PWA traz tudo).
    const registros = (b: Registro) => [...b.colonias, ...b.avaliacoes, ...b.producoes, ...b.parametros] as Registro[];
    const idsOrigem = new Set(registros(backup).map((r) => r.id));
    for (const r of registros(restaurado)) {
      expect(idsOrigem.has(r.id)).toBe(false);
      expect(Date.parse(r.updatedAt)).toBeGreaterThanOrEqual(inicio - 1000);
    }
    const pull = (await destino.get(`/sync/alteracoes?desde=${new Date(inicio - 1000).toISOString()}`)).body;
    expect([pull.colonias.length, pull.avaliacoes.length, pull.producoes.length, pull.parametros.length]).toEqual([4, 3, 2, 3]);

    // E-mail e nome da conta não mudam.
    expect((await destino.get("/users/me")).body).toMatchObject({ email: perfilAntes.email, name: perfilAntes.name });
  });

  it("conta com colônia: 409 e nada gravado", async () => {
    const { api: destino } = await contaVazia();
    await criarColonia(destino);
    const antes = await contagens(destino);
    const res = await importar(destino, backup);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(MSG_CONTA_COM_DADOS);
    expect(await contagens(destino)).toEqual(antes);
  });

  it("arquivo errado (parâmetros, exportação de colônias, CSV, recurso ≠ backup): 400 e nada gravado", async () => {
    const { api: destino, token } = await contaVazia();
    const parametros = (await origem.get("/parametros/exportar")).body;
    const colonias = (await origem.get("/exportacao/colonias?formato=json")).body;
    const outroRecurso = { ...backup, metadados: { ...backup.metadados, recurso: "protocolos" } };
    for (const corpo of [parametros, colonias, outroRecurso, [backup]]) {
      const res = await importar(destino, corpo);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(MSG_NAO_E_BACKUP);
    }
    const csv = (await origem.get("/exportacao/colonias")).texto;
    const comoTexto = await importarCru(token, JSON.stringify(csv));
    expect(comoTexto.statusCode).toBe(400);
    expect(comoTexto.json().error).toBe(MSG_NAO_E_BACKUP);
    expect(await contagens(destino)).toEqual(VAZIA);
  });

  it("relação quebrada ou tipo errado: 400 com o registro e o campo, nada gravado", async () => {
    const { api: destino } = await contaVazia();

    const semColonia = copia(backup);
    semColonia.avaliacoes[1].coloniaId = "00000000-0000-4000-8000-000000000000";
    let res = await importar(destino, semColonia);
    expect(res.status).toBe(400);
    expect(res.body.detalhes[0]).toEqual({
      campo: "avaliacoes.1.coloniaId",
      mensagem: 'avaliacoes[1].coloniaId: a colônia "00000000-0000-4000-8000-000000000000" não está nas colônias do arquivo.',
    });

    const semParametro = copia(backup);
    semParametro.parametros = semParametro.parametros.filter((p: Registro) => p.nome !== "Parâmetro 2");
    res = await importar(destino, semParametro);
    expect(res.status).toBe(400);
    const i = semParametro.avaliacoes.findIndex((a: Registro) => a.parametros.length === 3);
    expect(res.body.detalhes[0].campo).toMatch(new RegExp(`^avaliacoes\\.${i}\\.parametros\\.\\d\\.parametroId$`));
    expect(res.body.detalhes[0].mensagem).toContain("não está nos parâmetros do arquivo");

    const tipoErrado = copia(backup);
    tipoErrado.producoes[0].quantidade = "muito";
    res = await importar(destino, tipoErrado);
    expect(res.status).toBe(400);
    expect(res.body.detalhes[0].campo).toBe("producoes.0.quantidade");
    expect(res.body.detalhes[0].mensagem).toMatch(/^producoes\[0\]\.quantidade: /);

    expect(await contagens(destino)).toEqual(VAZIA);
  });

  it("espécie fora do catálogo: colônia sem espécie, listada no resumo", async () => {
    const { api: destino } = await contaVazia();
    const outra = copia(backup);
    const mae = outra.colonias.find((c: Registro) => c.especie?.codigo === "TETRANGU");
    mae.especie = { codigo: "XXXXYYYY", nomeCientifico: "Inexistente" };
    outra.parametros[0].criteriosEspecie[0].especie = { codigo: "XXXXYYYY" };
    const res = await importar(destino, outra);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ especiesIgnoradas: ["XXXXYYYY"], coloniasSemEspecie: [mae.codigo] });
    const b = (await destino.get("/exportacao/backup")).body;
    expect(b.colonias.find((c: Registro) => c.codigo === mae.codigo)).toMatchObject({ especieId: null, especie: null });
    expect(b.parametros[0].criteriosEspecie).toEqual([]);
  });

  it("conta com meliponário e parâmetros: mantém os dela; parâmetros casados pelo nome normalizado", async () => {
    const { api: destino } = await contaVazia();
    await destino.put("/users/me/meliponario", { nome: "Meu Meliponário" });
    const meu = await destino.post("/parametros", {
      nome: "PARAMETRO 3",
      criterioBom: "meu bom",
      criterioMedio: "meu médio",
      criterioRuim: "meu ruim",
    });
    await destino.patch(`/parametros/${meu.body.id}`, { ativo: false });
    const res = await importar(destino, backup);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      meliponario: "mantido",
      parametros: { criados: ["Parâmetro 1", "Parâmetro 2"], existentes: ["PARAMETRO 3"], reativados: [] },
    });

    const b = (await destino.get("/exportacao/backup")).body;
    expect(b.usuario.meliponario.nome).toBe("Meu Meliponário");
    expect(b.parametros).toHaveLength(3);
    // Critérios da conta mantidos; o do backup também está inativo, então não reativa.
    expect(b.parametros.find((p: Registro) => p.id === meu.body.id)).toMatchObject({ criterioBom: "meu bom", ativo: false });
    // As avaliações do "Parâmetro 3" apontam para o parâmetro da conta.
    const avaliados = b.avaliacoes.flatMap((a: Registro) => a.parametros).filter((p: Registro) => p.parametroId === meu.body.id);
    expect(avaliados).toHaveLength(2);
  });

  it("parâmetro da conta desativado e ativo no backup: reativado", async () => {
    const { api: destino } = await contaVazia();
    const meu = await destino.post("/parametros", { nome: "parametro 1", criterioBom: "b", criterioMedio: "m", criterioRuim: "r" });
    await destino.patch(`/parametros/${meu.body.id}`, { ativo: false });
    const res = await importar(destino, backup);
    expect(res.body.parametros).toMatchObject({ existentes: ["parametro 1"], reativados: ["parametro 1"] });
    expect((await destino.get(`/parametros/${meu.body.id}`)).body).toMatchObject({ ativo: true, criterioBom: "b" });
  });

  it("arquivo grande: acima de 1 MB é aceito; acima de 50 MB, 413 em pt-BR", async () => {
    const { api: destino, token } = await contaVazia();
    const grande = copia(backup);
    grande.colonias[0].observacoes = "a".repeat(2 * 1024 * 1024);
    expect((await importar(destino, grande)).status).toBe(200);

    const enorme = await importarCru(token, `{"x":"${"a".repeat(50 * 1024 * 1024 + 1)}"}`);
    expect(enorme.statusCode).toBe(413);
    expect(enorme.json().error).toBe("Conteúdo grande demais: o limite é 50 MB.");
  });

  it("transação: uma falha na última gravação (colheitas) não deixa nada", async () => {
    const { api: destino } = await contaVazia();
    const comFalha = copia(backup);
    // O Postgres recusa o caractere NUL em texto: a falha vem depois de gravados
    // meliponário, parâmetros, protocolos, colônias, histórico e avaliações.
    comFalha.producoes[comFalha.producoes.length - 1].observacoes = "nul\u0000aqui";
    const res = await importar(destino, comFalha);
    expect(res.status).toBe(500);
    expect(await contagens(destino)).toEqual(VAZIA);
    // Depois da falha, o backup sem o defeito entra normalmente.
    expect((await importar(destino, backup)).status).toBe(200);
  });

  it("protocolo com o mesmo hash já na conta: reaproveitado pelas avaliações restauradas", async () => {
    const { api: destino } = await contaVazia();
    // Os mesmos parâmetros e critérios da avaliação de 15/03 do backup: a filha herdou
    // a espécie da mãe (jataí), então o Parâmetro 1 entra com o critério da espécie.
    const jatai = await idEspecie(destino, "TETRANGU");
    const p1 = await destino.post("/parametros", { nome: "Parâmetro 1", criterioBom: "bom", criterioMedio: "médio", criterioRuim: "ruim" });
    await destino.put(`/parametros/${p1.body.id}/especies/${jatai}`, {
      criterioBom: "bom para jataí",
      criterioMedio: "médio para jataí",
      criterioRuim: "ruim para jataí",
    });
    const p3 = await destino.post("/parametros", { nome: "Parâmetro 3", criterioBom: "bom", criterioMedio: "médio", criterioRuim: "ruim" });
    const col = await criarColonia(destino, { especieId: jatai });
    const av = await criarAvaliacao(
      destino,
      col.id,
      [
        { parametroId: p1.body.id, classificacao: "bom" },
        { parametroId: p3.body.id, classificacao: "bom" },
      ],
      { temperatura: 20, umidade: 50, condicaoClimatica: "nublado" }
    );
    expect(av.status).toBe(201);
    const [protocolo] = (await destino.get("/exportacao/protocolos")).body.dados;
    expect(backup.protocolos.map((p: Registro) => p.hash)).toContain(protocolo.hash);
    expect((await destino.delete(`/colonias/${col.id}/avaliacoes/${av.body.id}`)).status).toBe(204);
    expect((await destino.delete(`/colonias/${col.id}`)).status).toBe(204);

    const res = await importar(destino, backup);
    expect(res.status).toBe(200);
    expect(res.body.protocolos).toEqual({ criados: 2, existentes: 1 });
    const b = (await destino.get("/exportacao/backup")).body;
    expect(b.protocolos).toHaveLength(3);
    const marco = b.avaliacoes.find((a: Registro) => a.dataAvaliacao === "2026-03-15T09:00:00.000Z");
    expect(marco.protocoloId).toBe(protocolo.protocoloId);
  });

  it.each([
    [
      "protocolo de avaliação fora do arquivo",
      (b: Registro) => {
        const i = b.avaliacoes.findIndex((a: Registro) => a.protocoloId !== null);
        b.avaliacoes[i].protocoloId = "00000000-0000-4000-8000-000000000001";
        return `avaliacoes.${i}.protocoloId`;
      },
    ],
    [
      "colônia mãe fora do arquivo",
      (b: Registro) => {
        const i = b.colonias.findIndex((c: Registro) => c.coloniaMaeId !== null);
        b.colonias[i].coloniaMaeId = "00000000-0000-4000-8000-000000000002";
        return `colonias.${i}.coloniaMaeId`;
      },
    ],
    [
      "dois parâmetros com nomes que só diferem em maiúsculas/acentos",
      (b: Registro) => {
        b.parametros[1].nome = "PARAMETRO 1";
        return "parametros.1.nome";
      },
    ],
  ])("400 (%s): registro e campo, nada gravado", async (_, estragar) => {
    const { api: destino } = await contaVazia();
    const ruim = copia(backup);
    const campo = estragar(ruim);
    const res = await importar(destino, ruim);
    expect(res.status).toBe(400);
    expect(res.body.detalhes[0].campo).toBe(campo);
    expect(await contagens(destino)).toEqual(VAZIA);
  });

  it("backup antigo (sem histórico, protocolos, status detalhado nem createdAt): entra com o que tem", async () => {
    const { api: destino } = await contaVazia();
    const antigo = copia(backup);
    delete antigo.historicoStatus;
    delete antigo.protocolos;
    const semCriadoEm = (r: Registro) => delete r.createdAt;
    for (const c of antigo.colonias) {
      for (const k of ["status", "statusDesde", "motivoStatus", "motivoStatusDetalhe", "createdAt"]) delete c[k];
    }
    for (const a of antigo.avaliacoes) {
      delete a.protocoloId;
      semCriadoEm(a);
      a.parametros.forEach(semCriadoEm);
    }
    antigo.parametros.forEach((p: Registro) => {
      semCriadoEm(p);
      p.criteriosEspecie.forEach(semCriadoEm);
    });
    antigo.producoes.forEach(semCriadoEm);
    delete antigo.usuario.meliponario.createdAt;

    const res = await importar(destino, antigo);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      colonias: 4,
      avaliacoes: 3,
      producoes: 2,
      historicoStatus: 0,
      protocolos: { criados: 0, existentes: 0 },
      parametros: { criados: ["Parâmetro 1", "Parâmetro 2", "Parâmetro 3"], existentes: [], reativados: [] },
      meliponario: "importado",
      fotosNaoImportadas: 1,
      especiesIgnoradas: [],
      coloniasSemEspecie: [],
    });
    const b = (await destino.get("/exportacao/backup")).body;
    expect(b.colonias.map((c: Registro) => [c.status, c.statusDesde, c.motivoStatus])).toEqual(
      Array(4).fill(["ativa", null, null])
    );
    expect(b.avaliacoes.map((a: Registro) => a.protocoloId)).toEqual([null, null, null]);
    expect(b.historicoStatus).toEqual([]);
    expect(b.protocolos).toEqual([]);
  });
});

describe("exportação — fotos em zip", () => {
  type Enviada = { id: string; url: string; createdAt: string; conteudo: Buffer };
  let dono: Cliente;
  let colonia: { id: string; codigo: string };
  let avaliacaoId: string;
  let producaoId: string;
  let fluxo: { id: string; parametroId: string };
  let populacao: { id: string; parametroId: string };
  const enviadas: Record<string, Enviada> = {};
  let alheia: Enviada;

  // Conteúdo único por foto: o zip tem de trazer exatamente os bytes enviados.
  async function enviar(cli: Cliente, campos: Record<string, string>, tipo = "image/jpeg"): Promise<Enviada> {
    const conteudo = Buffer.concat([PNG, Buffer.from(randomUUID())]);
    const res = await cli.post("/fotos", formFoto(campos, { conteudo, tipo }));
    if (res.status !== 201) throw new Error(`foto falhou: ${res.status} ${res.texto}`);
    return { ...res.body, conteudo };
  }

  const baixar = async (cli: Cliente) => {
    const res = await cli.get("/exportacao/fotos");
    expect(res.status).toBe(200);
    const entradas = lerZip(res.bruto);
    const indice = JSON.parse(entradas.find((e) => e.nome === "fotos.json")!.conteudo.toString("utf8"));
    return { res, entradas, indice };
  };

  const caminhoNoDisco = (url: string) => path.join(env.UPLOADS_DIR, url.slice("/uploads/".length));

  beforeAll(async () => {
    ({ api: dono } = await novoUsuario(app));
    const pFluxo = await dono.post("/parametros", { nome: "Fluxo de entrada", criterioBom: "b", criterioMedio: "m", criterioRuim: "r" });
    const pPop = await dono.post("/parametros", { nome: "População", criterioBom: "b", criterioMedio: "m", criterioRuim: "r" });
    colonia = await criarColonia(dono, { especieId: await idEspecie(dono, "TETRANGU") });
    const av = await criarAvaliacao(
      dono,
      colonia.id,
      [
        { parametroId: pFluxo.body.id, classificacao: "bom" },
        { parametroId: pPop.body.id, classificacao: "medio" },
      ],
      { dataAvaliacao: "2026-03-15T10:00:00.000Z" }
    );
    avaliacaoId = av.body.id;
    const doParametro = (id: string) => av.body.parametros.find((p: { parametroId: string }) => p.parametroId === id);
    fluxo = doParametro(pFluxo.body.id);
    populacao = doParametro(pPop.body.id);
    producaoId = (
      await dono.post("/producoes", {
        coloniaId: colonia.id,
        dataColheita: "2026-04-02T12:00:00.000Z",
        tipoProduto: "mel",
        quantidade: 200,
        unidade: "ml",
      })
    ).body.id;

    enviadas["colonia"] = await enviar(dono, { coloniaId: colonia.id, legenda: "Entrada da caixa" });
    enviadas["avaliacao"] = await enviar(dono, { avaliacaoId });
    enviadas["fluxo1"] = await enviar(dono, { avaliacaoParametroId: fluxo.id });
    enviadas["fluxo2"] = await enviar(dono, { avaliacaoParametroId: fluxo.id });
    enviadas["populacao"] = await enviar(dono, { avaliacaoParametroId: populacao.id }, "image/webp");
    enviadas["colheita"] = await enviar(dono, { producaoId });

    // createdAt fixos: o desempate entre fotos da mesma data (e o sufixo -2) não
    // depende de dois envios caírem no mesmo milissegundo nem do relógio.
    const fixos: [string, string][] = [
      ["avaliacao", "2026-12-01T00:00:00.000Z"],
      ["fluxo1", "2026-12-01T00:00:01.000Z"],
      ["fluxo2", "2026-12-01T00:00:02.000Z"],
      ["populacao", "2026-12-01T00:00:03.000Z"],
      ["colonia", "2026-11-20T12:00:00.000Z"],
    ];
    for (const [chave, createdAt] of fixos) {
      await prisma.foto.update({ where: { id: enviadas[chave]!.id }, data: { createdAt: new Date(createdAt) } });
      enviadas[chave]!.createdAt = createdAt;
    }

    const outro = await novoUsuario(app);
    alheia = await enviar(outro.api, { coloniaId: (await criarColonia(outro.api)).id });
  });

  it("zip com uma pasta por colônia, nomes legíveis, as imagens enviadas e o índice fotos.json", async () => {
    const { res, entradas, indice } = await baixar(dono);
    expect(res.headers["content-type"]).toBe("application/zip");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="corbicula_fotos_\d{4}-\d{2}-\d{2}\.zip"$/);

    const pasta = colonia.codigo;
    expect(pasta).toBe("TETRANGU-001");
    const diaColonia = "2026-11-20";
    const esperado: [string, string][] = [
      [`${pasta}/2026-03-15_avaliacao.jpg`, "avaliacao"],
      [`${pasta}/2026-03-15_avaliacao_Fluxo-de-entrada.jpg`, "fluxo1"],
      [`${pasta}/2026-03-15_avaliacao_Fluxo-de-entrada-2.jpg`, "fluxo2"],
      [`${pasta}/2026-03-15_avaliacao_Populacao.webp`, "populacao"],
      [`${pasta}/2026-04-02_colheita_mel.jpg`, "colheita"],
      [`${pasta}/${diaColonia}_colonia.jpg`, "colonia"],
    ];
    expect(entradas.map((e) => e.nome)).toEqual([...esperado.map(([nome]) => nome), "fotos.json"]);
    for (const [nome, chave] of esperado) {
      const entrada = entradas.find((e) => e.nome === nome)!;
      expect(entrada.metodo, nome).toBe(0); // STORE: sem recompressão
      expect(entrada.conteudo.equals(enviadas[chave]!.conteudo), nome).toBe(true);
    }
    // Outra conta: nem o arquivo nem o registro.
    expect(entradas.some((e) => e.conteudo.equals(alheia.conteudo))).toBe(false);
    expect(JSON.stringify(indice)).not.toContain(alheia.id);

    expect(indice.metadados).toMatchObject({ fonte: "Corbicula", recurso: "fotos", totalRegistros: 6 });
    expect(indice.ausentes).toEqual([]);
    const porArquivo = Object.fromEntries(indice.fotos.map((f: { arquivo: string }) => [f.arquivo, f]));
    expect(porArquivo[`${pasta}/2026-03-15_avaliacao_Fluxo-de-entrada-2.jpg`]).toEqual({
      arquivo: `${pasta}/2026-03-15_avaliacao_Fluxo-de-entrada-2.jpg`,
      id: enviadas["fluxo2"]!.id,
      legenda: null,
      tamanhoKb: Math.ceil(enviadas["fluxo2"]!.conteudo.length / 1024),
      createdAt: enviadas["fluxo2"]!.createdAt,
      colonia: { id: colonia.id, codigo: pasta },
      avaliacao: { id: avaliacaoId, dataAvaliacao: "2026-03-15T10:00:00.000Z" },
      parametro: { id: fluxo.parametroId, nome: "Fluxo de entrada", avaliacaoParametroId: fluxo.id },
      colheita: null,
    });
    expect(porArquivo[`${pasta}/2026-04-02_colheita_mel.jpg`]).toMatchObject({
      id: enviadas["colheita"]!.id,
      avaliacao: null,
      parametro: null,
      colheita: { id: producaoId, dataColheita: "2026-04-02T12:00:00.000Z", tipoProduto: "mel" },
    });
    expect(porArquivo[`${pasta}/${diaColonia}_colonia.jpg`]).toMatchObject({
      id: enviadas["colonia"]!.id,
      legenda: "Entrada da caixa",
      avaliacao: null,
      colheita: null,
    });
    // As mesmas fotos do backup (registro a registro, pelo id).
    const backup = (await dono.get("/exportacao/backup")).body;
    expect(indice.fotos.map((f: { id: string }) => f.id).sort()).toEqual(backup.fotos.map((f: { id: string }) => f.id).sort());
  });

  it("conta sem fotos: zip só com o fotos.json, lista vazia", async () => {
    const vazia = await novoUsuario(app);
    const { entradas, indice } = await baixar(vazia.api);
    expect(entradas.map((e) => e.nome)).toEqual(["fotos.json"]);
    expect(indice.fotos).toEqual([]);
    expect(indice.ausentes).toEqual([]);
    expect(indice.metadados.totalRegistros).toBe(0);
  });

  it("arquivo que não está no disco: as demais entram e o índice o lista em ausentes", async () => {
    const conta = await novoUsuario(app);
    const col = await criarColonia(conta.api);
    const fica = await enviar(conta.api, { coloniaId: col.id });
    const some = await enviar(conta.api, { coloniaId: col.id, legenda: "sumiu" });
    await unlink(caminhoNoDisco(some.url));

    const { entradas, indice } = await baixar(conta.api);
    expect(entradas).toHaveLength(2);
    expect(entradas[0]!.conteudo.equals(fica.conteudo)).toBe(true);
    expect(indice.fotos.map((f: { id: string }) => f.id)).toEqual([fica.id]);
    expect(indice.ausentes).toEqual([
      expect.objectContaining({ id: some.id, legenda: "sumiu", url: some.url, colonia: { id: col.id, codigo: col.codigo } }),
    ]);
    expect(indice.ausentes[0]).not.toHaveProperty("arquivo");
    expect(indice.metadados.totalRegistros).toBe(1); // só as que entraram no zip
  });

  it("acima dos limites do formato: 413 em pt-BR e nada do zip enviado", async () => {
    const originais = { ...LIMITES_ZIP };
    try {
      LIMITES_ZIP.arquivos = 6; // 6 fotos + fotos.json
      const muitos = await dono.get("/exportacao/fotos");
      expect(muitos.status).toBe(413);
      expect(muitos.headers["content-type"]).toMatch(/^application\/json/);
      expect(muitos.headers["content-disposition"]).toBeUndefined();
      expect(muitos.body.error).toMatch(/^Fotos demais para um zip só: 7 arquivos, /);

      Object.assign(LIMITES_ZIP, originais);
      LIMITES_ZIP.bytes = 1000;
      const grande = await dono.get("/exportacao/fotos");
      expect(grande.status).toBe(413);
      expect(grande.body.error).toMatch(/^Fotos demais para um zip só: /);
    } finally {
      Object.assign(LIMITES_ZIP, originais);
    }
    expect((await dono.get("/exportacao/fotos")).status).toBe(200);
  });

  it("exige login", async () => {
    expect((await cliente(app).get("/exportacao/fotos")).status).toBe(401);
  });
});
