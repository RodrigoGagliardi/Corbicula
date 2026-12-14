import { useAuth } from "../../store/auth";
import { useSincronizacao } from "../../store/sincronizacao";
import { ErroApi } from "../api/client";
import { especiesApi, fotosApi, syncApi } from "../api/endpoints";
import {
  abrirBanco,
  aplicarPull,
  atualizarFila,
  atualizarMeta,
  contarEspecies,
  contarFila,
  contarFotosPendentes,
  guardarFoto,
  indexedDbDisponivel,
  lerFila,
  lerFotos,
  lerMeta,
  removerFoto,
  type BancoOffline,
} from "./banco";
import {
  aplicarResultados,
  entidadesBloqueadas,
  ESPERAS_MS,
  esperaDaTentativa,
  MAX_LOTE,
  paraEnvio,
  proximoLote,
  situacaoDaFoto,
} from "./fila";
import { semRede } from "./leituraLocal";
import type { OperacaoFila } from "./tipos";
import { pedirSincronizacaoEmSegundoPlano } from "./segundoPlano";

// Orquestração do pull (GET /sync/alteracoes) para o banco local do usuário.
// Nunca lança: falha de rede, 5xx ou navegador sem IndexedDB só deixam o banco
// como estava e voltam como `{ ok: false }`.

export type MotivoFalhaPull = "sem-indexeddb" | "sem-conexao" | "servidor" | "sessao" | "erro-local";

export type ResultadoPull =
  | { ok: true; servidorEm: string; cargaCompleta: boolean; alterados: number }
  | { ok: false; motivo: MotivoFalhaPull; mensagem: string };

// Um pull por usuário de cada vez: disparos simultâneos (ex.: StrictMode) recebem a mesma promessa.
const emAndamento = new Map<string, Promise<ResultadoPull>>();

const SEM_PENDENCIAS: ReadonlySet<string> = new Set();

// O servidor carimba o `updatedAt` na escrita, não no commit: uma transação que
// escreveu antes de `servidorEm` e comitou depois ficaria de fora de um pull com
// `desde = servidorEm`. Por isso o pedido recua o `desde` por esta margem fixa
// (o `desde` gravado continua o `servidorEm`). Rebuscar alguns registros é
// inofensivo: a gravação é por id e respeita as pendências.
export const MARGEM_DESDE_MS = 5 * 60 * 1000;

// `desde` enviado ao servidor; undefined = carga completa.
export function desdeDoPedido(desdeGravado: string | null): string | undefined {
  if (!desdeGravado) return undefined;
  const instante = Date.parse(desdeGravado);
  if (Number.isNaN(instante)) return undefined;
  return new Date(instante - MARGEM_DESDE_MS).toISOString();
}

// O token enviado precisa ser do mesmo usuário do banco que vai receber os dados.
const sessaoDoUsuario = (usuarioId: string) => useAuth.getState().usuario?.id === usuarioId;
const SESSAO_TROCADA: ResultadoPull = { ok: false, motivo: "sessao", mensagem: "A sessão atual é de outro usuário." };

// `pendentes`: ids com mudança local ainda não enviada; o pull não toca neles.
// As entidades da fila do banco local entram sempre (lidas dentro da transação
// do `aplicarPull`). Numa chamada deduplicada, valem os da primeira chamada.
export function puxarAlteracoes(usuarioId: string, pendentes: ReadonlySet<string> = SEM_PENDENCIAS): Promise<ResultadoPull> {
  const atual = emAndamento.get(usuarioId);
  if (atual) return atual;
  const pull = executarPull(usuarioId, pendentes).finally(() => emAndamento.delete(usuarioId));
  emAndamento.set(usuarioId, pull);
  return pull;
}

