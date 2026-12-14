import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, LocateFixed } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Botao } from "../../components/ui/Botao";
import { AreaTexto, Campo, Entrada, Selecao } from "../../components/ui/Campo";
import { CabecalhoPagina, Cartao } from "../../components/ui/Cartao";
import { Carregando, ErroCarregamento, MensagemErro } from "../../components/ui/Estados";
import { chaves, useColonia, useColonias, useEspecies } from "../../hooks/useDados";
import { AvisoPendencia, NotaResolvendoPendencia } from "../../components/features/AvisoPendencia";
import { pendenciaDoRegistro, substituirPendencia } from "../../services/offline/decisoes";
import { escritas } from "../../services/offline/escrita";
import { usePreferencias } from "../../store/preferencias";
import { SeletorMotivo } from "../../components/features/SeletorMotivo";
import type { ColoniaDetalhada, ColoniaInput, Origem, StatusColonia, TipoCaixa } from "../../types/api";
import { formatarData, paraInputData, ROTULO_CAIXA, ROTULO_ORIGEM, ROTULO_STATUS_COLONIA } from "../../utils/format";
import {
  dataMinimaStatus,
  estadoStatusCriacao,
  estadoStatusInicial,
  MOTIVOS_STATUS,
  motivosDoStatus,
  payloadStatus,
  payloadStatusCriacao,
  rotuloMotivoStatus,
  trocarStatus,
  trocarStatusCriacao,
  type EstadoStatus,
  type PayloadStatus,
} from "../../utils/vocabularios";

interface Estado {
  especieId: string;
  dataEntrada: string;
  origem: Origem;
  coloniaMaeId: string;
  coloniaDoadoraId: string;
  tipoCaixa: TipoCaixa;
  altura: string;
  largura: string;
  profundidade: string;
  localizacao: string;
  latitude: string;
  longitude: string;
  observacoes: string;
  frequencia: string;
}

function estadoInicial(colonia?: ColoniaDetalhada, maeSugerida?: string | null): Estado {
  return {
    especieId: colonia?.especieId ?? "",
    dataEntrada: colonia ? colonia.dataEntrada.slice(0, 10) : paraInputData(new Date()),
    origem: colonia?.origem ?? (maeSugerida ? "divisao" : "captura"),
    coloniaMaeId: colonia?.coloniaMaeId ?? maeSugerida ?? "",
    coloniaDoadoraId: colonia?.coloniaDoadoraCampeirasId ?? "",
    tipoCaixa: colonia?.tipoCaixa ?? "INPA",
    altura: colonia?.dimensoesCaixa?.altura?.toString() ?? "",
    largura: colonia?.dimensoesCaixa?.largura?.toString() ?? "",
    profundidade: colonia?.dimensoesCaixa?.profundidade?.toString() ?? "",
    localizacao: colonia?.localizacao ?? "",
    latitude: colonia?.latitude?.toString() ?? "",
    longitude: colonia?.longitude?.toString() ?? "",
    observacoes: colonia?.observacoes ?? "",
    frequencia: colonia?.frequenciaInspecaoDias?.toString() ?? "",
  };
}

const numeroOuNull = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
const textoOuNull = (v: string) => (v.trim() === "" ? null : v.trim());

// Sem os campos de status: na criação, os de payloadStatusCriacao; na edição, os de payloadStatus.
function paraPayload(e: Estado): Omit<ColoniaInput, "status"> {
  const dim = { altura: numeroOuNull(e.altura), largura: numeroOuNull(e.largura), profundidade: numeroOuNull(e.profundidade) };
  const dimensoes = Object.fromEntries(Object.entries(dim).filter(([, v]) => v !== null));
  return {
    // Meio-dia local evita que a data "mude de dia" ao converter para UTC.
    dataEntrada: new Date(`${e.dataEntrada}T12:00:00`).toISOString(),
    origem: e.origem,
    tipoCaixa: e.tipoCaixa,
    especieId: e.especieId || null,
    coloniaMaeId: e.origem === "divisao" && e.coloniaMaeId ? e.coloniaMaeId : null,
    coloniaDoadoraCampeirasId: e.origem === "divisao" && e.coloniaDoadoraId ? e.coloniaDoadoraId : null,
    dimensoesCaixa: Object.keys(dimensoes).length ? dimensoes : null,
    localizacao: textoOuNull(e.localizacao),
    latitude: numeroOuNull(e.latitude),
    longitude: numeroOuNull(e.longitude),
    observacoes: textoOuNull(e.observacoes),
    frequenciaInspecaoDias: e.frequencia.trim() === "" ? null : Number(e.frequencia),
  };
}

