import { describe, expect, it } from "vitest";
import {
  aplicarResultados,
  baseParaUpdate,
  entidadesBloqueadas,
  ESPERAS_MS,
  esperaDaTentativa,
  MAX_BYTES_LOTE,
  MAX_FALHAS_SERVIDOR,
  MAX_LOTE,
  MENSAGEM_FALHAS_SERVIDOR,
  montarOperacao,
  paraEnvio,
  proximoLote,
  relacionadasDe,
  situacaoDaFoto,
  tamanhoDoEnvio,
  temPendenciaRelacionada,
} from "./fila";
import type { ColoniaServidor, OperacaoFila } from "./tipos";

let seq = 0;
function op(parcial: Partial<OperacaoFila> & Pick<OperacaoFila, "entidadeId">): OperacaoFila {
  seq += 1;
  return {
    id: `op${seq}`,
    tipo: "colonia",
    operacao: "update",
    dados: {},
    criadoEm: "2026-11-09T10:00:00.000Z",
    ordem: seq,
    estado: "pendente",
    tentativas: 0,
    relacionadas: [],
    ...parcial,
  };
}

describe("proximoLote: limite de tamanho", () => {
  const grande = (entidadeId: string, kb: number) => op({ entidadeId, dados: { observacoes: "x".repeat(kb * 1000) } });

  it("para antes de passar do limite em bytes, na ordem da fila", () => {
    const fila = [grande("c1", 300), grande("c2", 300), grande("c3", 300)];
    const lote = proximoLote(fila);
    expect(lote.map((o) => o.entidadeId)).toEqual(["c1", "c2"]);
    expect(lote.reduce((t, o) => t + tamanhoDoEnvio(o), 0)).toBeLessThanOrEqual(MAX_BYTES_LOTE);
  });

  it("uma operação maior que o limite vai sozinha (o servidor decide)", () => {
    const fila = [grande("c1", 900), grande("c2", 1)];
    expect(proximoLote(fila).map((o) => o.entidadeId)).toEqual(["c1"]);
  });

  it("o tamanho conta bytes UTF-8, não caracteres", () => {
    expect(tamanhoDoEnvio(op({ entidadeId: "c1", dados: { observacoes: "ção" } }))).toBe(
      tamanhoDoEnvio(op({ entidadeId: "c1", dados: { observacoes: "cao" } })) + 2
    );
  });
});

describe("situação das fotos guardadas", () => {
  const foto = (entidadeId: string, estado: "pendente" | "erro" = "pendente") => ({ entidadeId, estado });

  it("entidadesBloqueadas: a parada e, em cadeia, quem depende dela", () => {
    const fila = [
      op({ entidadeId: "c1", operacao: "create", estado: "erro" }),
      op({ tipo: "avaliacao", operacao: "create", entidadeId: "a1", relacionadas: ["c1"] }),
      op({ entidadeId: "c2", operacao: "create" }),
    ];
    expect([...entidadesBloqueadas(fila)].sort()).toEqual(["a1", "c1"]);
  });

  it("recusada (erro) vence tudo; presa quando o create do registro está bloqueado; senão aguardando", () => {
    const fila = [
      op({ entidadeId: "c1", operacao: "create", estado: "conflito" }),
      op({ tipo: "avaliacao", operacao: "create", entidadeId: "a1", relacionadas: ["c1"] }),
      op({ entidadeId: "c2", operacao: "create" }),
      op({ entidadeId: "c3", estado: "erro" }),
    ];
    expect(situacaoDaFoto(foto("c9", "erro"), fila)).toBe("recusada");
    expect(situacaoDaFoto(foto("c1"), fila)).toBe("presa");
    // Avaliação criada offline numa colônia cujo create parou: presa em cadeia.
    expect(situacaoDaFoto(foto("a1"), fila)).toBe("presa");
    // Create pendente e livre: sobe depois dele.
    expect(situacaoDaFoto(foto("c2"), fila)).toBe("aguardando");
    // Registro já no servidor (só um update parado na fila): o envio da foto não espera updates.
    expect(situacaoDaFoto(foto("c3"), fila)).toBe("aguardando");
  });
});

