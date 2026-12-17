import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { descartarPendencia, listarPendencias, manterAparelho, manterServidor, tentarDeNovo, tentarTodasDeNovo, type Pendencia } from "../../services/offline/decisoes";
import type { OperacaoFila } from "../../services/offline/tipos";
import { formatarValorCampo, rotuloCampo } from "../../utils/pendencias";
import { listarFila } from "../../services/offline/decisoes";
import { baixarFoto, descartarFoto, listarFotosNoAparelho, tentarFotoDeNovo, type FotoNoAparelho } from "../../services/offline/fotos";
import { sincronizar } from "../../services/offline/sincronizacao";
import { useAuth } from "../../store/auth";
import { useSincronizacao } from "../../store/sincronizacao";
import { Sincronizacao } from "./Sincronizacao";

vi.mock("../../hooks/useDados", () => ({ useEspecies: () => ({ data: [{ id: "e-jatai", nomePopular: "Jataí" }] }) }));
vi.mock("../../services/offline/decisoes", () => ({
  listarPendencias: vi.fn(),
  listarFila: vi.fn(async () => []),
  manterServidor: vi.fn(async () => undefined),
  manterAparelho: vi.fn(async () => undefined),
  descartarPendencia: vi.fn(async () => undefined),
  tentarDeNovo: vi.fn(async () => undefined),
  tentarTodasDeNovo: vi.fn(async () => 2),
}));
vi.mock("../../services/offline/banco", () => ({ indexedDbDisponivel: () => false, abrirBanco: vi.fn(), lerMeta: vi.fn() }));
vi.mock("../../services/offline/sincronizacao", () => ({ sincronizar: vi.fn(async () => ({})) }));
vi.mock("../../services/offline/fotos", () => ({
  listarFotosNoAparelho: vi.fn(async () => []),
  tentarFotoDeNovo: vi.fn(async () => undefined),
  descartarFoto: vi.fn(async () => undefined),
  baixarFoto: vi.fn(),
}));
vi.mock("./Configuracoes", () => ({ VoltarConfiguracoes: () => null }));

const op = (parcial: Partial<OperacaoFila>): OperacaoFila => ({
  id: "op1",
  tipo: "colonia",
  operacao: "update",
  entidadeId: "c1",
  dados: {},
  criadoEm: "",
  ordem: 1,
  estado: "conflito",
  tentativas: 1,
  relacionadas: [],
  ...parcial,
});

const pendencia = (parcial: Partial<Pendencia> = {}): Pendencia => ({
  op: op({ conflitos: [{ campo: "observacoes", local: "do aparelho", servidor: "do servidor" }] }),
  rotulo: "Colônia TETRANGU-001",
  rotaEdicao: "/app/colonias/c1/editar?pendencia=op1",
  rotaDetalhe: "/app/colonias/c1",
  seguintes: 0,
  dependentes: { operacoes: 0, fotos: 0 },
  podeTentarDeNovo: false,
  ...parcial,
});

