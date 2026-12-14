import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErroApi } from "../../services/api/client";
import { exportacaoApi } from "../../services/api/endpoints";
import { pendenciasDoAparelho } from "../../services/offline/sessao";
import { pedirCargaCompleta, sincronizar } from "../../services/offline/sincronizacao";
import { useAuth } from "../../store/auth";
import { useSincronizacao } from "../../store/sincronizacao";
import type { ResumoImportacao } from "../../types/api";
import { Dados } from "./Dados";

const conexao = vi.hoisted(() => ({ online: true }));
vi.mock("../../hooks/useOnline", () => ({ useOnline: () => conexao.online }));
vi.mock("../../services/api/endpoints", () => ({
  exportacaoApi: { restaurarBackup: vi.fn(), backup: vi.fn(), fotos: vi.fn(), colonias: vi.fn(), avaliacoes: vi.fn(), producoes: vi.fn() },
}));
vi.mock("../../services/offline/sincronizacao", () => ({
  pedirCargaCompleta: vi.fn(async () => undefined),
  sincronizar: vi.fn(async () => ({ ok: true })),
  sincronizacaoOk: (r: { ok: boolean }) => r.ok,
}));
vi.mock("../../services/offline/sessao", () => ({
  pendenciasDoAparelho: vi.fn(async () => ({ operacoes: 0, fotos: 0, decisoes: 0, fotosParadas: 0 })),
}));
vi.mock("./Configuracoes", () => ({ VoltarConfiguracoes: () => null }));

const restaurarBackup = vi.mocked(exportacaoApi.restaurarBackup);

const BACKUP = {
  metadados: { fonte: "Corbicula", recurso: "backup", exportadoEm: "2026-12-01T10:00:00.000Z" },
  usuario: { meliponario: { nome: "Sítio Jataí" } },
  parametros: [{ id: "p1" }],
  colonias: [{ id: "c1" }, { id: "c2" }],
  avaliacoes: [{ id: "a1" }],
  producoes: [],
  fotos: [{ id: "f1" }],
  historicoStatus: [],
  protocolos: [],
};

const RESUMO: ResumoImportacao = {
  colonias: 2,
  avaliacoes: 1,
  producoes: 0,
  historicoStatus: 0,
  protocolos: { criados: 0, existentes: 0 },
  parametros: { criados: ["Sanidade"], existentes: [], reativados: [] },
  meliponario: "importado",
  fotosNaoImportadas: 1,
  especiesIgnoradas: [],
  coloniasSemEspecie: [],
};

const arquivo = (texto: () => Promise<string>, nome = "corbicula_backup.json") => ({ name: nome, size: 100, text: texto });

function renderizar() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <MemoryRouter>
        <Dados />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const seletor = () => screen.getByLabelText(/Escolher backup/) as HTMLInputElement;
const escolher = (f: ReturnType<typeof arquivo>) => fireEvent.change(seletor(), { target: { files: [f] } });
const escolherBackup = async () => {
  escolher(arquivo(async () => JSON.stringify(BACKUP)));
  return screen.findByRole("button", { name: /Restaurar$/ });
};

