import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAlertas } from "../hooks/useDados";
import { alertasApi } from "../services/api/endpoints";
import type { Alerta, RespostaAlertas } from "../types/api";
import { Alertas } from "./Alertas";

// Central de Alertas: o botão "Resolver todos" (lote) com confirmação.
const conexao = vi.hoisted(() => ({ online: true }));
vi.mock("../hooks/useOnline", () => ({ useOnline: () => conexao.online }));
vi.mock("../hooks/useDados", () => ({ useAlertas: vi.fn() }));
vi.mock("../services/api/endpoints", () => ({
  alertasApi: { resolver: vi.fn(), reabrir: vi.fn(), resolverVarios: vi.fn(async () => undefined) },
}));

const alerta = (chave: string, tipo: Alerta["tipo"], parcial: Partial<Alerta> = {}): Alerta => ({
  chave,
  tipo,
  gravidade: "alta",
  titulo: `Alerta ${chave}`,
  detalhe: "",
  desde: "2026-11-10T12:00:00.000Z",
  colonia: { id: `c-${chave}`, codigo: `TETRANGU-${chave}`, especie: null },
  avaliacao: null,
  dados: {},
  resolvido: false,
  resolvidoEm: null,
  ...parcial,
});

function resposta(alertas: Alerta[]): RespostaAlertas {
  const abertos = alertas.filter((a) => !a.resolvido);
  return {
    alertas,
    totais: { abertos: abertos.length, alta: abertos.length, media: 0, resolvidos: alertas.length - abertos.length },
    criterios: { diasSemInspecao: 30, diasSemInspecaoPadrao: 30, quedaScoreMinima: 20, descricao: "" },
  };
}

function renderizar(alertas: Alerta[], url = "/app/alertas") {
  vi.mocked(useAlertas).mockReturnValue({ data: resposta(alertas), isLoading: false, error: null, refetch: vi.fn() } as never);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <Alertas />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const confirmar = vi.fn(() => true);
beforeEach(() => {
  conexao.online = true;
  window.confirm = confirmar;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const TRES = [alerta("1", "score_baixo"), alerta("2", "sem_inspecao"), alerta("3", "sem_inspecao")];

describe("Alertas: resolver todos", () => {
  it("resolve todos os abertos numa requisição só, depois de confirmar", async () => {
    renderizar(TRES);
    fireEvent.click(screen.getByRole("button", { name: /Resolver todos \(3\)/ }));
    expect(confirmar).toHaveBeenCalledWith('Resolver os 3 alertas abertos? Cada um pode ser reaberto em "Mostrar resolvidos".');
    await waitFor(() => expect(alertasApi.resolverVarios).toHaveBeenCalledWith(["1", "2", "3"]));
  });

  it("com filtro de tipo: resolve todos os abertos e a confirmação diz quantos o filtro esconde", async () => {
    renderizar(TRES, "/app/alertas?tipo=score_baixo");
    fireEvent.click(screen.getByRole("button", { name: /Resolver todos \(3\)/ }));
    expect(confirmar).toHaveBeenCalledWith(expect.stringContaining("2 deles não aparecem com o filtro atual."));
    await waitFor(() => expect(alertasApi.resolverVarios).toHaveBeenCalledWith(["1", "2", "3"]));
  });

  it("um só alerta aberto, escondido pelo filtro: a confirmação fala dele no singular", () => {
    renderizar([alerta("1", "sem_inspecao")], "/app/alertas?tipo=score_baixo");
    confirmar.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: /Resolver todos \(1\)/ }));
    expect(confirmar).toHaveBeenCalledWith('Resolver o alerta aberto? Ele não aparece com o filtro atual. Cada um pode ser reaberto em "Mostrar resolvidos".');
  });

  it("cancelar a confirmação não resolve nada", () => {
    renderizar(TRES);
    confirmar.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: /Resolver todos/ }));
    expect(alertasApi.resolverVarios).not.toHaveBeenCalled();
  });

  it("resolvidos não entram: só os abertos", async () => {
    renderizar([alerta("1", "score_baixo"), alerta("9", "score_baixo", { resolvido: true })], "/app/alertas?resolvidos=1");
    fireEvent.click(screen.getByRole("button", { name: /Resolver todos \(1\)/ }));
    expect(confirmar).toHaveBeenCalledWith(expect.stringMatching(/^Resolver o alerta aberto\?/));
    await waitFor(() => expect(alertasApi.resolverVarios).toHaveBeenCalledWith(["1"]));
  });

  it("sem alertas abertos ou sem conexão: o botão não aparece", () => {
    renderizar([alerta("9", "score_baixo", { resolvido: true })], "/app/alertas?resolvidos=1");
    expect(screen.queryByRole("button", { name: /Resolver todos/ })).not.toBeInTheDocument();
    cleanup();

    conexao.online = false;
    renderizar(TRES);
    expect(screen.queryByRole("button", { name: /Resolver todos/ })).not.toBeInTheDocument();
  });
});
