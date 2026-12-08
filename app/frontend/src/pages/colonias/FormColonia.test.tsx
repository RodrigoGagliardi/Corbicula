import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useColonia } from "../../hooks/useDados";
import { coloniasApi } from "../../services/api/endpoints";
import { pendenciaDoRegistro, substituirPendencia } from "../../services/offline/decisoes";
import type { ColoniaDetalhada } from "../../types/api";
import { FormColonia } from "./FormColonia";

// useDados e a store de preferências carregam matchMedia (ausente no jsdom).
vi.mock("../../hooks/useDados", () => ({
  chaves: { colonias: ["colonias"] },
  useColonia: vi.fn(),
  useColonias: () => ({ data: [] }),
  useEspecies: () => ({ data: [] }),
}));
vi.mock("../../store/preferencias", () => ({
  usePreferencias: (seletor: (s: { diasInspecaoAtrasada: number }) => unknown) => seletor({ diasInspecaoAtrasada: 30 }),
}));
vi.mock("../../services/api/endpoints", () => ({ coloniasApi: { criar: vi.fn(), atualizar: vi.fn() } }));
vi.mock("../../services/offline/decisoes", () => ({
  substituirPendencia: vi.fn(async () => ({ id: "c1" })),
  pendenciaDoRegistro: vi.fn(async () => null),
}));

const criar = vi.mocked(coloniasApi.criar);
const atualizar = vi.mocked(coloniasApi.atualizar);

const COLONIA = {
  id: "c1",
  codigo: "TETRANGU-001",
  dataEntrada: "2026-10-01T12:00:00.000Z",
  origem: "captura",
  tipoCaixa: "INPA",
  dimensoesCaixa: null,
  localizacao: null,
  latitude: null,
  longitude: null,
  observacoes: null,
  status: "ativa",
  statusDesde: null,
  motivoStatus: null,
  motivoStatusDetalhe: null,
  frequenciaInspecaoDias: null,
  especieId: null,
  coloniaMaeId: null,
  coloniaDoadoraCampeirasId: null,
  coloniaMae: null,
  coloniasFilhas: [],
  coloniaDoadoraCampeiras: null,
  coloniasReceptorasCampeiras: [],
} as unknown as ColoniaDetalhada;