function falha(erro: unknown): ResultadoPull {
  if (erro instanceof ErroApi) {
    if (erro.status === 0) return { ok: false, motivo: "sem-conexao", mensagem: erro.message };
    if (erro.status === 401) return { ok: false, motivo: "sessao", mensagem: erro.message };
    return { ok: false, motivo: "servidor", mensagem: erro.message };
  }
  return { ok: false, motivo: "erro-local", mensagem: erro instanceof Error ? erro.message : String(erro) };
}

async function executarPull(usuarioId: string, pendentes: ReadonlySet<string>): Promise<ResultadoPull> {
  if (!indexedDbDisponivel()) {
    return { ok: false, motivo: "sem-indexeddb", mensagem: "Este navegador não oferece armazenamento local (IndexedDB)." };
  }
  if (!sessaoDoUsuario(usuarioId)) return SESSAO_TROCADA;
  try {
    const db = await abrirBanco(usuarioId);
    const [meta, qtdEspecies] = await Promise.all([lerMeta(db), contarEspecies(db)]);
    // undefined = carga completa (nunca houve pull ou o `desde` gravado é inválido).
    // `recarregar`: uma decisão pediu carga completa (ex.: exclusão local descartada).
    const desdePedido = meta.recarregar ? undefined : desdeDoPedido(meta.desde);

    // O catálogo de espécies não vem no pull; é buscado enquanto o store estiver vazio.
    // Se só ele falhar, os dados são aplicados e as espécies ficam para o próximo pull.
    const [alteracoes, especies] = await Promise.allSettled([
      syncApi.alteracoes(desdePedido),
      qtdEspecies === 0 ? especiesApi.listar() : Promise.resolve(null),
    ]);
    if (alteracoes.status === "rejected") return falha(alteracoes.reason);
    // A sessão pode ter mudado durante a request (logout + login em outra conta):
    // sem esta segunda checagem, a resposta poderia ir para o banco errado.
    if (!sessaoDoUsuario(usuarioId)) return SESSAO_TROCADA;

    const alterados = await aplicarPull(
      db,
      alteracoes.value,
      pendentes,
      especies.status === "fulfilled" ? especies.value : null,
      desdePedido === undefined
    );
    return { ok: true, servidorEm: alteracoes.value.servidorEm, cargaCompleta: desdePedido === undefined, alterados };
  } catch (erro) {
    return falha(erro);
  }
}

// Pede que o próximo pull seja uma carga completa (`meta.recarregar`), por
// exemplo depois de restaurar um backup: o banco local passa a ter tudo o que o
// servidor tem, sem depender do `desde`. Sem IndexedDB, não há o que recarregar.
// Nunca lança.
export async function pedirCargaCompleta(usuarioId: string): Promise<void> {
  if (!indexedDbDisponivel()) return;
  try {
    await atualizarMeta(await abrirBanco(usuarioId), { recarregar: true });
  } catch {
    // Falha local: o pull incremental ainda traz o restaurado (gravado com updatedAt = agora).
  }
}

// Pede ao navegador que não apague os dados locais sob pressão de espaço.
// Quem decide é o navegador; o resultado fica em `meta.armazenamentoPersistente`
// (false também quando a API não existe). Nunca lança.
export async function pedirArmazenamentoPersistente(usuarioId: string): Promise<boolean> {
  let persistente = false;
  try {
    const storage = typeof navigator !== "undefined" ? navigator.storage : undefined;
    if (storage?.persisted) persistente = await storage.persisted();
    if (!persistente && storage?.persist) persistente = await storage.persist();
  } catch {
    persistente = false;
  }
  if (indexedDbDisponivel()) {
    try {
      await atualizarMeta(await abrirBanco(usuarioId), { armazenamentoPersistente: persistente });
    } catch {
      // Sem banco local, não há onde registrar; o app segue normal.
    }
  }
  return persistente;
}

// ─── Ciclo completo: envio da fila (POST /sync) e pull ───────────────────────

type FalhaPull = Extract<ResultadoPull, { ok: false }>;

