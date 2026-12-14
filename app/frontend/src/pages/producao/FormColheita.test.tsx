import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useColonias, useProducao } from "../../hooks/useDados";
import { pendenciaDoRegistro, substituirPendencia } from "../../services/offline/decisoes";
import { escritas } from "../../services/offline/escrita";
import type { Colonia, Producao } from "../../types/api";
import { FormColheita } from "./FormColheita";

// useDados carrega a store de preferências (matchMedia, ausente no jsdom).
vi.mock("../../hooks/useDados", () => ({
  chaves: { producoes: ["producoes"], colonias: ["colonias"] },
  useColonias: vi.fn(),
  useProducao: vi.fn(),
  useEspecies: () => ({ data: [] }),
}));
vi.mock("../../services/offline/escrita", () => ({ escritas: { criarProducao: vi.fn(), atualizarProducao: vi.fn() } }));
vi.mock("../../services/offline/fotos", () => ({ anexarFoto: vi.fn() }));
vi.mock("../../services/offline/decisoes", () => ({
  substituirPendencia: vi.fn(async () => ({ id: "p1" })),
  pendenciaDoRegistro: vi.fn(async () => null),
}));
vi.mock("../../components/features/GaleriaFotos", () => ({ GaleriaFotos: () => null }));

const COLONIA = { id: "c1", codigo: "TETRANGU-001", status: "ativa", especie: null } as unknown as Colonia;

const SALVA = {
  id: "p1",
  coloniaId: "c1",
  dataColheita: "2026-12-01T12:00:00.000Z",
  tipoProduto: "mel",
  quantidade: 120,
  unidade: "ml",
  caracteristicas: null,
  observacoes: "Mel claro",
  colonia: { id: "c1", codigo: "TETRANGU-001", especie: null },
  _count: { fotos: 0 },
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
} as Producao;

function renderizar(caminho: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <MemoryRouter initialEntries={[caminho]}>
        <Routes>
          <Route path="/app/producao/:id/editar" element={<FormColheita />} />
          <Route path="/app/producao" element={<p>historico</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(useColonias).mockReturnValue({ data: [COLONIA], isLoading: false } as never);
  vi.mocked(useProducao).mockReturnValue({ data: SALVA, isLoading: false, error: null } as never);
  vi.mocked(pendenciaDoRegistro).mockImplementation(async () => null);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FormColheita: editar manualmente uma pendência", () => {
  it("conflito: a nota mostra os campos em conflito e salvar substitui a pendência", async () => {
    const op = {
      id: "op9",
      operacao: "update",
      estado: "conflito",
      conflitos: [{ campo: "quantidade", local: 120, servidor: 150 }],
    } as never;
    vi.mocked(pendenciaDoRegistro).mockImplementation(async (id) => (id === "p1" ? op : null));
    renderizar("/app/producao/p1/editar?pendencia=op9");

    expect(screen.getByText(/Você está resolvendo uma pendência/)).toBeInTheDocument();
    const linha = (await screen.findByRole("rowheader", { name: "Quantidade" })).closest("tr")!;
    expect(within(linha).getByText("120")).toBeInTheDocument();
    expect(within(linha).getByText("150")).toBeInTheDocument();

    fireEvent.submit(document.querySelector("form")!);
    await waitFor(() => expect(substituirPendencia).toHaveBeenCalledWith("op9", expect.any(Object)));
    expect(escritas.atualizarProducao).not.toHaveBeenCalled();
  });
});