describe("relacionadasDe", () => {
  it("colônia: mãe e doadora; avaliação e colheita: a colônia", () => {
    expect(relacionadasDe("colonia", { coloniaMaeId: "m", coloniaDoadoraCampeirasId: "d" })).toEqual(["m", "d"]);
    expect(relacionadasDe("colonia", { coloniaMaeId: null })).toEqual([]);
    expect(relacionadasDe("avaliacao", {}, "c1")).toEqual(["c1"]);
    expect(relacionadasDe("producao", { coloniaId: "c2" })).toEqual(["c2"]);
  });
});

describe("temPendenciaRelacionada", () => {
  it("só conta operações da própria entidade ou das referenciadas", () => {
    const fila = [op({ entidadeId: "c1" })];
    expect(temPendenciaRelacionada(fila, ["a1", "c1"])).toBe(true);
    expect(temPendenciaRelacionada(fila, ["a1", "c2"])).toBe(false);
    expect(temPendenciaRelacionada([], ["c1"])).toBe(false);
  });

  it("também no sentido inverso: operação que referencia a entidade (excluir colônia com avaliação na fila)", () => {
    const fila = [op({ tipo: "avaliacao", operacao: "create", entidadeId: "a1", coloniaId: "c1", relacionadas: ["c1"] })];
    expect(temPendenciaRelacionada(fila, ["c1"])).toBe(true);
  });
});

describe("baseUpdatedAt", () => {
  it("só a primeira operação de uma entidade leva a versão editada", () => {
    expect(baseParaUpdate([], "c1", "2026-11-01T00:00:00.000Z")).toBe("2026-11-01T00:00:00.000Z");
    expect(baseParaUpdate([op({ entidadeId: "c1" })], "c1", "2026-11-01T00:00:00.000Z")).toBeUndefined();
    expect(baseParaUpdate([op({ entidadeId: "c2" })], "c1", "2026-11-01T00:00:00.000Z")).toBe("2026-11-01T00:00:00.000Z");
  });

  it("update leva só os campos mudados em relação à base (o formulário manda todos)", () => {
    const base = { id: "c1", observacoes: "antes", localizacao: "igual" } as ColoniaServidor;
    const o = montarOperacao([], { id: "x", tipo: "colonia", operacao: "update", entidadeId: "c1", dados: { observacoes: "nova", localizacao: "igual" }, criadoEm: "", base });
    expect(o.dados).toEqual({ observacoes: "nova" });
  });

  it("montarOperacao: update guarda base e baseUpdatedAt; create e delete não", () => {
    const base = { id: "c1", codigo: "COL-001" } as ColoniaServidor;
    const comum = { id: "x", tipo: "colonia" as const, entidadeId: "c1", dados: { coloniaMaeId: "m1" }, criadoEm: "2026-11-09T10:00:00.000Z", base, updatedAtEditado: "2026-11-01T00:00:00.000Z" };

    const update = montarOperacao([], { ...comum, operacao: "update" });
    expect(update).toMatchObject({ baseUpdatedAt: "2026-11-01T00:00:00.000Z", base, estado: "pendente", tentativas: 0, relacionadas: ["m1"] });

    const create = montarOperacao([], { ...comum, operacao: "create" });
    expect(create).not.toHaveProperty("baseUpdatedAt");
    expect(create).not.toHaveProperty("base");
  });
});