function renderizar() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Sincronizacao />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const confirmar = vi.fn(() => true);
const ESTADO_INICIAL = useSincronizacao.getState();
beforeEach(() => {
  window.confirm = confirmar;
  useSincronizacao.setState(ESTADO_INICIAL, true);
  useAuth.setState({ token: "t", usuario: { id: "u1" } as never });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Sincronização: pendências", () => {
  it("sem pendências: mensagem de tudo em ordem", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([]);
    renderizar();
    expect(await screen.findByText(/Nenhuma mudança esperando decisão/)).toBeInTheDocument();
  });

  it("conflito: mostra as duas versões e as três opções", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([pendencia({ seguintes: 2 })]);
    renderizar();
    const linha = (await screen.findByRole("rowheader", { name: "Observações" })).closest("tr")!;
    expect(within(linha).getByText("do aparelho")).toBeInTheDocument();
    expect(within(linha).getByText("do servidor")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Editar manualmente" })).toHaveAttribute("href", "/app/colonias/c1/editar?pendencia=op1");
    expect(screen.queryByRole("button", { name: "Descartar" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Manter a do servidor" }));
    expect(confirmar).toHaveBeenCalledWith(expect.stringContaining("2 outras edições"));
    await waitFor(() => expect(manterServidor).toHaveBeenCalledWith("op1"));

    fireEvent.click(screen.getByRole("button", { name: "Manter a deste aparelho" }));
    await waitFor(() => expect(manterAparelho).toHaveBeenCalledWith("op1"));
  });

  it("recusa: mensagem do servidor, editar ou descartar (com o que sai junto)", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([
      pendencia({ op: op({ estado: "erro", operacao: "create", ultimoErro: "A espécie deve ser a mesma da colônia mãe" }), dependentes: { operacoes: 1, fotos: 2 } }),
    ]);
    renderizar();
    expect(await screen.findByText("A espécie deve ser a mesma da colônia mãe")).toBeInTheDocument();
    expect(screen.getByText("Recusada pelo servidor")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Manter a do servidor" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
    expect(confirmar).toHaveBeenCalledWith(expect.stringMatching(/1 outra mudança ligada a ela e 2 fotos guardadas/));
    await waitFor(() => expect(descartarPendencia).toHaveBeenCalledWith("op1"));
  });

  it("recusa comum (mesmo com falhas anteriores do servidor): sem 'Tentar de novo'", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([
      pendencia({ op: op({ estado: "erro", operacao: "delete", falhasServidor: 3, ultimoErro: "Registro não encontrado" }), rotaEdicao: null }),
    ]);
    renderizar();
    expect(await screen.findByText("Registro não encontrado")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Descartar" })).toBeInTheDocument();
  });

  it("parada pelas falhas do servidor: tentar de novo (sem confirmação), além de editar e descartar", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([
      pendencia({
        op: op({ estado: "erro", falhasServidor: 5, ultimoErro: "O servidor falhou 5 vezes ao aplicar esta mudança (erro interno do servidor)." }),
        podeTentarDeNovo: true,
      }),
    ]);
    renderizar();
    expect(await screen.findByText("Falha do servidor")).toBeInTheDocument();
    expect(screen.getByText(/Se o servidor falhar mais 5 vezes, ela para aqui outra vez/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Editar manualmente" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Descartar" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(tentarDeNovo).toHaveBeenCalledWith("op1"));
    expect(confirmar).not.toHaveBeenCalled();
  });

  it("exclusão parada pelas falhas do servidor: tentar de novo ou descartar (antes, só descartar)", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([
      pendencia({ op: op({ operacao: "delete", estado: "erro", falhasServidor: 5, ultimoErro: "O servidor falhou 5 vezes" }), rotaEdicao: null, podeTentarDeNovo: true }),
    ]);
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(tentarDeNovo).toHaveBeenCalledWith("op1"));
    expect(screen.getByRole("button", { name: "Descartar" })).toBeInTheDocument();
  });

  it("criação de avaliação parada pelas falhas do servidor fora do prazo de edição: tentar de novo ou descartar", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([
      pendencia({
        op: op({ tipo: "avaliacao", operacao: "create", estado: "erro", falhasServidor: 5, ultimoErro: "O servidor falhou 5 vezes" }),
        rotaEdicao: null,
        podeTentarDeNovo: true,
      }),
    ]);
    renderizar();
    expect(await screen.findByText(/não pode mais ser editada \(prazo de 7 dias\); tente de novo ou descarte\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("edição de avaliação parada pelas falhas do servidor fora do prazo: o servidor recusaria, resta descartar", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([
      pendencia({ op: op({ tipo: "avaliacao", estado: "erro", falhasServidor: 5, ultimoErro: "O servidor falhou 5 vezes" }), rotaEdicao: null }),
    ]);
    renderizar();
    expect(await screen.findByText("Falha do servidor")).toBeInTheDocument();
    expect(screen.getByText(/não pode mais ser editada \(prazo de 7 dias\); resta descartá-la\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Se o problema do servidor já foi resolvido/)).not.toBeInTheDocument();
  });

  it("várias paradas pelas falhas do servidor: tentar todas de novo, sem confirmação", async () => {
    const falha = (id: string, parcial: Partial<OperacaoFila> = {}) =>
      op({ id, estado: "erro", falhasServidor: 5, ultimoErro: "O servidor falhou 5 vezes", ...parcial });
    vi.mocked(listarPendencias).mockResolvedValue([
      pendencia({ op: falha("op1"), podeTentarDeNovo: true }),
      pendencia({ op: falha("op2", { operacao: "delete" }), rotaEdicao: null, podeTentarDeNovo: true }),
      // Edição de avaliação fora do prazo e recusa comum não entram na conta.
      pendencia({ op: falha("op3", { tipo: "avaliacao" }), rotaEdicao: null }),
      pendencia({ op: op({ id: "op4", estado: "erro", falhasServidor: 3, ultimoErro: "Recusada" }) }),
    ]);
    renderizar();
    expect(await screen.findByText(/2 mudanças paradas por falhas do servidor podem ser tentadas de novo/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Tentar de novo" })).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Tentar todas de novo" }));
    // Só as que a tela mostrou e que o botão individual aceitaria.
    await waitFor(() => expect(tentarTodasDeNovo).toHaveBeenCalledWith(["op1", "op2"], expect.anything()));
    expect(confirmar).not.toHaveBeenCalled();
  });

  it("falha do 'Tentar todas de novo': o erro continua visível mesmo que a releitura deixe menos de duas", async () => {
    const falha = (id: string) => op({ id, estado: "erro", falhasServidor: 5, ultimoErro: "O servidor falhou 5 vezes" });
    vi.mocked(listarPendencias)
      .mockResolvedValueOnce([pendencia({ op: falha("op1"), podeTentarDeNovo: true }), pendencia({ op: falha("op2"), podeTentarDeNovo: true })])
      .mockResolvedValue([]);
    vi.mocked(tentarTodasDeNovo).mockRejectedValueOnce(new Error("Nenhuma mudança parada pelas falhas do servidor para tentar de novo."));
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Tentar todas de novo" }));
    // A releitura troca o cartão pelo aviso sozinho: o nó do alerta muda, o texto fica.
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Tentar todas de novo" })).not.toBeInTheDocument();
      expect(screen.getByText("Nenhuma mudança esperando decisão.")).toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Algo deu errado. Tente novamente.");
  });

  it("uma só parada pelas falhas do servidor: sem 'Tentar todas de novo'", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([
      pendencia({ op: op({ estado: "erro", falhasServidor: 5, ultimoErro: "O servidor falhou 5 vezes" }), podeTentarDeNovo: true }),
      pendencia({ op: op({ id: "op2", tipo: "avaliacao", estado: "erro", falhasServidor: 5, ultimoErro: "O servidor falhou 5 vezes" }), rotaEdicao: null }),
    ]);
    renderizar();
    expect(await screen.findByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar todas de novo" })).not.toBeInTheDocument();
  });

  it("cancelar a confirmação não decide nada", async () => {
    confirmar.mockReturnValueOnce(false);
    vi.mocked(listarPendencias).mockResolvedValue([pendencia()]);
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Manter a do servidor" }));
    expect(manterServidor).not.toHaveBeenCalled();
  });
});

describe("Sincronização: status, fila e armazenamento", () => {
  it("status com a última sincronização, progresso e o botão Sincronizar agora", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([]);
    useAuth.setState({ token: "t", usuario: { id: "u1" } as never });
    useSincronizacao.setState({ sincronizando: true, progresso: { feitas: 2, total: 5 }, ultimaSincronizacao: new Date().toISOString() });
    renderizar();
    expect(screen.getByRole("heading", { name: "Sincronizando" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Progresso da sincronização" })).toHaveAttribute("aria-valuenow", "2");
    expect(screen.getByText("2 de 5 itens enviados")).toBeInTheDocument();
    expect(screen.getByText(/Última sincronização/)).toBeInTheDocument();

    useSincronizacao.setState({ sincronizando: false, progresso: null });
    fireEvent.click(await screen.findByRole("button", { name: /Sincronizar agora/ }));
    expect(sincronizar).toHaveBeenCalledWith("u1");
  });

  it("fila: lista o que aguarda envio (as paradas ficam em Pendências)", async () => {
    vi.mocked(listarPendencias).mockResolvedValue([]);
    vi.mocked(listarFila).mockResolvedValue([
      pendencia({ op: op({ estado: "pendente", operacao: "create", criadoEm: new Date().toISOString() }) }),
      pendencia({ op: op({ id: "op2", estado: "erro" }), rotulo: "Colônia parada" }),
    ]);
    useSincronizacao.setState({ naFila: 2 });
    renderizar();
    expect(await screen.findByText("Criar")).toBeInTheDocument();
    expect(screen.queryByText("Colônia parada")).not.toBeInTheDocument();
  });
});

const fotoNoAparelho = (parcial: Partial<FotoNoAparelho> = {}): FotoNoAparelho => ({
  id: "f1",
  vinculo: { avaliacaoId: "a1" },
  entidadeId: "a1",
  bytes: new Uint8Array([1]).buffer,
  tipo: "image/jpeg",
  criadoEm: new Date().toISOString(),
  estado: "pendente",
  tentativas: 0,
  situacao: "aguardando",
  rotulo: "Avaliação de 12/11/2026 · TETRANGU-001",
  rotaDetalhe: "/app/colonias/c1/avaliacoes/a1",
  ...parcial,
});

describe("Sincronização: fotos guardadas", () => {
  beforeEach(() => {
    vi.mocked(listarPendencias).mockResolvedValue([]);
    URL.createObjectURL = vi.fn(() => "blob:foto");
    URL.revokeObjectURL = vi.fn();
  });

  const itemDa = async (texto: RegExp) => (await screen.findByText(texto)).closest("li")!;

  it("sem fotos guardadas: a seção não aparece", async () => {
    renderizar();
    await screen.findByText("Nenhuma mudança esperando decisão.");
    expect(screen.queryByText("Fotos guardadas neste aparelho")).not.toBeInTheDocument();
  });

  it("recusada: mostra o motivo; tentar de novo, baixar e descartar (com confirmação)", async () => {
    vi.mocked(listarFotosNoAparelho).mockResolvedValue([
      fotoNoAparelho({ estado: "erro", situacao: "recusada", ultimoErro: "Formato não suportado." }),
    ]);
    renderizar();
    const item = await itemDa(/Recusada pelo servidor/);
    expect(item).toHaveTextContent("Recusada pelo servidor: Formato não suportado.");
    expect(within(item).getByRole("link", { name: "Avaliação de 12/11/2026 · TETRANGU-001" })).toHaveAttribute("href", "/app/colonias/c1/avaliacoes/a1");

    fireEvent.click(within(item).getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(tentarFotoDeNovo).toHaveBeenCalledWith("f1"));

    fireEvent.click(within(item).getByRole("button", { name: "Baixar" }));
    expect(baixarFoto).toHaveBeenCalledWith(expect.objectContaining({ id: "f1" }), "Avaliação de 12/11/2026 · TETRANGU-001");

    confirmar.mockReturnValueOnce(false);
    fireEvent.click(within(item).getByRole("button", { name: "Descartar" }));
    expect(descartarFoto).not.toHaveBeenCalled();
    fireEvent.click(within(item).getByRole("button", { name: "Descartar" }));
    await waitFor(() => expect(descartarFoto).toHaveBeenCalledWith("f1"));
  });

  it("presa e aguardando: explicam a situação; sem 'Tentar de novo'", async () => {
    vi.mocked(listarFotosNoAparelho).mockResolvedValue([
      fotoNoAparelho({ id: "f2", situacao: "presa", rotulo: "Colônia COL-001", rotaDetalhe: null }),
      fotoNoAparelho({ id: "f3" }),
    ]);
    renderizar();
    const presa = await itemDa(/Esperando uma decisão/);
    expect(presa).toHaveTextContent("Colônia COL-001");
    expect(within(presa).queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
    expect(within(presa).getByRole("button", { name: "Descartar" })).toBeInTheDocument();
    const aguardando = await itemDa(/Aguardando envio: sobe/);
    expect(within(aguardando).queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
  });
});

describe("rótulos e valores dos campos", () => {
  it("campos conhecidos em pt-BR; valores legíveis", () => {
    expect(rotuloCampo("parametros")).toBe("Parâmetros avaliados");
    expect(rotuloCampo("desconhecido")).toBe("desconhecido");
    const ctx = { nomes: { p1: "Fluxo", "e-jatai": "Jataí" } };
    expect(formatarValorCampo("parametros", [{ parametroId: "p1", classificacao: "bom" }], ctx)).toBe("Fluxo: Bom");
    expect(formatarValorCampo("especieId", "e-jatai", ctx)).toBe("Jataí");
    expect(formatarValorCampo("status", "morta")).toBe("Morta");
    expect(formatarValorCampo("observacoes", null)).toBe("—");
    expect(formatarValorCampo("dimensoesCaixa", { altura: 10, largura: 20, profundidade: null })).toBe("10 × 20 × ? cm");
  });
});
