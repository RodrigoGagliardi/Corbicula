import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, CloudSun, Minus, Pencil, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { AvisoPendencia } from "../../components/features/AvisoPendencia";
import { GaleriaFotos } from "../../components/features/GaleriaFotos";
import { SeloEnvio } from "../../components/features/SeloEnvio";
import { BarraScore } from "../../components/features/SeloScore";
import { Botao, LinkBotao } from "../../components/ui/Botao";
import { CabecalhoPagina, Cartao, Selo } from "../../components/ui/Cartao";
import { Carregando, ErroCarregamento, MensagemErro } from "../../components/ui/Estados";
import { chaves, useAvaliacao, useAvaliacoes, useColonia } from "../../hooks/useDados";
import { escritas } from "../../services/offline/escrita";
import type { Classificacao } from "../../types/api";
import { formatarData, formatarDataHora, ROTULO_CLIMA } from "../../utils/format";
import { COR_STATUS, fimDaEdicao, podeEditar, ROTULO_CLASSIFICACAO, ROTULO_STATUS } from "../../utils/score";
import { rotuloFonteClima, rotuloMotivoAcao, rotuloMotivoInspecao, temClima } from "../../utils/vocabularios";

const COR_CLASSIFICACAO: Record<Classificacao, string> = {
  bom: "bg-green-100 text-green-800 dark:bg-green-950/60 dark:text-green-300",
  medio: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  ruim: "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300",
};