describe("proximoLote", () => {
  it("ordem de criação e no máximo 500 por lote", () => {
    const fila = Array.from({ length: MAX_LOTE + 3 }, (_, i) => op({ entidadeId: `e${i}` })).reverse();
    const lote = proximoLote(fila);
    expect(lote).toHaveLength(MAX_LOTE);
    expect(lote[0]!.entidadeId).toBe("e0");
    expect(lote.map((o) => o.ordem)).toEqual([...lote.map((o) => o.ordem)].sort((a, b) => a - b));
  });

  it("recusa no create da colônia segura a avaliação dela; outras entidades seguem", () => {
    const colonia = op({ entidadeId: "c1", operacao: "create", estado: "erro" });
    const avaliacao = op({ tipo: "avaliacao", operacao: "create", entidadeId: "a1", coloniaId: "c1", relacionadas: ["c1"] });
    const outra = op({ entidadeId: "c2" });
    expect(proximoLote([colonia, avaliacao, outra]).map((o) => o.entidadeId)).toEqual(["c2"]);
  });

  it("conflito segura as operações seguintes da mesma entidade (e as que dependem delas)", () => {
    const parada = op({ entidadeId: "c1", estado: "conflito" });
    const seguinte = op({ entidadeId: "c1" });
    const filhaDaSeguinte = op({ entidadeId: "c9", relacionadas: ["c1"] });
    expect(proximoLote([parada, seguinte, filhaDaSeguinte])).toEqual([]);
  });

  it("dependente de uma entidade criada no próprio lote fica para o lote seguinte", () => {
    const colonia = op({ entidadeId: "c1", operacao: "create" });
    const outra = op({ entidadeId: "c2", operacao: "update" });
    const avaliacao = op({ tipo: "avaliacao", operacao: "create", entidadeId: "a1", coloniaId: "c1", relacionadas: ["c1"] });
    expect(proximoLote([colonia, outra, avaliacao])).toEqual([colonia, outra]);
    // Já enviada a colônia (fora da fila), a avaliação segue.
    expect(proximoLote([outra, avaliacao])).toEqual([outra, avaliacao]);
  });

  it("operação anterior à parada não é bloqueada", () => {
    const antes = op({ entidadeId: "c1" });
    const parada = op({ entidadeId: "c1", estado: "erro" });
    expect(proximoLote([antes, parada])).toEqual([antes]);
  });
});

describe("aplicarResultados", () => {
  it("aplicado e duplicado saem; conflito e erro ficam parados; sem resultado continua pendente", () => {
    const [a, b, , d, e] = ["c1", "c2", "c3", "c4", "c5"].map((entidadeId) => op({ entidadeId }));
    // Conflito no mesmo campo (base "antes", aparelho "local", servidor "do servidor").
    const c = op({ entidadeId: "c3", dados: { observacoes: "local" }, base: { id: "c3", observacoes: "antes" } as ColoniaServidor });
    const mudancas = aplicarResultados(
      [a!, b!, c!, d!, e!],
      [
        { id: a!.id, status: "aplicado", entidadeId: "c1" },
        { id: b!.id, status: "duplicado", entidadeId: "c2" },
        { id: c!.id, status: "conflito", entidadeId: "c3", erro: "alterado no servidor", servidor: { id: "c3", observacoes: "do servidor" } },
        { id: d!.id, status: "erro", entidadeId: "c4", erro: "A espécie deve ser a mesma" },
      ]
    );
    expect(mudancas.remover).toEqual([a!.id, b!.id]);
    expect(mudancas.atualizar).toEqual([
      {
        ...c,
        estado: "conflito",
        tentativas: 1,
        ultimoErro: "alterado no servidor",
        servidor: { id: "c3", observacoes: "do servidor" },
        conflitos: [{ campo: "observacoes", local: "local", servidor: "do servidor" }],
      },
      { ...d, estado: "erro", tentativas: 1, ultimoErro: "A espécie deve ser a mesma" },
    ]);
  });
});