export function FormColonia() {
  const { id } = useParams();
  const editando = Boolean(id);
  const { data: colonia, isLoading, error } = useColonia(id ?? "");
  // "Editar manualmente" um create recusado: o registro ainda não existe no
  // servidor, então o status segue as regras da criação, com os dados da operação.
  const [params] = useSearchParams();
  const pendencia = editando ? params.get("pendencia") : null;
  const { data: opPendente, isLoading: carregandoPendencia } = useQuery({
    queryKey: ["sincronizacao", "pendencia", id],
    queryFn: () => pendenciaDoRegistro(id!),
    enabled: Boolean(pendencia),
  });

  if (editando && (isLoading || (pendencia && carregandoPendencia))) return <Carregando />;
  if (editando && (error || !colonia)) return <ErroCarregamento erro={error} />;
  const criacaoPendente =
    opPendente && opPendente.id === pendencia && opPendente.operacao === "create" ? (opPendente.dados as PayloadStatus) : undefined;
  return <Formulario colonia={editando ? colonia : undefined} criacaoPendente={criacaoPendente} />;
}

function Formulario({
  colonia,
  criacaoPendente,
}: {
  colonia?: ColoniaDetalhada | undefined;
  criacaoPendente?: PayloadStatus | undefined;
}) {
  const navegar = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  // "Editar manualmente" uma pendência (tela de Sincronização): salvar a substitui.
  const pendencia = colonia ? params.get("pendencia") : null;
  const { data: especies } = useEspecies();
  const { data: colonias } = useColonias();
  const [estado, setEstado] = useState(() => estadoInicial(colonia, params.get("mae")));
  // Status como estava ao abrir o formulário: um refetch em segundo plano (ex.:
  // mudança feita em outro aparelho) não pode virar a base da comparação, senão
  // o PATCH desfaria a mudança e criaria uma entrada falsa no histórico.
  // Sem base no create recusado: o status segue as regras da criação.
  const [statusBase] = useState(() => (colonia && !criacaoPendente ? { ...colonia } : undefined));
  // Status e data e motivo: na edição, da mudança (ou correção dos salvos); na
  // criação de colônia inativa/morta, os iniciais (data vazia = não informada;
  // num create recusado, os que a operação tinha).
  const [st, setSt] = useState<EstadoStatus>(() =>
    statusBase ? estadoStatusInicial(statusBase) : estadoStatusCriacao(colonia?.status, criacaoPendente)
  );
  const frequenciaGeral = usePreferencias((s) => s.diasInspecaoAtrasada);
  const [tentou, setTentou] = useState(false);
  const [gps, setGps] = useState<"idle" | "buscando" | "erro">("idle");

  // Filha herda a espécie da mãe por padrão (divisão).
  useEffect(() => {
    if (colonia || !estado.coloniaMaeId || estado.especieId) return;
    const mae = colonias?.find((c) => c.id === estado.coloniaMaeId);
    if (mae?.especieId) setEstado((e) => ({ ...e, especieId: mae.especieId! }));
  }, [colonia, colonias, estado.coloniaMaeId, estado.especieId]);

  const alterar = <K extends keyof Estado>(campo: K, valor: Estado[K]) => setEstado((e) => ({ ...e, [campo]: valor }));

  const maeSelecionada = colonias?.find((c) => c.id === estado.coloniaMaeId);
  const doadoraSelecionada = colonias?.find((c) => c.id === estado.coloniaDoadoraId);
  // Espécie é imutável depois de definida; colônia COL-NNN pode ser identificada uma vez.
  const especieTravada = Boolean(colonia?.especieId);
  // Colônias formadas a partir desta (filhas e receptoras de campeiras): não podem ter entrado antes dela.
  const derivadas = colonia
    ? (colonias ?? []).filter((c) => c.coloniaMaeId === colonia.id || c.coloniaDoadoraCampeirasId === colonia.id)
    : [];
  const derivadaAnterior = derivadas.find((c) => c.dataEntrada.slice(0, 10) < estado.dataEntrada);
  const divisao = estado.origem === "divisao";
  const conflitoOrigem = (rel: typeof maeSelecionada, papel: string) =>
    !rel
      ? undefined
      : rel.especieId && estado.especieId && rel.especieId !== estado.especieId
        ? `A colônia ${papel} é de outra espécie: uma divisão não muda de espécie.`
        : estado.dataEntrada && estado.dataEntrada < rel.dataEntrada.slice(0, 10)
          ? `A data de entrada não pode ser anterior à da colônia ${papel} (${rel.codigo}).`
          : undefined;

  const hoje = paraInputData(new Date());
  const mudouStatus = Boolean(statusBase) && st.status !== statusBase?.status;
  const camposStatus = statusBase ? mudouStatus || st.corrigindo : st.status !== "ativa";
  const minimoStatus = dataMinimaStatus(estado.dataEntrada, statusBase, mudouStatus);
  const erros = {
    statusDesde: !camposStatus || !st.desde
      ? undefined
      : st.desde > hoje
        ? "A data não pode ser futura."
        : minimoStatus.dia && st.desde < minimoStatus.dia
          ? minimoStatus.origem === "status"
            ? `A data não pode ser anterior à do status atual (${formatarData(statusBase!.statusDesde!)}).`
            : "A data não pode ser anterior à entrada da colônia."
          : undefined,
    dataEntrada: !estado.dataEntrada
      ? "Informe a data de entrada."
      : estado.dataEntrada > hoje
        ? "A data de entrada não pode ser futura."
        : derivadaAnterior
          ? `A data de entrada não pode ser posterior à de ${derivadaAnterior.codigo}, formada a partir desta colônia.`
          : undefined,
    coloniaMaeId: !divisao ? undefined : !estado.coloniaMaeId ? "Selecione a colônia-mãe." : conflitoOrigem(maeSelecionada, "mãe"),
    coloniaDoadoraId: !divisao ? undefined : conflitoOrigem(doadoraSelecionada, "doadora"),
    latitude: estado.latitude && !Number.isFinite(numeroOuNull(estado.latitude)) ? "Número inválido." : undefined,
    longitude: estado.longitude && !Number.isFinite(numeroOuNull(estado.longitude)) ? "Número inválido." : undefined,
    frequencia:
      estado.frequencia.trim() && !/^\d+$/.test(estado.frequencia.trim()) ? "Use um número inteiro de dias."
      : estado.frequencia.trim() && (Number(estado.frequencia) < 1 || Number(estado.frequencia) > 365) ? "Entre 1 e 365 dias."
      : undefined,
  };
  const valido = !Object.values(erros).some(Boolean);
  const erro = (c: keyof typeof erros) => (tentou ? erros[c] : undefined);

  const salvar = useMutation({
    mutationFn: () =>
      // A versão editada é a do momento em que o formulário abriu (`statusBase`).
      colonia
        ? pendencia
          ? substituirPendencia(pendencia, {
              ...paraPayload(estado),
              ...(statusBase ? payloadStatus(statusBase, st) : payloadStatusCriacao(st)),
            })
          : escritas.atualizarColonia(statusBase ?? colonia, { ...paraPayload(estado), ...(statusBase && payloadStatus(statusBase, st)) })
        : escritas.criarColonia({ ...paraPayload(estado), ...payloadStatusCriacao(st) }),
    onSuccess: (salva) => {
      queryClient.invalidateQueries({ queryKey: chaves.colonias });
      if (pendencia) queryClient.invalidateQueries({ queryKey: ["sincronizacao"] });
      navegar(`/app/colonias/${salva.id}`, { replace: true });
    },
  });

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    setTentou(true);
    if (valido) salvar.mutate();
  };

  const usarLocalizacao = () => {
    if (!navigator.geolocation) return setGps("erro");
    setGps("buscando");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setEstado((e) => ({ ...e, latitude: coords.latitude.toFixed(6), longitude: coords.longitude.toFixed(6) }));
        setGps("idle");
      },
      () => setGps("erro"),
      { enableHighAccuracy: true, timeout: 15_000 }
    );
  };

  // Mãe possível: mesma espécie (ou sem espécie identificada) e fora da própria
  // descendência — a filha de uma colônia não pode ser a mãe dela.
  const descendentes = new Set<string>(colonia ? [colonia.id] : []);
  for (let novos = true; novos; ) {
    novos = false;
    for (const c of colonias ?? []) {
      if (c.coloniaMaeId && descendentes.has(c.coloniaMaeId) && !descendentes.has(c.id)) {
        descendentes.add(c.id);
        novos = true;
      }
    }
  }
  const maesPossiveis = (colonias ?? []).filter(
    (c) =>
      !descendentes.has(c.id) &&
      (!estado.especieId || !c.especieId || c.especieId === estado.especieId || c.id === estado.coloniaMaeId)
  );
  // Doadora: mesmas condições da mãe, mas outra colônia que não a mãe.
  const doadorasPossiveis = (colonias ?? []).filter(
    (c) =>
      !descendentes.has(c.id) &&
      c.id !== estado.coloniaMaeId &&
      (!estado.especieId || !c.especieId || c.especieId === estado.especieId || c.id === estado.coloniaDoadoraId)
  );

  return (
    <>
      <CabecalhoPagina
        voltar={
          <Link to={colonia ? `/app/colonias/${colonia.id}` : "/app/colonias"} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-4" aria-hidden /> Voltar
          </Link>
        }
        titulo={colonia ? `Editar ${colonia.codigo}` : "Nova colônia"}
        subtitulo={colonia ? undefined : "O código é gerado automaticamente a partir da espécie (ex.: TETRANGU-001)."}
      />
      {colonia && pendencia && <NotaResolvendoPendencia entidadeId={colonia.id} pendencia={pendencia} />}
      {colonia && !pendencia && <AvisoPendencia entidadeId={colonia.id} />}

      <form onSubmit={enviar} className="space-y-4" noValidate>
        <Cartao className="space-y-4">
          <h2 className="font-semibold text-foreground">Identificação</h2>
          <Campo
            rotulo="Espécie"
            ajuda={
              especieTravada
                ? "A espécie não pode ser alterada depois de definida."
                : colonia
                  ? "Ao identificar, o código passa a ser o da espécie (ex.: TETRANGU-004). Depois disso, não pode mais ser alterada."
                  : "Não poderá ser alterada depois. Deixe em branco se ainda não identificou — o código fica COL-NNN."
            }
          >
            {(id) => (
              <Selecao id={id} value={estado.especieId} disabled={especieTravada} onChange={(e) => alterar("especieId", e.target.value)}>
                <option value="">Não identificada</option>
                {especies?.map((esp) => (
                  <option key={esp.id} value={esp.id}>
                    {esp.nomePopular} — {esp.nomeCientifico}
                  </option>
                ))}
              </Selecao>
            )}
          </Campo>
          <div className="grid gap-4 sm:grid-cols-2">
            <Campo rotulo="Data de entrada" obrigatorio erro={erro("dataEntrada")}>
              {(id) => (
                <Entrada id={id} type="date" max={hoje} value={estado.dataEntrada} onChange={(e) => alterar("dataEntrada", e.target.value)} />
              )}
            </Campo>
            <Campo rotulo="Status">
              {(id) => (
                <Selecao
                  id={id}
                  value={st.status}
                  onChange={(e) => {
                    const novo = e.target.value as StatusColonia;
                    setSt(statusBase ? trocarStatus(statusBase, novo) : trocarStatusCriacao(st, novo));
                  }}
                >
                  {(Object.keys(ROTULO_STATUS_COLONIA) as StatusColonia[]).map((s) => (
                    <option key={s} value={s}>
                      {ROTULO_STATUS_COLONIA[s]}
                    </option>
                  ))}
                </Selecao>
              )}
            </Campo>
          </div>
          {(statusBase || camposStatus) && (
            <CamposStatus
              colonia={statusBase}
              st={st}
              setSt={setSt}
              hoje={hoje}
              minimo={minimoStatus.dia || undefined}
              erroData={erro("statusDesde")}
            />
          )}
        </Cartao>

        <Cartao className="space-y-4">
          <h2 className="font-semibold text-foreground">Origem</h2>
          <fieldset>
            <legend className="sr-only">Tipo de origem</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(Object.keys(ROTULO_ORIGEM) as Origem[]).map((o) => (
                <label
                  key={o}
                  className={`flex cursor-pointer items-center justify-center rounded-xl border px-3 py-3 text-sm font-medium ${
                    estado.origem === o ? "border-sidebar bg-sidebar text-sidebar-primary" : "border-input text-muted-foreground"
                  }`}
                >
                  <input type="radio" name="origem" value={o} checked={estado.origem === o} onChange={() => alterar("origem", o)} className="sr-only" />
                  {ROTULO_ORIGEM[o]}
                </label>
              ))}
            </div>
          </fieldset>
          {divisao && (
            <Campo rotulo="Colônia-mãe" obrigatorio erro={erro("coloniaMaeId")} ajuda="Registra a genealogia (linhagem mãe → filha).">
              {(id) => (
                <Selecao
                  id={id}
                  value={estado.coloniaMaeId}
                  onChange={(e) => {
                    const maeId = e.target.value;
                    // a mãe não pode ser também a doadora
                    setEstado((s) => ({ ...s, coloniaMaeId: maeId, coloniaDoadoraId: s.coloniaDoadoraId === maeId ? "" : s.coloniaDoadoraId }));
                  }}
                >
                  <option value="">Selecione…</option>
                  {maesPossiveis.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.codigo}
                      {c.especie ? ` — ${c.especie.nomePopular}` : ""}
                    </option>
                  ))}
                </Selecao>
              )}
            </Campo>
          )}
          {divisao && (
            <Campo
              rotulo="Colônia doadora de campeiras"
              erro={erro("coloniaDoadoraId")}
              ajuda="Opcional: preencha se outra colônia doou campeiras para fortalecer esta divisão."
            >
              {(id) => (
                <Selecao id={id} value={estado.coloniaDoadoraId} onChange={(e) => alterar("coloniaDoadoraId", e.target.value)}>
                  <option value="">Nenhuma</option>
                  {doadorasPossiveis.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.codigo}
                      {c.especie ? ` — ${c.especie.nomePopular}` : ""}
                    </option>
                  ))}
                </Selecao>
              )}
            </Campo>
          )}
        </Cartao>

        <Cartao className="space-y-4">
          <h2 className="font-semibold text-foreground">Caixa e localização</h2>
          <Campo rotulo="Tipo de caixa">
            {(id) => (
              <Selecao id={id} value={estado.tipoCaixa} onChange={(e) => alterar("tipoCaixa", e.target.value as TipoCaixa)}>
                {(Object.keys(ROTULO_CAIXA) as TipoCaixa[]).map((t) => (
                  <option key={t} value={t}>
                    {ROTULO_CAIXA[t]}
                  </option>
                ))}
              </Selecao>
            )}
          </Campo>
          <div className="grid grid-cols-3 gap-3">
            {(["altura", "largura", "profundidade"] as const).map((d) => (
              <Campo key={d} rotulo={`${d[0]!.toUpperCase()}${d.slice(1)} (cm)`}>
                {(id) => (
                  <Entrada id={id} inputMode="decimal" value={estado[d]} onChange={(e) => alterar(d, e.target.value)} />
                )}
              </Campo>
            ))}
          </div>
          <Campo rotulo="Localização no meliponário" ajuda="Ex.: Setor A, prateleira 2">
            {(id) => <Entrada id={id} value={estado.localizacao} onChange={(e) => alterar("localizacao", e.target.value)} />}
          </Campo>
          <div>
            <div className="grid grid-cols-2 gap-3">
              <Campo rotulo="Latitude" erro={erro("latitude")}>
                {(id) => <Entrada id={id} inputMode="decimal" value={estado.latitude} onChange={(e) => alterar("latitude", e.target.value)} />}
              </Campo>
              <Campo rotulo="Longitude" erro={erro("longitude")}>
                {(id) => <Entrada id={id} inputMode="decimal" value={estado.longitude} onChange={(e) => alterar("longitude", e.target.value)} />}
              </Campo>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Botao type="button" variante="secundario" tamanho="sm" onClick={usarLocalizacao} carregando={gps === "buscando"}>
                <LocateFixed className="size-4" aria-hidden /> Usar localização atual
              </Botao>
              {gps === "erro" && <span className="text-sm text-destructive">Não foi possível obter a localização.</span>}
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              Opcional. Com coordenadas, o clima de cada avaliação é preenchido automaticamente (sem coordenada da colônia,
              usa-se a do meliponário).
            </p>
          </div>
        </Cartao>

        <Cartao>
          <Campo
            rotulo="Frequência de inspeção (dias)"
            erro={erro("frequencia")}
            ajuda={`Opcional. Vazio = preferência geral (${frequenciaGeral} dias). Usada nas inspeções sugeridas do calendário e no alerta de inspeção atrasada.`}
          >
            {(id) => (
              <Entrada
                id={id}
                inputMode="numeric"
                placeholder={String(frequenciaGeral)}
                value={estado.frequencia}
                onChange={(e) => alterar("frequencia", e.target.value)}
                className="max-w-40"
              />
            )}
          </Campo>
        </Cartao>

        <Cartao>
          <Campo rotulo="Observações">
            {(id) => <AreaTexto id={id} value={estado.observacoes} onChange={(e) => alterar("observacoes", e.target.value)} />}
          </Campo>
        </Cartao>

        <MensagemErro erro={salvar.error} />
        {tentou && !valido && <p className="text-sm text-destructive">Corrija os campos destacados.</p>}
        <div className="flex gap-3">
          <Botao type="submit" tamanho="lg" className="flex-1 sm:flex-none" carregando={salvar.isPending}>
            {colonia ? "Salvar alterações" : "Cadastrar colônia"}
          </Botao>
          <Botao type="button" variante="fantasma" tamanho="lg" onClick={() => navegar(-1)}>
            Cancelar
          </Botao>
        </div>
      </form>
    </>
  );
}