export interface ResultadoSincronizacao {
  // Operações que saíram da fila (aplicadas ou duplicadas) e as que pararam
  // (conflito ou recusa, esperando decisão do usuário).
  enviadas: number;
  paradas: number;
  // Falha que interrompeu o envio; null = enviou tudo o que podia.
  falhaEnvio: FalhaPull | null;
  // Fotos guardadas que subiram, que saíram ou pararam (404/4xx), e a falha
  // transitória que parou o envio delas.
  fotosEnviadas: number;
  fotosAlteradas: number;
  falhaFotos: FalhaPull | null;
  // null = pull não tentado (o envio falhou antes).
  pull: ResultadoPull | null;
  naFila: number;
}

export const sincronizacaoOk = (r: ResultadoSincronizacao) =>
  r.falhaEnvio === null && r.falhaFotos === null && r.pull?.ok === true;

// Esperas entre tentativas depois de falhas transitórias seguidas (em fila.ts,
// que também as usa no contador de falhas do servidor de cada operação).
export { ESPERAS_MS, esperaDaTentativa };

// Rodadas máximas de envio num ciclo (cada uma, um lote de até 500).
const MAX_RODADAS = 50;

const sincronizacoes = new Map<string, Promise<ResultadoSincronizacao>>();
// Ciclo seguinte, pedido durante um ciclo em andamento.
const repeticoes = new Map<string, Promise<ResultadoSincronizacao>>();
const falhasSeguidas = new Map<string, number>();
const novasTentativas = new Map<string, ReturnType<typeof setTimeout>>();

const SEM_REDE: FalhaPull = { ok: false, motivo: "sem-conexao", mensagem: "Sem conexão com o servidor." };
// Uma operação voltou com erro inesperado do servidor (`retentavel`).
const FALHA_AO_APLICAR: FalhaPull = {
  ok: false,
  motivo: "servidor",
  mensagem: "O servidor falhou ao aplicar uma mudança; o app tenta de novo sozinho.",
};

// Cancela a nova tentativa agendada (de um usuário ou de todos) e zera a espera.
export function cancelarNovaTentativa(usuarioId?: string): void {
  for (const [id, timer] of novasTentativas) {
    if (usuarioId && id !== usuarioId) continue;
    clearTimeout(timer);
    novasTentativas.delete(id);
  }
  if (usuarioId) falhasSeguidas.delete(usuarioId);
  else falhasSeguidas.clear();
}

// Envia a fila e depois puxa as alterações. Nunca lança.
// Uma chamada durante um ciclo em andamento agenda um ciclo novo logo depois dele
// (a escrita que a motivou pode ter chegado depois do envio ou do pull); as
// chamadas seguintes, ainda durante o ciclo, recebem esse mesmo ciclo novo.
export function sincronizar(usuarioId: string): Promise<ResultadoSincronizacao> {
  const atual = sincronizacoes.get(usuarioId);
  if (atual) {
    const repeticao = repeticoes.get(usuarioId);
    if (repeticao) return repeticao;
    const nova = atual.then(() => {
      repeticoes.delete(usuarioId);
      return sincronizar(usuarioId);
    });
    repeticoes.set(usuarioId, nova);
    return nova;
  }
  const ciclo = comTrava(usuarioId, () => executarSincronizacao(usuarioId)).finally(() => sincronizacoes.delete(usuarioId));
  sincronizacoes.set(usuarioId, ciclo);
  return ciclo;
}

// Um ciclo por usuário também entre abas e o Service Worker (Web Locks, onde
// houver): quem chega espera o ciclo em andamento e encontra a fila já enviada.
// Sem Web Locks, só a deduplicação deste contexto. `executarSincronizacao` nunca
// lança: uma rejeição aqui é da própria trava, e o ciclo roda sem ela.
export function comTrava<T>(usuarioId: string, ciclo: () => Promise<T>): Promise<T> {
  const travas = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!travas?.request) return ciclo();
  let rodou = false;
  return travas
    .request(`corbicula-sincronizacao-${usuarioId}`, () => {
      rodou = true;
      return ciclo();
    })
    .catch((erro: unknown) => {
      if (rodou) throw erro;
      return ciclo();
    }) as Promise<T>;
}

