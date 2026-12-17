import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CloudUpload, Download, HardDrive, Image as ImagemIcone, RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { TabelaConflitos, useNomesPendencia } from "../../components/features/ConflitosPendencia";
import { Botao, LinkBotao } from "../../components/ui/Botao";
import { CabecalhoPagina, Cartao, Selo } from "../../components/ui/Cartao";
import { Carregando, MensagemErro } from "../../components/ui/Estados";
import { useOnline } from "../../hooks/useOnline";
import {
  descartarPendencia,
  listarFila,
  listarPendencias,
  manterAparelho,
  manterServidor,
  tentarDeNovo,
  tentarTodasDeNovo,
  type Pendencia,
} from "../../services/offline/decisoes";
import { MAX_FALHAS_SERVIDOR, paradaPorFalhaDoServidor } from "../../services/offline/fila";
import { baixarFoto, descartarFoto, listarFotosNoAparelho, tentarFotoDeNovo, type FotoNoAparelho } from "../../services/offline/fotos";
import { sincronizar } from "../../services/offline/sincronizacao";
import { useAuth } from "../../store/auth";
import { useSincronizacao } from "../../store/sincronizacao";
import { formatarDataHora, tempoRelativo } from "../../utils/format";
import type { ContextoValores } from "../../utils/pendencias";
import { VoltarConfiguracoes } from "./Configuracoes";
import { abrirBanco, indexedDbDisponivel, lerMeta } from "../../services/offline/banco";

// Tela 35 — Sincronização (CAP-6, CAP-7, CAP-8): status e progresso, botão
// "Sincronizar agora", última sincronização, fila de envio, fotos aguardando,
// armazenamento do aparelho e as pendências que esperam decisão do usuário.

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

// Decisões sobre pendências (de um cartão ou "Tentar todas de novo"): uma por vez,
// para uma não gravar por cima da outra.
const CHAVE_DECISAO = ["sincronizacao", "decisao"] as const;
const useDecidindo = () => useIsMutating({ mutationKey: CHAVE_DECISAO }) > 0;