// Data e motivo do status. Na edição, aparecem quando o status muda; com o
// status igual ao salvo, um toque abre a correção da data/motivo. Na criação
// (sem `colonia`), aparecem para inativa/morta, com a data vazia.
// Nada aqui é obrigatório: sem tocar, na edição a data é hoje e o motivo fica
// vazio; na criação, nada de data nem motivo é enviado.
function CamposStatus({
  colonia,
  st,
  setSt,
  hoje,
  minimo,
  erroData,
}: {
  colonia: ColoniaDetalhada | undefined;
  st: EstadoStatus;
  setSt: (st: EstadoStatus) => void;
  hoje: string;
  minimo: string | undefined;
  erroData: string | undefined;
}) {
  if (!colonia) {
    if (st.status === "ativa") return null;
    return (
      <div className="space-y-3 rounded-xl border border-border bg-background p-3">
        <p className="text-sm font-medium text-foreground">
          Colônia já {ROTULO_STATUS_COLONIA[st.status].toLowerCase()}
          <span className="font-normal text-muted-foreground"> · opcional</span>
        </p>
        <CamposDataMotivo
          st={st}
          setSt={setSt}
          hoje={hoje}
          minimo={minimo}
          erroData={erroData}
          ajudaData="Em branco, a data não é registrada; se escolher só o motivo, fica registrada a data de hoje, quando o cadastro for salvo."
        />
      </div>
    );
  }

  const mudou = st.status !== colonia.status;
  const atual = [
    colonia.statusDesde ? `desde ${formatarData(colonia.statusDesde)}` : null,
    rotuloMotivoStatus(colonia.motivoStatus, colonia.motivoStatusDetalhe),
  ].filter(Boolean);

  if (!mudou && !st.corrigindo) {
    // Colônia ativa que nunca mudou de status não tem o que corrigir.
    if (colonia.status === "ativa" && !colonia.statusDesde && !colonia.motivoStatus) return null;
    return (
      <p className="text-sm text-muted-foreground">
        {ROTULO_STATUS_COLONIA[colonia.status]}
        {atual.length > 0 && ` ${atual.join(" · ")}`}.{" "}
        <button
          type="button"
          onClick={() => setSt({ ...estadoStatusInicial(colonia), corrigindo: true })}
          className="font-medium text-foreground underline decoration-accent decoration-2 underline-offset-4 hover:decoration-foreground"
        >
          Corrigir data ou motivo
        </button>
      </p>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-border bg-background p-3">
      <p className="text-sm font-medium text-foreground">
        {mudou
          ? `${ROTULO_STATUS_COLONIA[colonia.status]} → ${ROTULO_STATUS_COLONIA[st.status]}`
          : `Corrigir o status atual (${ROTULO_STATUS_COLONIA[colonia.status]})`}
        <span className="font-normal text-muted-foreground"> · opcional</span>
      </p>
      <CamposDataMotivo
        st={st}
        setSt={setSt}
        hoje={hoje}
        minimo={minimo}
        erroData={erroData}
        ajudaData={mudou ? "Padrão: hoje. Se percebeu antes, ajuste." : undefined}
      />
      {!mudou && (
        <button
          type="button"
          onClick={() => setSt(estadoStatusInicial(colonia))}
          className="text-sm text-muted-foreground hover:text-foreground hover:underline"
        >
          Cancelar correção
        </button>
      )}
    </div>
  );
}

// "Data em que percebi" e os chips de motivo do status escolhido (`outro` abre
// o texto). Os mesmos na edição e na criação.
function CamposDataMotivo({
  st,
  setSt,
  hoje,
  minimo,
  erroData,
  ajudaData,
}: {
  st: EstadoStatus;
  setSt: (st: EstadoStatus) => void;
  hoje: string;
  minimo: string | undefined;
  erroData: string | undefined;
  ajudaData: string | undefined;
}) {
  return (
    <>
      <Campo rotulo="Data em que percebi" erro={erroData} ajuda={ajudaData}>
        {(id) => (
          <Entrada
            id={id}
            type="date"
            max={hoje}
            min={minimo}
            value={st.desde}
            onChange={(e) => setSt({ ...st, desde: e.target.value, desdeTocado: true })}
            className="max-w-48"
          />
        )}
      </Campo>
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium text-foreground">Motivo</legend>
        <SeletorMotivo
          rotulo={`Motivo do status ${ROTULO_STATUS_COLONIA[st.status]}`}
          opcoes={motivosDoStatus(st.status).map((m) => ({ codigo: m, rotulo: MOTIVOS_STATUS[m].rotulo }))}
          valor={st.motivo}
          onChange={(motivo) => setSt({ ...st, motivo })}
        />
        {st.motivo === "outro" && (
          <Entrada
            aria-label="Descreva o motivo"
            placeholder="Descreva o motivo"
            maxLength={500}
            value={st.detalhe}
            onChange={(e) => setSt({ ...st, detalhe: e.target.value })}
          />
        )}
      </fieldset>
    </>
  );
}
