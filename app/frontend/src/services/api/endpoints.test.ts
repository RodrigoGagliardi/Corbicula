import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuth } from "../../store/auth";
import { API_URL, ErroApi, MSG_ABA_BLOQUEADA } from "./client";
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

describe("exportações por link de uso único", () => {
  // window.open: guarda o que seria aberto, sem navegar; `bloquear` imita o
  // bloqueador de pop-ups (o navegador devolve null).
  function capturarAberturas({ bloquear = false } = {}) {
    const abertos: { href: string; target: string; aba: { opener: unknown } | null }[] = [];
    const abrir = vi.spyOn(window, "open").mockImplementation((href, target) => {
      const aba = bloquear ? null : { opener: window as unknown };
      abertos.push({ href: String(href), target: String(target), aba });
      return aba as unknown as Window | null;
    });
    return { abertos, restaurar: () => abrir.mockRestore() };
  }

  const responderLink = (url: string) =>
    fetchMock.mockImplementationOnce(
      async () => new Response(JSON.stringify({ url, expiraEm: "2026-12-17T12:01:00.000Z" }), { status: 200 })
    );

  it("fotos: pede o link com login e o abre numa aba nova; o arquivo não passa pela memória do app", async () => {
    responderLink("/exportacao/fotos?download=a.b.c");
    const criarBlob = vi.spyOn(URL, "createObjectURL");
    const blob = vi.spyOn(Response.prototype, "blob");
    const { abertos, restaurar } = capturarAberturas();
    try {
      await exportacaoApi.fotos();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(urlPedida()).toBe(`${API_URL}/exportacao/link`);
      const init = fetchMock.mock.calls[0]![1]!;
      expect(init).toMatchObject({ method: "POST", headers: { Authorization: "Bearer tok" } });
      expect(JSON.parse(String(init.body))).toEqual({ caminho: "/exportacao/fotos" });
      // Aba nova, sem acesso de volta ao app (opener anulado).
      expect(abertos).toEqual([{ href: `${API_URL}/exportacao/fotos?download=a.b.c`, target: "_blank", aba: { opener: null } }]);
      expect(blob).not.toHaveBeenCalled();
      expect(criarBlob).not.toHaveBeenCalled();
    } finally {
      restaurar();
      blob.mockRestore();
      criarBlob.mockRestore();
    }
  });

  it("cada exportação pede o link do próprio caminho, com a consulta exata", async () => {
    const comToken = (caminho: string) => `${caminho}${caminho.includes("?") ? "&" : "?"}download=t`;
    const { abertos, restaurar } = capturarAberturas();
    const casos: [() => Promise<void>, string][] = [
      [() => exportacaoApi.backup(), "/exportacao/backup"],
      [() => exportacaoApi.colonias("json"), "/exportacao/colonias?formato=json"],
      [
        () => exportacaoApi.avaliacoes({ coloniaId: "c1", parametroId: "p1", classificacao: "ruim", desde: "2026-01-01" }, "csv"),
        "/exportacao/avaliacoes?coloniaId=c1&desde=2026-01-01&formato=csv",
      ],
      [() => exportacaoApi.producoes({ tipoProduto: "mel" }, "json"), "/exportacao/producoes?tipoProduto=mel&formato=json"],
    ];
    try {
      for (const [baixar, caminho] of casos) {
        fetchMock.mockClear();
        responderLink(comToken(caminho));
        await baixar();
        expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toEqual({ caminho });
      }
      expect(abertos.map((a) => a.href)).toEqual(casos.map(([, c]) => `${API_URL}${comToken(c)}`));
    } finally {
      restaurar();
    }
  });

  it("falha ao pedir o link: erro com a mensagem do servidor e nada aberto", async () => {
    fetchMock.mockImplementationOnce(
      async () => new Response(JSON.stringify({ error: "Este endereço não pode ser baixado por link." }), { status: 400 })
    );
    const { abertos, restaurar } = capturarAberturas();
    try {
      await expect(exportacaoApi.fotos()).rejects.toMatchObject({ status: 400, message: "Este endereço não pode ser baixado por link." });
      expect(abertos).toEqual([]);
    } finally {
      restaurar();
    }
  });

  it("aba bloqueada pelo navegador: erro em pt-BR pedindo para permitir pop-ups", async () => {
    responderLink("/exportacao/fotos?download=a.b.c");
    const { abertos, restaurar } = capturarAberturas({ bloquear: true });
    try {
      const erro = await exportacaoApi.fotos().catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroApi);
      expect(erro).toMatchObject({ status: 0, message: MSG_ABA_BLOQUEADA });
      expect(abertos).toHaveLength(1);
    } finally {
      restaurar();
    }
  });

  it("sem conexão: ErroApi status 0 e nada aberto", async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch");
    });
    const { abertos, restaurar } = capturarAberturas();
    try {
      await expect(exportacaoApi.backup()).rejects.toMatchObject({ status: 0 });
      expect(abertos).toEqual([]);
    } finally {
      restaurar();
    }
  });
});