// Contadores do banco local: fila, fotos (as que sobem e as que esperam o
// usuário), decisões e a última sincronização.
async function contagens(db: BancoOffline) {
  const [fila, fotos, meta] = await Promise.all([lerFila(db), lerFotos(db), lerMeta(db)]);
  const bloqueadas = entidadesBloqueadas(fila);
  const situacoes = fotos.map((f) => situacaoDaFoto(f, fila, bloqueadas));
  return {
    naFila: fila.length,
    fotosPendentes: situacoes.filter((s) => s === "aguardando").length,
    fotosParadas: situacoes.filter((s) => s !== "aguardando").length,
    decisoes: fila.filter((o) => o.estado !== "pendente").length,
    operacoesPresas: fila.filter((o) => o.estado === "pendente" && bloqueadas.has(o.entidadeId)).length,
    ultimaSincronizacao: meta.ultimoPull,
  };
}

// Prazo para esperar o ciclo de outra aba ou do Service Worker: um ciclo longo
// (vários lotes e fotos, até 120 s cada) não pode segurar o logout.
export const PRAZO_TRAVA_MS = 5_000;

// Espera o ciclo (e a repetição agendada) em andamento do usuário terminar, neste
// contexto e, com Web Locks, também em outra aba ou no Service Worker (este com
// prazo). Nunca lança.
export async function aguardarSincronizacao(usuarioId: string): Promise<void> {
  await Promise.allSettled([sincronizacoes.get(usuarioId), repeticoes.get(usuarioId), emAndamento.get(usuarioId)]);
  let prazo: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    // Pegar a trava espera o ciclo de outro contexto terminar.
    comTrava(usuarioId, async () => undefined).catch(() => undefined),
    new Promise<void>((resolver) => (prazo = setTimeout(resolver, PRAZO_TRAVA_MS))),
  ]).finally(() => clearTimeout(prazo));
}

// Atualiza os contadores do usuário da sessão; devolve o da fila. Nunca lança.
export async function atualizarContagem(usuarioId: string): Promise<number> {
  if (!indexedDbDisponivel()) return 0;
  try {
    const c = await contagens(await abrirBanco(usuarioId));
    if (sessaoDoUsuario(usuarioId)) useSincronizacao.setState(c);
    return c.naFila;
  } catch {
    return 0;
  }
}

// Progresso do ciclo em andamento (itens enviados / total).
const avancar = (n: number) =>
  useSincronizacao.setState((s) => (s.progresso ? { progresso: { ...s.progresso, feitas: Math.min(s.progresso.total, s.progresso.feitas + n) } } : {}));

// incompleto: as rodadas do ciclo acabaram com operações ainda enviáveis.
type ResultadoEnvio = Pick<ResultadoSincronizacao, "enviadas" | "paradas" | "falhaEnvio"> & { incompleto?: boolean };

// O servidor recusou o lote inteiro: uma operação malformada (400, o lote é
// validado de uma vez) ou corpo grande demais (413). Não é falha transitória:
// reenviar o mesmo lote daria o mesmo resultado.
const loteRecusado = (erro: unknown): erro is ErroApi => erro instanceof ErroApi && (erro.status === 400 || erro.status === 413);

const motivoDaRecusa = (erro: ErroApi) =>
  erro.status === 413
    ? "Esta mudança é grande demais para o servidor aceitar."
    : `O servidor recusou esta mudança: ${erro.mensagemAmigavel}`;

