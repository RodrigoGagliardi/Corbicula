import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuth } from "../../store/auth";
import { API_URL } from "./client";
import { alertasApi, exportacaoApi, syncApi } from "./endpoints";

// Contrato com o backend (GET /sync/alteracoes?desde=, app/backend/src/modules/sync).
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ servidorEm: "x" }), { status: 200 }));

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  useAuth.setState({ token: "tok", usuario: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const urlPedida = () => fetchMock.mock.calls[0]![0];

describe("alertasApi.resolverVarios", () => {
  it("envia as chaves ao lote; mais de 1000 vão em blocos de 1000 (limite do servidor)", async () => {
    // Respostas de uso único: o fetch dos outros testes continua o padrão.
    fetchMock
      .mockImplementationOnce(async () => new Response(null, { status: 204 }))
      .mockImplementationOnce(async () => new Response(null, { status: 204 }));
    const chaves = Array.from({ length: 1001 }, (_, i) => `score_baixo:${i}`);
    await alertasApi.resolverVarios(chaves);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const corpos = fetchMock.mock.calls.map(([url, init]) => ({ url, n: (JSON.parse(String(init!.body)) as { chaves: string[] }).chaves.length }));
    expect(corpos).toEqual([
      { url: `${API_URL}/alertas/resolvidos/lote`, n: 1000 },
      { url: `${API_URL}/alertas/resolvidos/lote`, n: 1 },
    ]);
  });
});

describe("syncApi.alteracoes", () => {
  it("sem desde: pede /sync/alteracoes sem query (carga completa)", async () => {
    await syncApi.alteracoes();
    expect(urlPedida()).toBe(`${API_URL}/sync/alteracoes`);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "GET", headers: { Authorization: "Bearer tok" } });
  });

  it("com desde: envia o ISO codificado em ?desde=", async () => {
    await syncApi.alteracoes("2026-11-05T10:00:00.000Z");
    expect(urlPedida()).toBe(`${API_URL}/sync/alteracoes?desde=2026-11-05T10%3A00%3A00.000Z`);
    expect(new URL(urlPedida()).searchParams.get("desde")).toBe("2026-11-05T10:00:00.000Z");
  });

  it("devolve o corpo da resposta", async () => {
    await expect(syncApi.alteracoes()).resolves.toEqual({ servidorEm: "x" });
  });
});

describe("exportacaoApi.restaurarBackup", () => {
  it("envia o próprio arquivo do backup em POST /exportacao/backup/importar", async () => {
    const backup = { metadados: { fonte: "Corbicula", recurso: "backup" }, colonias: [] };
    await exportacaoApi.restaurarBackup(backup);
    expect(urlPedida()).toBe(`${API_URL}/exportacao/backup/importar`);
    const init = fetchMock.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: "POST", headers: { "Content-Type": "application/json" } });
    expect(JSON.parse(String(init.body))).toEqual(backup);
  });
});

describe("exportacaoApi.restaurarFotos", () => {
  it("envia o zip em multipart (campo `arquivo`) para POST /exportacao/fotos/importar", async () => {
    const zip = new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], { type: "application/zip" });
    await exportacaoApi.restaurarFotos(zip, "corbicula_fotos.zip");
    expect(urlPedida()).toBe(`${API_URL}/exportacao/fotos/importar`);
    const init = fetchMock.mock.calls[0]![1]!;
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBeUndefined(); // o navegador põe o boundary
    const form = init.body as FormData;
    const arquivo = form.get("arquivo") as File;
    expect(arquivo.name).toBe("corbicula_fotos.zip");
    expect(new Uint8Array(await arquivo.arrayBuffer())).toEqual(new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
  });
});

describe("exportacaoApi.fotos", () => {
  it("baixa GET /exportacao/fotos autenticado e salva com o nome enviado pelo servidor", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array<number>(18).fill(0)]);
    fetchMock.mockImplementationOnce(
      async () =>
        new Response(zip, {
          status: 200,
          headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="corbicula_fotos_2026-12-14.zip"' },
        })
    );
    const originais = { criar: URL.createObjectURL, revogar: URL.revokeObjectURL };
    const criar = vi.fn((_b: Blob) => "blob:zip");
    const revogar = vi.fn();
    URL.createObjectURL = criar;
    URL.revokeObjectURL = revogar;
    const salvos: { nome: string; href: string }[] = [];
    const clique = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      salvos.push({ nome: this.download, href: this.href });
    });
    try {
      await exportacaoApi.fotos();
      expect(urlPedida()).toBe(`${API_URL}/exportacao/fotos`);
      expect(fetchMock.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: "Bearer tok" } });
      expect(salvos).toEqual([{ nome: "corbicula_fotos_2026-12-14.zip", href: "blob:zip" }]);
      expect(new Uint8Array(await criar.mock.calls[0]![0].arrayBuffer())).toEqual(zip);
      expect(revogar).toHaveBeenCalledWith("blob:zip");
    } finally {
      clique.mockRestore();
      URL.createObjectURL = originais.criar;
      URL.revokeObjectURL = originais.revogar;
    }
  });

  it("413 do servidor: erro com a mensagem dele", async () => {
    fetchMock.mockImplementationOnce(
      async () => new Response(JSON.stringify({ error: "Fotos demais para um zip só: 70.000 arquivos, 3 GB." }), { status: 413 })
    );
    await expect(exportacaoApi.fotos()).rejects.toMatchObject({ status: 413, message: expect.stringMatching(/^Fotos demais/) });
  });
});