describe("aplicarResultados: erro retentável (falha inesperada do servidor)", () => {
  const retentavel = (o: OperacaoFila) => ({ id: o.id, status: "erro" as const, entidadeId: o.entidadeId, erro: "Erro interno ao aplicar a operação", retentavel: true as const });

  const T0 = Date.parse("2026-12-04T10:00:00.000Z");
  const iso = (ms: number) => new Date(ms).toISOString();

  it("continua pendente, sem mensagem de recusa, e soma 1 em falhasServidor com a hora da falha", () => {
    const o = op({ entidadeId: "c1", tentativas: 2, ultimoErro: "antigo" });
    const { remover, atualizar } = aplicarResultados([o], [retentavel(o)], T0);
    expect(remover).toEqual([]);
    expect(atualizar).toEqual([{ ...o, estado: "pendente", tentativas: 3, falhasServidor: 1, falhaServidorEm: iso(T0), ultimoErro: undefined }]);
    expect(atualizar[0]).not.toHaveProperty("ultimoErro");
  });

  it("falhas seguidas dentro da espera do degrau contam uma vez; depois da espera, contam de novo", () => {
    const o = op({ entidadeId: "c1" });
    const primeira = aplicarResultados([o], [retentavel(o)], T0).atualizar[0]!;
    // Outro ciclo logo depois (escrita, aba visível, botão): mesma contagem.
    const logoDepois = aplicarResultados([primeira], [retentavel(o)], T0 + 1_000).atualizar[0]!;
    expect(logoDepois).toMatchObject({ estado: "pendente", falhasServidor: 1, falhaServidorEm: iso(T0), tentativas: 2 });
    const quaseNaEspera = aplicarResultados([logoDepois], [retentavel(o)], T0 + esperaDaTentativa(1) - 1).atualizar[0]!;
    expect(quaseNaEspera).toMatchObject({ falhasServidor: 1 });
    // Passada a espera do 1º degrau (ESPERAS_MS[0]), conta de novo.
    const t2 = T0 + esperaDaTentativa(1);
    const depois = aplicarResultados([quaseNaEspera], [retentavel(o)], t2).atualizar[0]!;
    expect(depois).toMatchObject({ estado: "pendente", falhasServidor: 2, falhaServidorEm: iso(t2) });
  });

  it(`o ${MAX_FALHAS_SERVIDOR}º erro retentável espaçado vira decisão com a mensagem das falhas`, () => {
    expect(MAX_FALHAS_SERVIDOR).toBe(5);
    let atual = op({ entidadeId: "c1" });
    let agora = T0;
    for (let n = 1; n <= 4; n++) {
      atual = aplicarResultados([atual], [retentavel(atual)], agora).atualizar[0]!;
      expect(atual).toMatchObject({ estado: "pendente", falhasServidor: n });
      agora += esperaDaTentativa(n);
    }
    // 15 s + 30 s + 60 s + 120 s depois da primeira: uns 4 minutos, não segundos.
    expect(agora - T0).toBe(ESPERAS_MS.slice(0, 4).reduce((a, b) => a + b, 0));
    const [parada] = aplicarResultados([atual], [retentavel(atual)], agora).atualizar;
    expect(parada).toMatchObject({ estado: "erro", falhasServidor: 5, tentativas: 5, ultimoErro: MENSAGEM_FALHAS_SERVIDOR });
    expect(MENSAGEM_FALHAS_SERVIDOR).toContain("falhou 5 vezes");
  });

  it("lote misto: aplicadas saem; as que dependem da retentável ficam como estavam; recusa independente para", () => {
    const criar = op({ entidadeId: "c1", operacao: "create" });
    const outra = op({ entidadeId: "c2" });
    // Mesma entidade e dependente (avaliação da colônia): o servidor as recusa porque o create falhou.
    const editar = op({ entidadeId: "c1" });
    const avaliacao = op({ tipo: "avaliacao", operacao: "create", entidadeId: "a1", coloniaId: "c1", relacionadas: ["c1"] });
    const recusada = op({ entidadeId: "c3" });
    const { remover, atualizar } = aplicarResultados(
      [criar, outra, editar, avaliacao, recusada],
      [
        retentavel(criar),
        { id: outra.id, status: "aplicado", entidadeId: "c2" },
        { id: editar.id, status: "erro", entidadeId: "c1", erro: "Registro não encontrado no servidor" },
        { id: avaliacao.id, status: "erro", entidadeId: "a1", erro: "Colônia não encontrada" },
        { id: recusada.id, status: "erro", entidadeId: "c3", erro: "A espécie deve ser a mesma" },
      ]
    );
    expect(remover).toEqual([outra.id]);
    expect(atualizar).toEqual([
      expect.objectContaining({ id: criar.id, estado: "pendente", falhasServidor: 1 }),
      expect.objectContaining({ id: recusada.id, estado: "erro", ultimoErro: "A espécie deve ser a mesma" }),
    ]);
  });

  it("app sem o campo: erro sem retentavel continua parando como recusa", () => {
    const o = op({ entidadeId: "c1" });
    const [parada] = aplicarResultados([o], [{ id: o.id, status: "erro", entidadeId: "c1", erro: "Erro interno ao aplicar a operação" }]).atualizar;
    expect(parada).toMatchObject({ estado: "erro", ultimoErro: "Erro interno ao aplicar a operação" });
    expect(parada).not.toHaveProperty("falhasServidor");
  });
});