// A validação do servidor aponta a operação no campo do erro ("operacoes.6.criadoEm"):
// com o índice, a culpada é isolada sem dividir o lote.
function operacaoApontada(erro: ErroApi, lote: readonly OperacaoFila[]): OperacaoFila | undefined {
  if (erro.status !== 400) return undefined;
  const indice = /^operacoes\.(\d+)(?:\.|$)/.exec(erro.detalhes[0]?.campo ?? "")?.[1];
  return indice === undefined ? undefined : lote[Number(indice)];
}

// Envia a fila em lotes. Um lote recusado inteiro é dividido ao meio e reenviado
// até isolar a operação culpada, que para como "erro" (vai para as decisões do
// usuário); o resto da fila segue no mesmo ciclo.
async function enviarFila(db: BancoOffline, usuarioId: string): Promise<ResultadoEnvio> {
  const envio: ResultadoEnvio = { enviadas: 0, paradas: 0, falhaEnvio: null };
  // Tamanho do lote: cai pela metade a cada recusa e volta ao máximo quando a
  // operação culpada é isolada (até lá, os lotes menores mantêm a busca estreita).
  let limite = MAX_LOTE;
  let rodada = 0;
  for (; rodada < MAX_RODADAS; rodada++) {
    const lote = proximoLote(await lerFila(db), limite);
    if (lote.length === 0) break;
    // O token enviado precisa ser do dono da fila.
    if (!sessaoDoUsuario(usuarioId)) return { ...envio, falhaEnvio: SESSAO_TROCADA as FalhaPull };
    let resposta;
    try {
      resposta = await syncApi.enviar(lote.map(paraEnvio));
    } catch (erro) {
      if (loteRecusado(erro)) {
        const op = operacaoApontada(erro, lote) ?? (lote.length === 1 ? lote[0] : undefined);
        if (!op) {
          limite = Math.ceil(lote.length / 2);
          continue;
        }
        await atualizarFila(db, { remover: [], atualizar: [{ ...op, estado: "erro", tentativas: op.tentativas + 1, ultimoErro: motivoDaRecusa(erro) }] });
        avancar(1);
        envio.paradas += 1;
        limite = MAX_LOTE;
        continue;
      }
      // Rede, timeout, 5xx ou 401: a fila fica como está; o reenvio usa os mesmos ids.
      return { ...envio, falhaEnvio: falha(erro) as FalhaPull };
    }
    const mudancas = aplicarResultados(lote, resposta.resultados);
    await atualizarFila(db, mudancas);
    avancar(lote.length);
    envio.enviadas += mudancas.remover.length;
    envio.paradas += mudancas.atualizar.filter((o) => o.estado !== "pendente").length;
    // Erro inesperado do servidor numa operação que continua pendente: o resto do
    // lote já foi aplicado; o ciclo termina como falha transitória (espera
    // crescente), sem reenviá-la neste ciclo. As que dependem dela ficam pendentes.
    const retentaveis = new Set(resposta.resultados.filter((r) => r.status === "erro" && r.retentavel).map((r) => r.id));
    if (mudancas.atualizar.some((o) => o.estado === "pendente" && retentaveis.has(o.id))) {
      return { ...envio, falhaEnvio: FALHA_AO_APLICAR };
    }
    // Nenhum resultado casou com o lote: parar evita reenviar o mesmo lote sem fim.
    if (mudancas.remover.length + mudancas.atualizar.length === 0) break;
  }
  // Rodadas esgotadas (fila enorme ou muitas recusas isoladas uma a uma): o
  // ciclo seguinte continua de onde este parou (`executarSincronizacao`).
  if (rodada === MAX_RODADAS && proximoLote(await lerFila(db)).length > 0) envio.incompleto = true;
  return envio;
}