function renderizar(caminho: string) {
  const cliente = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter initialEntries={[caminho]}>
        <Routes>
          <Route path="/app/colonias/nova" element={<FormColonia />} />
          <Route path="/app/colonias/:id/editar" element={<FormColonia />} />
          <Route path="/app/colonias/:id" element={<p>detalhe</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const status = () => screen.getByLabelText("Status");

beforeEach(() => {
  vi.mocked(useColonia).mockReturnValue({ data: COLONIA, isLoading: false, error: null } as unknown as ReturnType<typeof useColonia>);
  criar.mockResolvedValue({ id: "nova" } as ColoniaDetalhada);
  atualizar.mockResolvedValue({ id: "c1" } as ColoniaDetalhada);
  vi.mocked(pendenciaDoRegistro).mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FormColonia: editar manualmente uma pendência", () => {
  it("com ?pendencia=: avisa e salva substituindo a pendência, sem a escrita normal", async () => {
    const { substituirPendencia } = await import("../../services/offline/decisoes");
    renderizar("/app/colonias/c1/editar?pendencia=op9");
    expect(await screen.findByText(/Você está resolvendo uma pendência/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(substituirPendencia).toHaveBeenCalledWith("op9", expect.objectContaining({ origem: expect.any(String) })));
    expect(atualizar).not.toHaveBeenCalled();
  });

  it("conflito: acima do formulário, o campo em conflito com o valor do aparelho e o do servidor", async () => {
    const op = {
      id: "op9",
      operacao: "update",
      estado: "conflito",
      conflitos: [{ campo: "observacoes", local: "Caixa trocada", servidor: "Enxame fraco" }],
    } as never;
    vi.mocked(pendenciaDoRegistro).mockImplementation(async (id) => (id === "c1" ? op : null));
    renderizar("/app/colonias/c1/editar?pendencia=op9");

    const linha = (await screen.findByRole("rowheader", { name: "Observações" })).closest("tr")!;
    expect(within(linha).getByText("Caixa trocada")).toBeInTheDocument();
    expect(within(linha).getByText("Enxame fraco")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Neste aparelho" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "No servidor" })).toBeInTheDocument();
    // A tabela vem antes do formulário.
    expect(linha.compareDocumentPosition(document.querySelector("form")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("create recusado: regras da criação, com a data e o motivo da operação; trocar morta → inativa mantém a data e tira o motivo", async () => {
    const statusDesde = new Date("2026-10-05T12:00:00").toISOString();
    vi.mocked(useColonia).mockReturnValue({
      data: { ...COLONIA, status: "morta", statusDesde, motivoStatus: "frio" },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useColonia>);
    vi.mocked(pendenciaDoRegistro).mockResolvedValue({
      id: "op9",
      operacao: "create",
      dados: { status: "morta", statusDesde, motivoStatus: "frio" },
    } as never);
    renderizar("/app/colonias/c1/editar?pendencia=op9");

    expect(await screen.findByLabelText("Data em que percebi")).toHaveValue("2026-10-05");
    expect(screen.queryByText("Corrigir data ou motivo")).not.toBeInTheDocument();
    fireEvent.change(status(), { target: { value: "inativa" } });
    expect(screen.getByLabelText("Data em que percebi")).toHaveValue("2026-10-05");
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));

    await waitFor(() => expect(substituirPendencia).toHaveBeenCalledTimes(1));
    const [opId, dados] = vi.mocked(substituirPendencia).mock.calls[0]!;
    expect(opId).toBe("op9");
    expect(dados).toMatchObject({ status: "inativa", statusDesde });
    expect(dados).not.toHaveProperty("motivoStatus");
    expect(dados).not.toHaveProperty("motivoStatusDetalhe");
  });

  it("?pendencia= na criação é ignorado", async () => {
    renderizar("/app/colonias/nova?pendencia=op9");
    expect(screen.queryByText(/Você está resolvendo uma pendência/)).not.toBeInTheDocument();
  });
});

describe("FormColonia: status, data e motivo", () => {
  it("criação com 'Morta' sem preencher: campos vazios aparecem e vai só o status", async () => {
    renderizar("/app/colonias/nova");
    fireEvent.change(status(), { target: { value: "morta" } });
    // A data começa vazia (nunca hoje).
    expect(screen.getByLabelText("Data em que percebi")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar colônia" }));

    await waitFor(() => expect(criar).toHaveBeenCalledTimes(1));
    const dados = criar.mock.calls[0]![0];
    expect(dados.status).toBe("morta");
    expect(dados).not.toHaveProperty("statusDesde");
    expect(dados).not.toHaveProperty("motivoStatus");
    expect(dados).not.toHaveProperty("motivoStatusDetalhe");
  });

  it("criação com 'Morta' preenchendo data e motivo: envia os dois (texto só com 'outro')", async () => {
    renderizar("/app/colonias/nova");
    fireEvent.change(screen.getByLabelText(/^Data de entrada/), { target: { value: "2026-10-01" } });
    fireEvent.change(status(), { target: { value: "morta" } });
    // Só os motivos de "morta" (e outro).
    expect(screen.queryByRole("button", { name: "Voltou a ser ativa" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Venda ou doação" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Frio" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Data em que percebi"), { target: { value: "2026-10-05" } });
    fireEvent.click(screen.getByRole("button", { name: "Outro (texto)" }));
    fireEvent.change(screen.getByLabelText("Descreva o motivo"), { target: { value: "formigas" } });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar colônia" }));

    await waitFor(() => expect(criar).toHaveBeenCalledTimes(1));
    const dados = criar.mock.calls[0]![0];
    expect(dados).toMatchObject({ status: "morta", motivoStatus: "outro", motivoStatusDetalhe: "formigas" });
    expect(dados.statusDesde).toBe(new Date("2026-10-05T12:00:00").toISOString());
  });

  it("criação só com o motivo: envia o motivo sem statusDesde", async () => {
    renderizar("/app/colonias/nova");
    fireEvent.change(status(), { target: { value: "morta" } });
    fireEvent.click(screen.getByRole("button", { name: "Frio" }));
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar colônia" }));

    await waitFor(() => expect(criar).toHaveBeenCalledTimes(1));
    const dados = criar.mock.calls[0]![0];
    expect(dados).toMatchObject({ status: "morta", motivoStatus: "frio" });
    expect(dados).not.toHaveProperty("statusDesde");
  });

  it("criação: trocar entre Inativa e Morta mantém a data e tira o motivo que não serve", async () => {
    renderizar("/app/colonias/nova");
    fireEvent.change(screen.getByLabelText(/^Data de entrada/), { target: { value: "2026-10-01" } });
    fireEvent.change(status(), { target: { value: "morta" } });
    fireEvent.change(screen.getByLabelText("Data em que percebi"), { target: { value: "2026-10-05" } });
    fireEvent.click(screen.getByRole("button", { name: "Frio" }));
    fireEvent.change(status(), { target: { value: "inativa" } });
    expect(screen.getByLabelText("Data em que percebi")).toHaveValue("2026-10-05");
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar colônia" }));

    await waitFor(() => expect(criar).toHaveBeenCalledTimes(1));
    const dados = criar.mock.calls[0]![0];
    expect(dados).toMatchObject({ status: "inativa", statusDesde: new Date("2026-10-05T12:00:00").toISOString() });
    expect(dados).not.toHaveProperty("motivoStatus");
  });

  it("criação: data do status anterior à entrada não salva; campos escondidos para 'Ativa'", async () => {
    renderizar("/app/colonias/nova");
    expect(screen.queryByLabelText("Data em que percebi")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Data de entrada/), { target: { value: "2026-10-01" } });
    fireEvent.change(status(), { target: { value: "inativa" } });
    fireEvent.change(screen.getByLabelText("Data em que percebi"), { target: { value: "2026-09-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar colônia" }));
    expect(await screen.findByText("A data não pode ser anterior à entrada da colônia.")).toBeInTheDocument();
    expect(criar).not.toHaveBeenCalled();

    // De volta a Ativa: campos somem e nada de data/motivo vai.
    fireEvent.change(status(), { target: { value: "ativa" } });
    expect(screen.queryByLabelText("Data em que percebi")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar colônia" }));
    await waitFor(() => expect(criar).toHaveBeenCalledTimes(1));
    const dados = criar.mock.calls[0]![0];
    expect(dados.status).toBe("ativa");
    expect(dados).not.toHaveProperty("statusDesde");
    expect(dados).not.toHaveProperty("motivoStatus");
  });

  it("frequência de inspeção em dias: aceita um inteiro e envia o número", async () => {
    renderizar("/app/colonias/nova");
    fireEvent.change(screen.getByLabelText("Frequência de inspeção (dias)"), { target: { value: "30" } });
    expect(screen.queryByText("Use um número inteiro de dias.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar colônia" }));

    await waitFor(() => expect(criar).toHaveBeenCalledTimes(1));
    expect(criar.mock.calls[0]![0].frequenciaInspecaoDias).toBe(30);
  });

  it("edição mudando o status: status, statusDesde e motivo", async () => {
    renderizar("/app/colonias/c1/editar");
    fireEvent.change(status(), { target: { value: "morta" } });
    expect(screen.getByLabelText("Data em que percebi")).toBeInTheDocument();
    // Só os motivos de "morta" (e outro); os de ativa não aparecem.
    expect(screen.queryByRole("button", { name: "Voltou a ser ativa" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fome / falta de alimento" }));
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));

    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    const [id, dados] = atualizar.mock.calls[0]!;
    expect(id).toBe("c1");
    expect(dados).toMatchObject({ status: "morta", motivoStatus: "fome_escassez" });
    expect(typeof dados.statusDesde).toBe("string");
    expect(new Date(dados.statusDesde!).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("edição com o status igual: nenhum campo de status", async () => {
    renderizar("/app/colonias/c1/editar");
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));

    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    const dados = atualizar.mock.calls[0]![1];
    for (const campo of ["status", "statusDesde", "motivoStatus", "motivoStatusDetalhe"]) {
      expect(dados).not.toHaveProperty(campo);
    }
  });

  it("data da mudança anterior à entrada da colônia: não salva e mostra o erro", async () => {
    renderizar("/app/colonias/c1/editar");
    fireEvent.change(status(), { target: { value: "inativa" } });
    fireEvent.change(screen.getByLabelText("Data em que percebi"), { target: { value: "2026-09-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));

    expect(await screen.findByText("A data não pode ser anterior à entrada da colônia.")).toBeInTheDocument();
    expect(atualizar).not.toHaveBeenCalled();
  });
});