describe("aplicarResultados: junção por campos no conflito", () => {
  const SERVIDOR = { id: "c1", observacoes: "antes", localizacao: "nova do servidor", updatedAt: "2026-11-09T10:00:00.000Z", especie: { id: "e" }, _count: {} };
  const base = { id: "c1", observacoes: "antes", localizacao: "antiga" } as ColoniaServidor;

  it("campos distintos: volta a pendente só com o que mudou no aparelho, sobre a versão do servidor", () => {
    const o = op({ entidadeId: "c1", dados: { observacoes: "do aparelho", localizacao: "antiga" }, base, baseUpdatedAt: "2026-11-01T00:00:00.000Z" });
    const { remover, atualizar } = aplicarResultados([o], [{ id: o.id, status: "conflito", entidadeId: "c1", servidor: SERVIDOR }]);
    expect(remover).toEqual([]);
    expect(atualizar).toEqual([
      expect.objectContaining({ estado: "pendente", dados: { observacoes: "do aparelho" }, baseUpdatedAt: "2026-11-09T10:00:00.000Z", tentativas: 1 }),
    ]);
    // A nova base é a versão do servidor em formato de linha (sem os campos embutidos pela rota).
    expect(atualizar[0]!.base).toEqual({ id: "c1", observacoes: "antes", localizacao: "nova do servidor", updatedAt: "2026-11-09T10:00:00.000Z" });
    expect(atualizar[0]).not.toHaveProperty("servidor");
  });

  it("o servidor já tem os valores (update que expirou depois de aplicado): sai da fila", () => {
    const o = op({ entidadeId: "c1", dados: { localizacao: "nova do servidor" }, base });
    const { remover, atualizar } = aplicarResultados([o], [{ id: o.id, status: "conflito", entidadeId: "c1", servidor: SERVIDOR }]);
    expect(remover).toEqual([o.id]);
    expect(atualizar).toEqual([]);
  });
});

describe("paraEnvio", () => {
  it("envia só os campos do contrato do /sync", () => {
    const o = op({ entidadeId: "a1", tipo: "avaliacao", coloniaId: "c1", baseUpdatedAt: "2026-11-01T00:00:00.000Z", relacionadas: ["c1"], ultimoErro: "x" });
    expect(Object.keys(paraEnvio(o)).sort()).toEqual(["baseUpdatedAt", "coloniaId", "criadoEm", "dados", "entidadeId", "id", "operacao", "tipo"]);
  });
});
