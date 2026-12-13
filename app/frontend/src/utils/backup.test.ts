import { describe, expect, it } from "vitest";
import { contar, lerArquivoBackup, motivoBloqueioRestaurar, MSG_NAO_E_BACKUP } from "./backup";

const backup = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    metadados: { fonte: "Corbicula", recurso: "backup", exportadoEm: "2026-12-01T10:00:00.000Z" },
    usuario: { email: "x@y.z", meliponario: { nome: "Sítio das Abelhas" } },
    parametros: [{ id: "p1" }, { id: "p2" }],
    colonias: [{ id: "c1" }],
    avaliacoes: [{ id: "a1" }, { id: "a2" }, { id: "a3" }],
    producoes: [],
    fotos: [{ id: "f1" }, { id: "f2" }],
    historicoStatus: [{ id: "h1" }],
    protocolos: [{ id: "pr1" }],
    ...extra,
  });

describe("lerArquivoBackup", () => {
  it("backup válido: devolve os dados e a prévia das contagens", () => {
    const lido = lerArquivoBackup(backup());
    expect(lido).not.toHaveProperty("erro");
    if ("erro" in lido) return;
    expect(lido.previa).toEqual({
      exportadoEm: "2026-12-01T10:00:00.000Z",
      meliponario: "Sítio das Abelhas",
      colonias: 1,
      avaliacoes: 3,
      producoes: 0,
      historicoStatus: 1,
      parametros: 2,
      protocolos: 1,
      fotos: 2,
    });
    expect(lido.dados).toMatchObject({ metadados: { recurso: "backup" } });
  });

  it("backup antigo, sem histórico nem protocolos nem meliponário: contagens zeradas", () => {
    const lido = lerArquivoBackup(backup({ historicoStatus: undefined, protocolos: undefined, usuario: { meliponario: null } }));
    if ("erro" in lido) throw new Error(lido.erro);
    expect(lido.previa).toMatchObject({ historicoStatus: 0, protocolos: 0, meliponario: null });
  });

  it.each([
    ["CSV", "colonia_id,codigo\r\nabc,COL-001\r\n"],
    ["JSON de parâmetros", JSON.stringify({ formato: "corbicula-parametros", versao: 1, parametros: [] })],
    ["exportação JSON de colônias", JSON.stringify({ metadados: { fonte: "Corbicula", recurso: "colonias" }, dados: [] })],
    ["JSON de outra fonte", JSON.stringify({ metadados: { fonte: "Outro", recurso: "backup" } })],
    ["lista", "[]"],
    ["nulo", "null"],
  ])("%s: não é um backup do Corbicula", (_, texto) => {
    expect(lerArquivoBackup(texto)).toEqual({ erro: MSG_NAO_E_BACKUP });
  });

  it("coleção que não é lista: arquivo corrompido", () => {
    expect(lerArquivoBackup(backup({ colonias: {} }))).toEqual({ erro: 'O backup está corrompido: "colonias" não é uma lista.' });
  });
});

describe("motivoBloqueioRestaurar", () => {
  const emDia = { online: true, naFila: 0, fotosPendentes: 0, fotosParadas: 0 };

  it("online e sem pendências: liberado", () => {
    expect(motivoBloqueioRestaurar(emDia)).toBeNull();
  });

  it("offline: exige conexão", () => {
    expect(motivoBloqueioRestaurar({ ...emDia, online: false })).toMatch(/Sem conexão/);
  });

  it.each([{ naFila: 1 }, { fotosPendentes: 2 }, { fotosParadas: 1 }])("com pendências no aparelho (%o): pede para sincronizar", (pendencia) => {
    expect(motivoBloqueioRestaurar({ ...emDia, ...pendencia })).toMatch(/Sincronize/);
  });
});

describe("contar", () => {
  it("singular e plural", () => {
    expect(contar(1, "colônia", "colônias")).toBe("1 colônia");
    expect(contar(0, "colônia", "colônias")).toBe("0 colônias");
    expect(contar(1200, "avaliação", "avaliações")).toBe("1.200 avaliações");
  });
});