function CartaoPendencia({ pendencia, ctx }: { pendencia: Pendencia; ctx: ContextoValores }) {
  const queryClient = useQueryClient();
  const { op, rotulo, rotaEdicao, rotaDetalhe, seguintes, dependentes, podeTentarDeNovo } = pendencia;
  // Relê tudo também numa falha (ex.: pendência já resolvida em outra aba).
  const decidindo = useDecidindo();
  const decidir = useMutation({
    mutationKey: CHAVE_DECISAO,
    mutationFn: ({ acao }: { nome: string; acao: () => Promise<void> }) => acao(),
    onSettled: () => queryClient.invalidateQueries(),
  });
  const girando = (nome: string) => decidir.isPending && decidir.variables?.nome === nome;
  const conflito = op.estado === "conflito";
  const falhaDoServidor = paradaPorFalhaDoServidor(op);
  const retentavel = falhaDoServidor && podeTentarDeNovo;

  const confirmarServidor = () => {
    const extra = seguintes > 0 ? `\n\n${plural(seguintes, "outra edição", "outras edições")} deste registro feitas no aparelho também serão descartadas.` : "";
    if (window.confirm(`Manter a versão do servidor e descartar a do aparelho?${extra}`)) {
      decidir.mutate({ nome: "servidor", acao: () => manterServidor(op.id) });
    }
  };
  const confirmarDescarte = () => {
    // `dependentes.operacoes` já inclui as edições seguintes do mesmo registro.
    const partes = [
      dependentes.operacoes > 0 && plural(dependentes.operacoes, "outra mudança ligada a ela", "outras mudanças ligadas a ela"),
      dependentes.fotos > 0 && plural(dependentes.fotos, "foto guardada", "fotos guardadas"),
    ].filter(Boolean);
    const extra = partes.length ? `\n\nTambém serão descartadas: ${partes.join(" e ")}.` : "";
    if (window.confirm(`Descartar esta mudança? Ela não será enviada ao servidor.${extra}`)) {
      decidir.mutate({ nome: "descartar", acao: () => descartarPendencia(op.id) });
    }
  };

  return (
    <Cartao className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-foreground">
          {rotaDetalhe ? (
            <Link to={rotaDetalhe} className="hover:underline">
              {rotulo}
            </Link>
          ) : (
            rotulo
          )}
        </h3>
        <Selo className={conflito ? "bg-muted text-foreground" : "bg-destructive/10 text-destructive"}>
          {conflito ? "Conflito" : falhaDoServidor ? "Falha do servidor" : "Recusada pelo servidor"}
        </Selo>
      </div>

      {conflito && op.conflitos?.length ? (
        <TabelaConflitos conflitos={op.conflitos} ctx={ctx} />
      ) : (
        <p className="text-sm text-foreground">{op.ultimoErro ?? "O servidor não aceitou esta mudança."}</p>
      )}
      {retentavel && (
        <p className="text-sm text-muted-foreground">
          Se o problema do servidor já foi resolvido, tente de novo: a mudança volta para a fila e o app continua tentando
          sozinho. Se o servidor falhar mais {MAX_FALHAS_SERVIDOR} vezes, ela para aqui outra vez.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {conflito && (
          <>
            <Botao tamanho="sm" variante="secundario" carregando={girando("servidor")} disabled={decidindo} onClick={confirmarServidor}>
              Manter a do servidor
            </Botao>
            <Botao
              tamanho="sm"
              variante="secundario"
              carregando={girando("aparelho")}
              disabled={decidindo}
              onClick={() => decidir.mutate({ nome: "aparelho", acao: () => manterAparelho(op.id) })}
            >
              Manter a deste aparelho
            </Botao>
          </>
        )}
        {!rotaEdicao && !conflito && op.operacao !== "delete" && (
          <p className="w-full text-xs text-muted-foreground">
            Esta mudança não pode mais ser editada (prazo de 7 dias); {retentavel ? "tente de novo ou descarte." : "resta descartá-la."}
          </p>
        )}
        {retentavel && (
          <Botao
            tamanho="sm"
            variante="secundario"
            carregando={girando("tentar")}
            disabled={decidindo}
            onClick={() => decidir.mutate({ nome: "tentar", acao: () => tentarDeNovo(op.id) })}
          >
            <RefreshCw className="size-4" aria-hidden /> Tentar de novo
          </Botao>
        )}
        {rotaEdicao && (
          <LinkBotao to={rotaEdicao} tamanho="sm" variante="primario">
            Editar manualmente
          </LinkBotao>
        )}
        {!conflito && (
          <Botao tamanho="sm" variante="perigo" carregando={girando("descartar")} disabled={decidindo} onClick={confirmarDescarte}>
            Descartar
          </Botao>
        )}
      </div>
      <MensagemErro erro={decidir.error} />
    </Cartao>
  );
}

// Com mais de uma parada pelas falhas do servidor que ainda pode ser reenviada,
// um clique devolve todas à fila (um bug de alguns minutos no servidor para várias).
// Só as que a tela mostrou (`opIds`) são reenviadas.
function TentarTodasDeNovo({ opIds }: { opIds: string[] }) {
  const queryClient = useQueryClient();
  const decidindo = useDecidindo();
  const tentar = useMutation({
    mutationKey: CHAVE_DECISAO,
    mutationFn: tentarTodasDeNovo,
    onSettled: () => queryClient.invalidateQueries(),
  });
  // O erro continua visível mesmo que a releitura deixe menos de duas.
  if (opIds.length < 2) return tentar.error ? <MensagemErro erro={tentar.error} /> : null;
  return (
    <Cartao className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-foreground">
          {opIds.length} mudanças paradas por falhas do servidor podem ser tentadas de novo. Se o problema já foi resolvido,
          devolva todas à fila de uma vez; a que falhar mais {MAX_FALHAS_SERVIDOR} vezes para aqui outra vez.
        </p>
        <Botao tamanho="sm" variante="secundario" carregando={tentar.isPending} disabled={decidindo} onClick={() => tentar.mutate(opIds)}>
          <RefreshCw className="size-4" aria-hidden /> Tentar todas de novo
        </Botao>
      </div>
      <MensagemErro erro={tentar.error} />
    </Cartao>
  );
}

const ROTULO_ACAO = { create: "Criar", update: "Editar", delete: "Excluir" } as const;

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;

function SecaoStatus() {
  const online = useOnline();
  const usuarioId = useAuth((s) => s.usuario?.id);
  const sincronizando = useSincronizacao((s) => s.sincronizando);
  const progresso = useSincronizacao((s) => s.progresso);
  const servidorInacessivel = useSincronizacao((s) => s.servidorInacessivel);
  const ultima = useSincronizacao((s) => s.ultimaSincronizacao);
  const estado = !online ? "Sem conexão" : sincronizando ? "Sincronizando" : servidorInacessivel ? "Servidor inacessível" : "Conectado";
  const pct = progresso && progresso.total > 0 ? Math.round((progresso.feitas / progresso.total) * 100) : null;

  return (
    <Cartao className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold text-foreground">{estado}</h2>
          <p className="text-sm text-muted-foreground">
            {ultima ? (
              <>
                Última sincronização: <time dateTime={ultima} title={formatarDataHora(ultima)}>{tempoRelativo(ultima)}</time>
              </>
            ) : (
              "Ainda não houve sincronização neste aparelho."
            )}
          </p>
        </div>
        <Botao
          tamanho="sm"
          variante="primario"
          carregando={sincronizando}
          disabled={!online || !usuarioId}
          onClick={() => usuarioId && void sincronizar(usuarioId)}
        >
          <RefreshCw className="size-4" aria-hidden /> Sincronizar agora
        </Botao>
      </div>
      {sincronizando && progresso && (
        <div>
          <div
            className="h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Progresso da sincronização"
            aria-valuemin={0}
            aria-valuemax={progresso.total}
            aria-valuenow={progresso.feitas}
          >
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct ?? 0}%` }} />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {progresso.feitas} de {progresso.total} itens enviados
          </p>
        </div>
      )}
      {!online && <p className="text-sm text-muted-foreground">O que você salvar fica neste aparelho e sobe sozinho quando a conexão voltar.</p>}
      {online && servidorInacessivel && !sincronizando && (
        <p className="text-sm text-muted-foreground">O servidor não respondeu. O app tenta de novo sozinho; os dados continuam guardados aqui.</p>
      )}
    </Cartao>
  );
}

function SecaoFila() {
  const usuarioId = useAuth((s) => s.usuario?.id);
  const naFila = useSincronizacao((s) => s.naFila);
  const concluidas = useSincronizacao((s) => s.concluidas);
  const { data: fila = [], isLoading, error } = useQuery({
    queryKey: ["sincronizacao", "fila", usuarioId, naFila, concluidas],
    queryFn: listarFila,
    enabled: Boolean(usuarioId),
  });
  const aguardando = fila.filter((p) => p.op.estado === "pendente");

  return (
    <section aria-labelledby="titulo-fila" className="space-y-3">
      <h2 id="titulo-fila" className="flex items-center gap-2 font-semibold text-foreground">
        <CloudUpload className="size-4" aria-hidden /> Aguardando envio
      </h2>
      {isLoading ? (
        <Carregando />
      ) : error ? (
        <MensagemErro erro={error} />
      ) : aguardando.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CheckCircle2 className="size-4" aria-hidden /> Nenhuma mudança aguardando envio.
        </p>
      ) : (
        <Cartao>
          <ul className="divide-y divide-border text-sm">
            {aguardando.map(({ op, rotulo, rotaDetalhe }) => (
              <li key={op.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span className="text-foreground">
                  <span className="font-medium">{ROTULO_ACAO[op.operacao]}</span> ·{" "}
                  {rotaDetalhe ? (
                    <Link to={rotaDetalhe} className="hover:underline">
                      {rotulo}
                    </Link>
                  ) : (
                    rotulo
                  )}
                </span>
                <span className="text-xs text-muted-foreground">
                  feita {tempoRelativo(op.criadoEm)}
                  {op.tentativas > 0 && ` · ${op.tentativas} tentativa${op.tentativas > 1 ? "s" : ""}`}
                </span>
              </li>
            ))}
          </ul>
        </Cartao>
      )}
    </section>
  );
}

// Miniatura de uma foto guardada, a partir dos bytes locais (fixos para um id).
function Miniatura({ foto }: { foto: FotoNoAparelho }) {
  const [url, setUrl] = useState<string>();
  const { id, bytes, tipo } = foto;
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([bytes], { type: tipo }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [id]); // bytes e tipo são fixos para um id
  return url ? (
    <img src={url} alt={`Foto de ${foto.rotulo}`} className="size-16 shrink-0 rounded-lg object-cover" />
  ) : (
    <span className="size-16 shrink-0 rounded-lg bg-muted" aria-hidden />
  );
}

const SITUACAO_FOTO: Record<FotoNoAparelho["situacao"], string> = {
  aguardando: "Aguardando envio: sobe na próxima sincronização.",
  presa: "Esperando uma decisão: o registro desta foto depende de uma mudança listada em Pendências.",
  recusada: "Recusada pelo servidor",
};

function ItemFoto({ foto }: { foto: FotoNoAparelho }) {
  const queryClient = useQueryClient();
  const acao = useMutation({
    mutationFn: ({ executar }: { nome: string; executar: () => Promise<void> }) => executar(),
    // Relê tudo também numa falha (ex.: foto já resolvida em outra aba).
    onSettled: () => queryClient.invalidateQueries(),
  });
  const girando = (nome: string) => acao.isPending && acao.variables?.nome === nome;
  const descartar = () => {
    if (window.confirm("Descartar esta foto? Ela não chegou ao servidor e será apagada deste aparelho.")) {
      acao.mutate({ nome: "descartar", executar: () => descartarFoto(foto.id) });
    }
  };

  return (
    <li className="flex gap-3 py-3">
      <Miniatura foto={foto} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="text-sm">
          <p className="font-medium text-foreground">
            {foto.rotaDetalhe ? (
              <Link to={foto.rotaDetalhe} className="hover:underline">
                {foto.rotulo}
              </Link>
            ) : (
              foto.rotulo
            )}
          </p>
          <p className={foto.situacao === "recusada" ? "text-destructive" : "text-muted-foreground"}>
            {SITUACAO_FOTO[foto.situacao]}
            {foto.situacao === "recusada" && `: ${foto.ultimoErro ?? "motivo não informado"}`}
          </p>
          <p className="text-xs text-muted-foreground">guardada {tempoRelativo(foto.criadoEm)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {foto.situacao === "recusada" && (
            <Botao
              tamanho="sm"
              variante="primario"
              carregando={girando("tentar")}
              disabled={acao.isPending}
              onClick={() => acao.mutate({ nome: "tentar", executar: () => tentarFotoDeNovo(foto.id) })}
            >
              <RefreshCw className="size-4" aria-hidden /> Tentar de novo
            </Botao>
          )}
          <Botao tamanho="sm" variante="secundario" disabled={acao.isPending} onClick={() => baixarFoto(foto, foto.rotulo)}>
            <Download className="size-4" aria-hidden /> Baixar
          </Botao>
          <Botao tamanho="sm" variante="perigo" carregando={girando("descartar")} disabled={acao.isPending} onClick={descartar}>
            <Trash2 className="size-4" aria-hidden /> Descartar
          </Botao>
        </div>
        <MensagemErro erro={acao.error} />
      </div>
    </li>
  );
}

// Fotos guardadas neste aparelho: as que esperam o usuário (recusadas ou presas
// atrás de uma decisão) primeiro. Some quando não há nenhuma.
function SecaoFotos() {
  const usuarioId = useAuth((s) => s.usuario?.id);
  const fotosPendentes = useSincronizacao((s) => s.fotosPendentes);
  const fotosParadas = useSincronizacao((s) => s.fotosParadas);
  const concluidas = useSincronizacao((s) => s.concluidas);
  const { data: fotos = [], error } = useQuery({
    queryKey: ["sincronizacao", "fotos", usuarioId, fotosPendentes, fotosParadas, concluidas],
    queryFn: listarFotosNoAparelho,
    enabled: Boolean(usuarioId),
  });
  if (!error && fotos.length === 0) return null;

  return (
    <section aria-labelledby="titulo-fotos" className="space-y-3">
      <h2 id="titulo-fotos" className="flex items-center gap-2 font-semibold text-foreground">
        <ImagemIcone className="size-4" aria-hidden /> Fotos guardadas neste aparelho
      </h2>
      {error ? (
        <MensagemErro erro={error} />
      ) : (
        <Cartao>
          <ul className="divide-y divide-border">
            {fotos.map((f) => (
              <ItemFoto key={f.id} foto={f} />
            ))}
          </ul>
        </Cartao>
      )}
    </section>
  );
}

function SecaoArmazenamento() {
  const usuarioId = useAuth((s) => s.usuario?.id);
  const { data } = useQuery({
    queryKey: ["sincronizacao", "armazenamento", usuarioId],
    enabled: Boolean(usuarioId),
    queryFn: async () => {
      const estimativa = await navigator.storage?.estimate?.().catch(() => undefined);
      // Banco bloqueado (ex.: modo privado) não esconde a estimativa de espaço.
      const persistente = indexedDbDisponivel()
        ? await abrirBanco(usuarioId!)
            .then(lerMeta)
            .then((m) => m.armazenamentoPersistente)
            .catch(() => null)
        : null;
      return { usado: estimativa?.usage ?? null, cota: estimativa?.quota ?? null, persistente };
    },
  });

  return (
    <section aria-labelledby="titulo-armazenamento" className="space-y-3">
      <h2 id="titulo-armazenamento" className="flex items-center gap-2 font-semibold text-foreground">
        <HardDrive className="size-4" aria-hidden /> Armazenamento neste aparelho
      </h2>
      <Cartao className="space-y-2 text-sm">
        <p className="text-foreground">
          {data?.usado != null
            ? `Espaço usado: ${megabytes(data.usado)}${data.cota ? ` de ${megabytes(data.cota)} disponíveis` : ""}`
            : "O navegador não informa o espaço usado."}
        </p>
        <p className="text-foreground">
          {data?.persistente === true
            ? "Armazenamento persistente: o navegador não apaga estes dados para liberar espaço."
            : data?.persistente === false
              ? "Armazenamento não persistente."
              : "Persistência do armazenamento ainda não verificada."}
        </p>
        {data?.persistente === false && (
          <p className="rounded-xl border border-border bg-muted px-3 py-2 text-foreground" role="status">
            Sem armazenamento persistente, o navegador pode apagar os dados guardados neste aparelho se faltar espaço ou
            depois de dias sem uso (no Safari/iOS). Instale o app ("Adicionar à tela inicial") para protegê-los.
          </p>
        )}
      </Cartao>
    </section>
  );
}

export function Sincronizacao() {
  const { data: pendencias, isLoading, error } = useQuery({
    queryKey: ["sincronizacao", "pendencias"],
    queryFn: listarPendencias,
  });
  const ctx = useNomesPendencia();

  return (
    <>
      <CabecalhoPagina
        voltar={<VoltarConfiguracoes />}
        titulo="Sincronização"
        subtitulo="O que foi registrado sem conexão sobe sozinho quando ela volta. Aqui você acompanha o envio e decide o que precisar."
      />
      <div className="space-y-6">
      <SecaoStatus />
      <section aria-labelledby="titulo-pendencias" className="space-y-3">
        <h2 id="titulo-pendencias" className="flex items-center gap-2 font-semibold text-foreground">
          <TriangleAlert className="size-4" aria-hidden /> Pendências
        </h2>
        {/* Fora do ramo da lista: um erro do lote continua visível se ela ficar vazia. */}
        {pendencias && <TentarTodasDeNovo opIds={pendencias.filter((p) => p.podeTentarDeNovo).map((p) => p.op.id)} />}
        {isLoading ? (
          <Carregando />
        ) : error ? (
          <MensagemErro erro={error} />
        ) : !pendencias?.length ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <CheckCircle2 className="size-4" aria-hidden /> Nenhuma mudança esperando decisão.
          </p>
        ) : (
          pendencias.map((p) => <CartaoPendencia key={p.op.id} pendencia={p} ctx={ctx} />)
        )}
      </section>
      <SecaoFila />
      <SecaoFotos />
      <SecaoArmazenamento />
      </div>
    </>
  );
}