const ESTADO_INICIAL = useSincronizacao.getState();
beforeEach(() => {
  conexao.online = true;
  useSincronizacao.setState(ESTADO_INICIAL, true);
  useAuth.setState({ token: "t", usuario: { id: "u1" } as never });
  restaurarBackup.mockResolvedValue(RESUMO);
  vi.mocked(sincronizar).mockResolvedValue({ ok: true } as never);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Fotos em zip", () => {
  const botaoZip = () => screen.getByRole("button", { name: "Fotos (zip)" });

  it("baixa o zip; sem fotos só no aparelho, nenhum aviso", async () => {
    vi.mocked(exportacaoApi.fotos).mockResolvedValueOnce(undefined);
    renderizar();
    expect(screen.queryByText(/só neste aparelho/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ainda não disponível/)).not.toBeInTheDocument();
    fireEvent.click(botaoZip());
    await waitFor(() => expect(exportacaoApi.fotos).toHaveBeenCalledTimes(1));
    expect(exportacaoApi.backup).not.toHaveBeenCalled();
  });

  it("fotos só no aparelho: avisa quantas ficam de fora e o botão continua funcionando", async () => {
    useSincronizacao.setState({ fotosPendentes: 2, fotosParadas: 1 });
    renderizar();
    expect(screen.getByText(/3 fotos ainda estão só neste aparelho e ficam de fora do zip/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sincronização" })).toHaveAttribute("href", "/app/configuracoes/sync");
    act(() => useSincronizacao.setState({ fotosPendentes: 1, fotosParadas: 0 }));
    expect(screen.getByText(/1 foto ainda está só neste aparelho e fica de fora do zip/)).toBeInTheDocument();
    expect(botaoZip()).toBeEnabled();
    fireEvent.click(botaoZip());
    await waitFor(() => expect(exportacaoApi.fotos).toHaveBeenCalledTimes(1));
  });

  it("offline: botões do zip e do backup desabilitados", () => {
    conexao.online = false;
    renderizar();
    expect(botaoZip()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Baixar backup (JSON)" })).toBeDisabled();
  });

  it("erro do servidor (413): mostra a mensagem", async () => {
    vi.mocked(exportacaoApi.fotos).mockRejectedValueOnce(new ErroApi(413, "Fotos demais para um zip só: 70.000 arquivos, 3 GB."));
    renderizar();
    fireEvent.click(botaoZip());
    expect(await screen.findByText(/Fotos demais para um zip só/)).toBeInTheDocument();
  });
});

describe("Restaurar backup", () => {
  it("offline: mostra o motivo e não deixa escolher o arquivo", () => {
    conexao.online = false;
    renderizar();
    expect(screen.getByText("Sem conexão: restaurar um backup exige conexão.")).toBeInTheDocument();
    expect(seletor()).toBeDisabled();
  });

  it("com mudanças não enviadas: mostra o motivo e desabilita Restaurar", async () => {
    renderizar();
    const botao = await escolherBackup();
    expect(screen.getByText(/2 colônias/)).toBeInTheDocument();
    expect(screen.getByText(/1 foto registrada no backup não será importada/)).toBeInTheDocument();
    expect(botao).toBeEnabled();

    act(() => useSincronizacao.setState({ naFila: 2 }));
    expect(screen.getByText(/Há mudanças deste aparelho ainda não enviadas/)).toBeInTheDocument();
    expect(botao).toBeDisabled();
    expect(seletor()).toBeDisabled();
  });

  it("confere a fila no banco local antes de enviar: com pendência, recusa com o mesmo motivo", async () => {
    vi.mocked(pendenciasDoAparelho).mockResolvedValueOnce({ operacoes: 1, fotos: 0, decisoes: 0, fotosParadas: 0 });
    renderizar();
    fireEvent.click(await escolherBackup());
    expect(await screen.findByText(/Há mudanças deste aparelho ainda não enviadas/)).toBeInTheDocument();
    expect(pendenciasDoAparelho).toHaveBeenCalledWith("u1");
    expect(restaurarBackup).not.toHaveBeenCalled();
  });

  it("sucesso: envia o arquivo, mostra o resumo e baixa a cópia local (carga completa)", async () => {
    renderizar();
    fireEvent.click(await escolherBackup());
    expect(await screen.findByText("Backup restaurado")).toBeInTheDocument();
    expect(restaurarBackup).toHaveBeenCalledWith(BACKUP);
    expect(screen.getByText(/Entraram 2 colônias, 1 avaliação/)).toBeInTheDocument();
    expect(screen.getByText(/1 foto registrada no backup não foi importada/)).toBeInTheDocument();
    expect(await screen.findByText(/já estão neste aparelho/)).toBeInTheDocument();
    expect(pedirCargaCompleta).toHaveBeenCalledWith("u1");
    expect(sincronizar).toHaveBeenCalledWith("u1");
  });

  it("falha ao baixar a cópia local: 'Tentar de novo' repete a carga completa", async () => {
    vi.mocked(sincronizar).mockResolvedValueOnce({ ok: false } as never);
    renderizar();
    fireEvent.click(await escolherBackup());
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/já estão neste aparelho/)).toBeInTheDocument();
    expect(pedirCargaCompleta).toHaveBeenCalledTimes(2);
    expect(sincronizar).toHaveBeenCalledTimes(2);
  });

  it("sem resposta do servidor: avisa que pode já ter sido restaurado e oferece baixar a cópia local", async () => {
    restaurarBackup.mockRejectedValueOnce(new ErroApi(0, "Sem conexão com o servidor."));
    renderizar();
    fireEvent.click(await escolherBackup());
    expect(await screen.findByText(/o backup pode já ter sido restaurado/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Baixar os dados para este aparelho" }));
    await waitFor(() => expect(sincronizar).toHaveBeenCalledWith("u1"));
    expect(pedirCargaCompleta).toHaveBeenCalledWith("u1");
  });

  it("erro do servidor (409): mostra a mensagem", async () => {
    restaurarBackup.mockRejectedValueOnce(new ErroApi(409, "Só dá para restaurar um backup numa conta sem colônias, avaliações nem colheitas."));
    renderizar();
    fireEvent.click(await escolherBackup());
    expect(await screen.findByText(/numa conta sem colônias/)).toBeInTheDocument();
    expect(sincronizar).not.toHaveBeenCalled();
  });

  it("arquivo ilegível ou de outro tipo: mensagem e nada enviado", async () => {
    renderizar();
    escolher(arquivo(() => Promise.reject(new Error("NotReadableError"))));
    expect(await screen.findByText("Não foi possível ler o arquivo.")).toBeInTheDocument();

    escolher(arquivo(async () => "colonia_id,codigo\r\n", "colonias.csv"));
    expect(await screen.findByText("Este arquivo não é um backup do Corbicula.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Restaurar$/ })).not.toBeInTheDocument();
    expect(restaurarBackup).not.toHaveBeenCalled();
  });
});