// Fotos guardadas cujo registro já existe no servidor (nenhum create dele na
// fila), da mais antiga para a mais nova. Roda depois do envio da fila: as fotos
// apontam para os ids gerados no cliente. Cada foto sobe com o próprio id
// (FotoPendente.id): se o servidor já a gravou (resposta perdida), volta 200
// com a foto existente e ela sai do aparelho sem duplicar.
//  - 404: o registro sumiu do servidor; a foto é descartada.
//  - Outro 4xx (exceto 401, 408, 429): arquivo recusado; a foto para com a mensagem
//    (inclusive 409: o id já é de outra foto).
//  - Rede, timeout, 5xx, 401, 408, 429: para o envio; a foto fica para a próxima.
//  - Erro que não vem da API (ex.: bytes ilegíveis): a foto para, para não segurar as outras.
async function enviarFotos(
  db: BancoOffline,
  usuarioId: string
): Promise<{ enviadas: number; alteradas: number; falha: FalhaPull | null }> {
  const [fotos, fila] = await Promise.all([lerFotos(db), lerFila(db)]);
  const aguardandoCreate = new Set(fila.filter((op) => op.operacao === "create").map((op) => op.entidadeId));
  const prontas = fotos
    .filter((f) => f.estado === "pendente" && !aguardandoCreate.has(f.entidadeId))
    .sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
  let enviadas = 0;
  let alteradas = 0;
  for (const foto of prontas) {
    if (!sessaoDoUsuario(usuarioId)) return { enviadas, alteradas, falha: SESSAO_TROCADA as FalhaPull };
    try {
      await fotosApi.enviar(new Blob([foto.bytes], { type: foto.tipo }), foto.vinculo, foto.id);
      await removerFoto(db, foto.id);
      enviadas += 1;
      avancar(1);
    } catch (erro) {
      if (!(erro instanceof ErroApi)) {
        const ultimoErro = erro instanceof Error ? erro.message : String(erro);
        // Descartada pelo usuário durante o envio: não volta.
        if (await db.get("fotos", foto.id)) await guardarFoto(db, { ...foto, estado: "erro", tentativas: foto.tentativas + 1, ultimoErro });
        alteradas += 1;
        avancar(1);
        continue;
      }
      if (erro.status === 404) {
        await removerFoto(db, foto.id);
        alteradas += 1;
        avancar(1);
        continue;
      }
      if (erro.status >= 400 && erro.status < 500 && ![401, 408, 429].includes(erro.status)) {
        // Descartada pelo usuário durante o envio: não volta.
        if (await db.get("fotos", foto.id)) {
          await guardarFoto(db, { ...foto, estado: "erro", tentativas: foto.tentativas + 1, ultimoErro: erro.message });
        }
        alteradas += 1;
        avancar(1);
        continue;
      }
      return { enviadas, alteradas, falha: falha(erro) as FalhaPull };
    }
  }
  return { enviadas, alteradas, falha: null };
}

// Falha que vale nova tentativa sozinha: rede/timeout ou servidor (5xx, 4xx do
// lote, operação com erro retentável).
// Sessão (401) não: o novo login dispara a sincronização.
export function falhaTransitoria(r: ResultadoSincronizacao): boolean {
  const motivos = [r.falhaEnvio?.motivo, r.falhaFotos?.motivo, r.pull && !r.pull.ok ? r.pull.motivo : undefined];
  return motivos.some((m) => m === "sem-conexao" || m === "servidor");
}

