import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { abrirBanco } from "../../services/offline/banco";
import { pendenciaDoRegistro } from "../../services/offline/decisoes";
import type { OperacaoFila } from "../../services/offline/tipos";
import { useAuth } from "../../store/auth";
import { AvisoPendencia, NotaResolvendoPendencia } from "./AvisoPendencia";

vi.mock("../../services/offline/decisoes", () => ({ pendenciaDoRegistro: vi.fn() }));
// useDados carrega a store de preferências (matchMedia, ausente no jsdom).
vi.mock("../../hooks/useDados", () => ({ useEspecies: () => ({ data: [{ id: "e-jatai", nomePopular: "Jataí" }] }) }));
// Cópia local com os nomes de parâmetros e colônias.
vi.mock("../../services/offline/banco", () => ({ indexedDbDisponivel: () => true, abrirBanco: vi.fn() }));

let cliente: QueryClient;
function renderizar(elemento: ReactNode) {
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter>{elemento}</MemoryRouter>
    </QueryClientProvider>
  );
  return container;
}

beforeEach(() => {
  useAuth.setState({ token: "t", usuario: { id: "u1" } as never });
  vi.mocked(abrirBanco).mockResolvedValue({
    getAll: async (loja: string) =>
      loja === "parametros" ? [{ id: "p1", nome: "Fluxo de entrada" }] : [{ id: "c-mae", codigo: "TETRANGU-007" }],
  } as never);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AvisoPendencia", () => {
  it("sem pendência: nada", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue(null);
    const container = renderizar(<AvisoPendencia entidadeId="c1" />);
    await vi.waitFor(() => expect(pendenciaDoRegistro).toHaveBeenCalledWith("c1"));
    expect(container).toBeEmptyDOMElement();
  });

  it("conflito: texto do conflito e link para resolver", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue({ estado: "conflito" } as OperacaoFila);
    renderizar(<AvisoPendencia entidadeId="c1" />);
    expect(await screen.findByText(/alterado aqui e em outro lugar/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Resolver pendência" })).toHaveAttribute("href", "/app/configuracoes/sync");
  });

  it("recusa: mostra a mensagem do servidor", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue({ estado: "erro", ultimoErro: "A espécie deve ser a mesma" } as OperacaoFila);
    renderizar(<AvisoPendencia entidadeId="c1" />);
    expect(await screen.findByText(/O servidor recusou .* A espécie deve ser a mesma/)).toBeInTheDocument();
  });
});

describe("NotaResolvendoPendencia", () => {
  const nota = () => renderizar(<NotaResolvendoPendencia entidadeId="c1" pendencia="op9" />);
  const NOTA = /Você está resolvendo uma pendência/;

  // Espera a operação ser lida antes de afirmar que algo não aparece.
  async function lida() {
    await vi.waitFor(() => expect(cliente.getQueryState(["sincronizacao", "pendencia", "c1"])?.status).toBe("success"));
    expect(pendenciaDoRegistro).toHaveBeenCalledWith("c1");
    expect(screen.getByText(NOTA)).toBeInTheDocument();
  }

  it("conflito: nota e tabela só com os campos em conflito, valores legíveis", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue({
      id: "op9",
      estado: "conflito",
      conflitos: [
        { campo: "observacoes", local: "do aparelho", servidor: "do servidor" },
        { campo: "especieId", local: "e-jatai", servidor: null },
        { campo: "coloniaMaeId", local: null, servidor: "c-mae" },
        { campo: "parametros", local: [{ parametroId: "p1", classificacao: "bom" }], servidor: [{ parametroId: "p1", classificacao: "ruim" }] },
      ],
    } as unknown as OperacaoFila);
    nota();
    expect(screen.getByText(NOTA)).toBeInTheDocument();

    const linha = (nome: string) => screen.getByRole("rowheader", { name: nome }).closest("tr")!;
    const obs = (await screen.findByRole("rowheader", { name: "Observações" })).closest("tr")!;
    expect(within(obs).getByText("do aparelho")).toBeInTheDocument();
    expect(within(obs).getByText("do servidor")).toBeInTheDocument();
    expect(within(linha("Espécie")).getByText("Jataí")).toBeInTheDocument();
    expect(await within(linha("Colônia mãe")).findByText("TETRANGU-007")).toBeInTheDocument();
    expect(within(linha("Parâmetros avaliados")).getByText("Fluxo de entrada: Bom")).toBeInTheDocument();
    expect(within(linha("Parâmetros avaliados")).getByText("Fluxo de entrada: Ruim")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Neste aparelho" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "No servidor" })).toBeInTheDocument();
    expect(screen.getByText(/O formulário abaixo começa com a versão deste aparelho/)).toBeInTheDocument();
    // A tabela fica fora da região viva: só os textos são anunciados.
    expect(screen.getByRole("table").closest("[role=status]")).toBeNull();
    // Só os campos em conflito (mais a linha do cabeçalho).
    expect(screen.getAllByRole("row")).toHaveLength(5);
    expect(screen.queryByText(/O servidor recusou/)).not.toBeInTheDocument();
  });

  it("recusa: nota e a mensagem do servidor, sem tabela", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue({ id: "op9", estado: "erro", ultimoErro: "A espécie deve ser a mesma" } as OperacaoFila);
    nota();
    expect(await screen.findByText("O servidor recusou esta mudança: A espécie deve ser a mesma")).toBeInTheDocument();
    expect(screen.getByText(NOTA)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("recusa sem motivo: 'motivo não informado'", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue({ id: "op9", estado: "erro" } as OperacaoFila);
    nota();
    expect(await screen.findByText("O servidor recusou esta mudança: motivo não informado")).toBeInTheDocument();
  });

  it("conflito sem campos: só a nota", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue({ id: "op9", estado: "conflito", conflitos: [] } as unknown as OperacaoFila);
    nota();
    await lida();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText(/O formulário abaixo começa/)).not.toBeInTheDocument();
    expect(screen.queryByText(/O servidor recusou/)).not.toBeInTheDocument();
  });

  it("operação já resolvida: só a nota", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue(null);
    nota();
    await lida();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText(/O servidor recusou/)).not.toBeInTheDocument();
  });

  it("outra operação parada do registro: só a nota, sem os dados dela", async () => {
    vi.mocked(pendenciaDoRegistro).mockResolvedValue({
      id: "op1",
      estado: "conflito",
      conflitos: [{ campo: "observacoes", local: "do aparelho", servidor: "do servidor" }],
    } as unknown as OperacaoFila);
    nota();
    await lida();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText("do servidor")).not.toBeInTheDocument();

    vi.mocked(pendenciaDoRegistro).mockResolvedValue({ id: "op1", estado: "erro", ultimoErro: "Outra recusa" } as OperacaoFila);
    cleanup();
    nota();
    await lida();
    expect(screen.queryByText(/Outra recusa/)).not.toBeInTheDocument();
  });
});