export function DetalheAvaliacao() {
  const { coloniaId = "", id = "" } = useParams();
  const navegar = useNavigate();
  const queryClient = useQueryClient();
  const estado = useLocation().state as { nova?: boolean; editada?: boolean; fotoFalhou?: boolean; fotoPendente?: boolean } | null;
  const { data: avaliacao, isLoading, error, refetch } = useAvaliacao(coloniaId, id);
  const { data: colonia } = useColonia(coloniaId);
  const { data: historico } = useAvaliacoes(coloniaId);

  // O clima chega segundos depois de salvar (enriquecimento assíncrono no
  // backend). Numa avaliação recém-criada ou editada (mudar a hora da inspeção
  // apaga o clima da API e o busca de novo), lê de novo algumas vezes.
  const aguardaClima = Boolean(estado?.nova || estado?.editada);
  const semClima = avaliacao && !temClima(avaliacao);
  const [tentativasClima, setTentativasClima] = useState(0);
  useEffect(() => {
    if (!aguardaClima || !semClima || tentativasClima >= 3) return;
    const t = setTimeout(() => {
      setTentativasClima((n) => n + 1);
      void refetch();
    }, 3000);
    return () => clearTimeout(t);
  }, [aguardaClima, semClima, tentativasClima, refetch]);

  const excluir = useMutation({
    mutationFn: () => escritas.excluirAvaliacao(coloniaId, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chaves.colonias });
      navegar(`/app/colonias/${coloniaId}`, { replace: true });
    },
  });

  if (isLoading) return <Carregando />;
  if (error || !avaliacao) return <ErroCarregamento erro={error} tentarDeNovo={() => refetch()} />;

  // Avaliação imediatamente anterior (por data da inspeção) para comparação.
  const anterior = historico
    ?.filter((a) => a.dataAvaliacao < avaliacao.dataAvaliacao)
    .sort((a, b) => b.dataAvaliacao.localeCompare(a.dataAvaliacao))[0];
  const diferenca = anterior ? avaliacao.scoreGeral - anterior.scoreGeral : null;
  const cor = COR_STATUS[avaliacao.statusGeral];
  const comClima = temClima(avaliacao);
  const motivoInspecao = rotuloMotivoInspecao(avaliacao.motivoInspecao, avaliacao.motivoInspecaoDetalhe);

  return (
    <>
      <CabecalhoPagina
        voltar={
          <Link to={`/app/colonias/${coloniaId}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-4" aria-hidden /> {colonia?.codigo ?? "Colônia"}
          </Link>
        }
        titulo={
          <span className="inline-flex flex-wrap items-center gap-2">
            Avaliação <SeloEnvio id={avaliacao.id} />
          </span>
        }
        subtitulo={formatarDataHora(avaliacao.dataAvaliacao)}
        acoes={
          podeEditar(avaliacao.createdAt) && (
            <LinkBotao
              to={`/app/colonias/${coloniaId}/avaliacoes/${id}/editar`}
              variante="secundario"
              title={`Editável até ${formatarData(fimDaEdicao(avaliacao.createdAt).toISOString())}`}
            >
              <Pencil className="size-4" aria-hidden /> Editar
            </LinkBotao>
          )
        }
      />
      <AvisoPendencia entidadeId={avaliacao.id} />

      {estado?.editada && (
        <p className="mb-4 flex items-center gap-2 rounded-xl bg-green-50 px-4 py-3 text-sm text-green-800 dark:bg-green-950/50 dark:text-green-300" role="status">
          <CheckCircle2 className="size-4" aria-hidden /> Alterações salvas. O score foi recalculado.
        </p>
      )}

      {estado?.nova && (
        <p className="mb-4 flex items-center gap-2 rounded-xl bg-green-50 px-4 py-3 text-sm text-green-800 dark:bg-green-950/50 dark:text-green-300" role="status">
          <CheckCircle2 className="size-4" aria-hidden /> Avaliação salva.
          {estado.fotoFalhou && " A foto não pôde ser enviada — tente adicioná-la abaixo."}
          {estado.fotoPendente && " A foto ficou guardada no aparelho e será enviada quando a conexão voltar."}
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <Cartao className={`${cor.fundo} border-transparent`}>
          <p className="text-sm text-muted-foreground">Score</p>
          <p className={`text-5xl font-bold ${cor.texto}`}>{avaliacao.scoreGeral}</p>
          <p className={`font-semibold ${cor.texto}`}>{ROTULO_STATUS[avaliacao.statusGeral]}</p>
          <div className="mt-3">
            <BarraScore score={avaliacao.scoreGeral} status={avaliacao.statusGeral} />
          </div>
          {diferenca !== null && (
            <p className="mt-3 flex items-center gap-1 text-sm text-muted-foreground">
              {diferenca > 0 ? (
                <ArrowUp className="size-4 text-excelente" aria-hidden />
              ) : diferenca < 0 ? (
                <ArrowDown className="size-4 text-critica" aria-hidden />
              ) : (
                <Minus className="size-4" aria-hidden />
              )}
              {diferenca === 0 ? "Igual à" : `${diferenca > 0 ? "+" : ""}${diferenca} em relação à`} avaliação anterior
            </p>
          )}
        </Cartao>

        <Cartao className="md:col-span-2">
          <h2 className="mb-3 flex items-center gap-2 font-semibold text-foreground">
            <CloudSun className="size-4" aria-hidden /> Clima no momento da inspeção
          </h2>
          {comClima ? (
            <dl className="grid grid-cols-3 gap-3 text-center">
              <Dado rotulo="Temperatura" valor={avaliacao.temperatura !== null ? `${avaliacao.temperatura} °C` : "—"} />
              <Dado rotulo="Umidade" valor={avaliacao.umidade !== null ? `${avaliacao.umidade}%` : "—"} />
              <Dado rotulo="Condição" valor={avaliacao.condicaoClimatica ? ROTULO_CLIMA[avaliacao.condicaoClimatica] : "—"} />
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">
              Ainda não disponível. O clima é buscado automaticamente em segundo plano; se a colônia e o meliponário não
              tiverem coordenadas, ele não pode ser obtido.
            </p>
          )}
          {comClima && avaliacao.climaFonte && (
            <p className="mt-3 text-sm text-muted-foreground">
              Procedência: <span className="font-medium text-foreground">{rotuloFonteClima(avaliacao.climaFonte)}</span>
            </p>
          )}
          {/* Atribuição obrigatória (CC BY 4.0) sempre que houver clima: "digitado" só diz que algum campo foi editado. */}
          {comClima && <p className="mt-3 text-xs text-muted-foreground">Dados: Open-Meteo.com (CC BY 4.0)</p>}
        </Cartao>

        <Cartao className="md:col-span-3">
          <h2 className="mb-3 font-semibold text-foreground">Parâmetros avaliados</h2>
          <ul className="divide-y divide-border">
            {avaliacao.parametros.map((p) => (
              <li key={p.id} className="py-2.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-foreground">{p.parametro.nome}</span>
                  <Selo className={COR_CLASSIFICACAO[p.classificacao]}>{ROTULO_CLASSIFICACAO[p.classificacao]}</Selo>
                </div>
                {p.observacoes && <p className="mt-1 text-sm text-muted-foreground">{p.observacoes}</p>}
              </li>
            ))}
          </ul>
        </Cartao>

        {(motivoInspecao || avaliacao.observacoesGerais || avaliacao.acoesTomadas.length > 0) && (
          <Cartao className="md:col-span-3 space-y-3">
            {motivoInspecao && (
              <div>
                <h2 className="mb-1 font-semibold text-foreground">Motivo da inspeção</h2>
                <p className="text-sm text-foreground">{motivoInspecao}</p>
              </div>
            )}
            {avaliacao.observacoesGerais && (
              <div>
                <h2 className="mb-1 font-semibold text-foreground">Observações</h2>
                <p className="text-sm whitespace-pre-line text-foreground">{avaliacao.observacoesGerais}</p>
              </div>
            )}
            {avaliacao.acoesTomadas.length > 0 && (
              <div>
                <h2 className="mb-1 font-semibold text-foreground">Ações tomadas</h2>
                <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
                  {avaliacao.acoesTomadas.map((a) => {
                    // Motivo da ação, quando registrado (ausente em avaliações antigas).
                    const motivo = avaliacao.motivosAcoes?.[a];
                    return (
                      <li key={a} className="flex flex-wrap items-center gap-x-1.5">
                        <Selo className="bg-muted text-foreground">{a}</Selo>
                        {motivo && <span className="text-xs text-muted-foreground">{rotuloMotivoAcao(motivo)}</span>}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </Cartao>
        )}

        <Cartao className="md:col-span-3">
          <h2 className="mb-3 font-semibold text-foreground">Fotos</h2>
          <GaleriaFotos vinculo={{ avaliacaoId: avaliacao.id }} />
        </Cartao>
      </div>

      <div className="mt-8 border-t border-border pt-6">
        <Botao
          variante="fantasma"
          tamanho="sm"
          className="text-destructive hover:bg-destructive/10"
          carregando={excluir.isPending}
          onClick={() => {
            if (confirm("Excluir esta avaliação e suas fotos? Esta ação não pode ser desfeita.")) excluir.mutate();
          }}
        >
          <Trash2 className="size-4" aria-hidden /> Excluir avaliação
        </Botao>
        <div className="mt-2">
          <MensagemErro erro={excluir.error} />
        </div>
      </div>
    </>
  );
}

function Dado({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div className="rounded-xl bg-background px-2 py-3">
      <dt className="text-xs text-muted-foreground">{rotulo}</dt>
      <dd className="mt-0.5 font-semibold text-foreground">{valor}</dd>
    </div>
  );
}
