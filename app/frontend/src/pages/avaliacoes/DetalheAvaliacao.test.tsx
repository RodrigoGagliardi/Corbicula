import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAvaliacao, useAvaliacoes, useColonia } from "../../hooks/useDados";
import type { AvaliacaoDetalhada } from "../../types/api";
import { DetalheAvaliacao } from "./DetalheAvaliacao";

// useDados carrega a store de preferências (matchMedia, ausente no jsdom); a tela só usa os hooks abaixo.
vi.mock("../../hooks/useDados", () => ({
  chaves: { colonias: ["colonias"] },
  useAvaliacao: vi.fn(),
  useAvaliacoes: vi.fn(),
  useColonia: vi.fn(),
}));
vi.mock("../../services/offline/escrita", () => ({ escritas: { excluirAvaliacao: vi.fn() } }));
vi.mock("../../components/features/AvisoPendencia", () => ({ AvisoPendencia: () => null }));
vi.mock("../../components/features/GaleriaFotos", () => ({ GaleriaFotos: () => null }));
vi.mock("../../components/features/SeloEnvio", () => ({ SeloEnvio: () => null }));

const SEM_CLIMA = {
  id: "a1",
  coloniaId: "c1",
  dataAvaliacao: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  duracaoMinutos: null,
  temperatura: null,
  umidade: null,
  condicaoClimatica: null,
  observacoesGerais: null,
  acoesTomadas: [],
  motivoInspecao: null,
  motivoInspecaoDetalhe: null,
  motivosAcoes: null,
  climaFonte: null,
  protocoloId: null,
  scoreGeral: 100,
  statusGeral: "excelente",
  parametros: [],
} as unknown as AvaliacaoDetalhada;

const refetch = vi.fn();

function renderizar(estado: Record<string, unknown> | null) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[{ pathname: "/app/colonias/c1/avaliacoes/a1", state: estado }]}>
        <Routes>
          <Route path="/app/colonias/:coloniaId/avaliacoes/:id" element={<DetalheAvaliacao />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  refetch.mockResolvedValue(undefined);
  vi.mocked(useAvaliacao).mockReturnValue({ data: SEM_CLIMA, isLoading: false, error: null, refetch } as never);
  vi.mocked(useAvaliacoes).mockReturnValue({ data: [] } as never);
  vi.mocked(useColonia).mockReturnValue({ data: { codigo: "TETRANGU-001" } } as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const passar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe("DetalheAvaliacao: espera pelo clima buscado em segundo plano", () => {
  it("depois de editar, sem clima, lê a avaliação de novo (até 3 vezes)", async () => {
    renderizar({ editada: true });
    expect(screen.getByText(/Alterações salvas/)).toBeInTheDocument();
    for (let i = 1; i <= 4; i++) {
      await passar(3000);
      expect(refetch).toHaveBeenCalledTimes(Math.min(i, 3));
    }
  });

  it("depois de criar, também", async () => {
    renderizar({ nova: true });
    await passar(3000);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("aberta pela navegação comum, não lê de novo", async () => {
    renderizar(null);
    await passar(10_000);
    expect(refetch).not.toHaveBeenCalled();
  });

  it("editada mas já com clima, não lê de novo", async () => {
    vi.mocked(useAvaliacao).mockReturnValue({
      data: { ...SEM_CLIMA, temperatura: 21, climaFonte: "api_previsao" },
      isLoading: false,
      error: null,
      refetch,
    } as never);
    renderizar({ editada: true });
    await passar(10_000);
    expect(refetch).not.toHaveBeenCalled();
  });
});