async function executarSincronizacao(usuarioId: string): Promise<ResultadoSincronizacao> {
  const timer = novasTentativas.get(usuarioId);
  if (timer) clearTimeout(timer);
  novasTentativas.delete(usuarioId);

  const vazio = { enviadas: 0, paradas: 0, fotosEnviadas: 0, fotosAlteradas: 0, falhaFotos: null, pull: null, naFila: 0 };
  if (!indexedDbDisponivel()) {
    return {
      ...vazio,
      falhaEnvio: { ok: false, motivo: "sem-indexeddb", mensagem: "Este navegador não oferece armazenamento local (IndexedDB)." },
    };
  }
  if (!sessaoDoUsuario(usuarioId)) return { ...vazio, falhaEnvio: SESSAO_TROCADA as FalhaPull };
  // Sem rede não há o que tentar; o evento "online" dispara a próxima (e, com o
  // app fechado, o Background Sync onde houver).
  if (semRede()) {
    const naFila = await atualizarContagem(usuarioId);
    // Operações ou só fotos guardadas (atualizarContagem acabou de contá-las).
    if (naFila > 0 || useSincronizacao.getState().fotosPendentes > 0) void pedirSincronizacaoEmSegundoPlano();
    return { ...vazio, naFila, falhaEnvio: SEM_REDE };
  }

  useSincronizacao.setState({ sincronizando: true, progresso: null });
  let resultado: ResultadoSincronizacao;
  // O envio parou por falta de rodadas com fila enviável: agenda a continuação.
  let continuar = false;
  try {
    const db = await abrirBanco(usuarioId);
    // Total do ciclo: operações a enviar e fotos aguardando.
    const [filaInicial, fotosIniciais] = await Promise.all([lerFila(db), contarFotosPendentes(db)]);
    const total = filaInicial.filter((o) => o.estado === "pendente").length + fotosIniciais;
    useSincronizacao.setState({ progresso: total > 0 ? { feitas: 0, total } : null });
    const { incompleto, ...envio } = await enviarFila(db, usuarioId);
    continuar = Boolean(incompleto);
    const fotos = envio.falhaEnvio ? { enviadas: 0, alteradas: 0, falha: null } : await enviarFotos(db, usuarioId);
    const pull = envio.falhaEnvio ? null : await puxarAlteracoes(usuarioId);
    resultado = {
      ...envio,
      fotosEnviadas: fotos.enviadas,
      fotosAlteradas: fotos.alteradas,
      falhaFotos: fotos.falha,
      pull,
      naFila: await contarFila(db),
    };
  } catch (erro) {
    resultado = { ...vazio, falhaEnvio: falha(erro) as FalhaPull };
  }

  if (sessaoDoUsuario(usuarioId)) {
    const mudou =
      resultado.enviadas + resultado.paradas + resultado.fotosEnviadas + resultado.fotosAlteradas > 0 ||
      (resultado.pull?.ok === true && resultado.pull.alterados > 0);
    const c = await abrirBanco(usuarioId)
      .then(contagens)
      .catch(() => ({}));
    useSincronizacao.setState((s) => ({
      ...c,
      sincronizando: false,
      progresso: null,
      naFila: resultado.naFila,
      // Rede ou servidor falhou com o navegador online: o servidor não está respondendo.
      servidorInacessivel: falhaTransitoria(resultado) && !semRede(),
      concluidas: mudou ? s.concluidas + 1 : s.concluidas,
    }));
  } else {
    useSincronizacao.setState({ sincronizando: false, progresso: null });
  }

  if (continuar && !falhaTransitoria(resultado) && sessaoDoUsuario(usuarioId)) {
    // Sobrou fila enviável depois das rodadas do ciclo: continua logo depois dele.
    novasTentativas.set(
      usuarioId,
      setTimeout(() => {
        novasTentativas.delete(usuarioId);
        void sincronizar(usuarioId);
      }, 0)
    );
  }
  if (!falhaTransitoria(resultado)) {
    falhasSeguidas.delete(usuarioId);
  } else if (!semRede() && sessaoDoUsuario(usuarioId)) {
    // Se o app fechar antes da nova tentativa, o Background Sync a faz.
    void pedirSincronizacaoEmSegundoPlano();
    const falhas = (falhasSeguidas.get(usuarioId) ?? 0) + 1;
    falhasSeguidas.set(usuarioId, falhas);
    novasTentativas.set(
      usuarioId,
      setTimeout(() => {
        novasTentativas.delete(usuarioId);
        void sincronizar(usuarioId);
      }, esperaDaTentativa(falhas))
    );
  }
  return resultado;
}
