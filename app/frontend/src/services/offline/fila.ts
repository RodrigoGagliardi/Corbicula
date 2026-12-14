import { camposDoAparelho, juntar } from "./juncao";
import { linhaDoServidor } from "./linhaLocal";
import type {
  AcaoOperacao,
  FotoPendente,
  LinhaLocal,
  OperacaoFila,
  OperacaoSync,
  ResultadoOperacaoSync,
  TipoOperacao,
} from "./tipos";

// Regras da fila de operações offline (funções puras, sem IndexedDB).
// Ciclo de uma operação em _bmad-output/specs/spec-pwa-offline/fluxo-sincronizacao.md.

// O POST /sync aceita até 500 operações por lote.
export const MAX_LOTE = 500;
// E um corpo de até 1 MiB (limite padrão do Fastify): o lote para em ~800 KB de
// JSON das operações, com folga para o envelope.
export const MAX_BYTES_LOTE = 800_000;

const codificador = new TextEncoder();
// Bytes da operação no corpo do POST /sync (JSON em UTF-8).
export const tamanhoDoEnvio = (op: OperacaoFila): number => codificador.encode(JSON.stringify(paraEnvio(op))).length;

const texto = (v: unknown): v is string => typeof v === "string" && v.length > 0;

// Colônias que uma escrita referencia além da própria entidade: a colônia da
// avaliação/colheita e, numa colônia, a mãe e a doadora de campeiras.
export function relacionadasDe(tipo: TipoOperacao, dados: Record<string, unknown>, coloniaId?: string): string[] {
  const ids =
    tipo === "colonia" ? [dados.coloniaMaeId, dados.coloniaDoadoraCampeirasId] : [coloniaId ?? dados.coloniaId];
  return [...new Set(ids.filter(texto))];
}

// Há operação na fila (em qualquer estado) ligada a alguma destas entidades, nos
// dois sentidos: a operação é de uma delas, ou referencia uma delas (ex.: excluir
// online uma colônia cuja avaliação ainda está na fila)? Nesse caso a escrita
// nova também vai para a fila, depois delas.
export const temPendenciaRelacionada = (fila: readonly OperacaoFila[], ids: readonly string[]) =>
  fila.some((op) => ids.includes(op.entidadeId) || op.relacionadas.some((id) => ids.includes(id)));

// Só a primeira operação de uma entidade na fila leva a versão editada
// (`baseUpdatedAt`). As seguintes vão sem: levar a mesma base faria a segunda
// entrar em conflito com a primeira, aplicada antes no servidor. Se a primeira
// parar (conflito ou erro), as seguintes ficam bloqueadas (`proximoLote`).
export function baseParaUpdate(fila: readonly OperacaoFila[], entidadeId: string, updatedAt: string | undefined) {
  return fila.some((op) => op.entidadeId === entidadeId) ? undefined : updatedAt;
}

export interface NovaOperacao {
  id: string;
  tipo: TipoOperacao;
  operacao: AcaoOperacao;
  entidadeId: string;
  coloniaId?: string;
  dados: Record<string, unknown>;
  criadoEm: string;
  // `updatedAt` da versão que o usuário editou (só update).
  updatedAtEditado?: string;
  // Linha local antes do update.
  base?: LinhaLocal;
}

// Operação pronta para gravar (sem a `ordem`, dada pelo banco na gravação).
export function montarOperacao(fila: readonly OperacaoFila[], nova: NovaOperacao): Omit<OperacaoFila, "ordem"> {
  const baseUpdatedAt =
    nova.operacao === "update" ? baseParaUpdate(fila, nova.entidadeId, nova.updatedAtEditado) : undefined;
  return {
    id: nova.id,
    tipo: nova.tipo,
    operacao: nova.operacao,
    entidadeId: nova.entidadeId,
    ...(nova.coloniaId && { coloniaId: nova.coloniaId }),
    // Update: só o que mudou em relação à linha anterior. Os formulários mandam
    // todos os campos; numa edição encadeada (sem baseUpdatedAt) os não alterados
    // desfariam, sem checagem, o que outro aparelho mudou.
    dados: nova.operacao === "update" && nova.base ? camposDoAparelho({ dados: nova.dados, base: nova.base }) : nova.dados,
    ...(baseUpdatedAt && { baseUpdatedAt }),
    criadoEm: nova.criadoEm,
    estado: "pendente",
    tentativas: 0,
    relacionadas: relacionadasDe(nova.tipo, nova.dados, nova.coloniaId),
    ...(nova.operacao === "update" && nova.base && { base: nova.base }),
  };
}

const porOrdem = (fila: readonly OperacaoFila[]) => [...fila].sort((a, b) => a.ordem - b.ordem);

// Próximas operações a enviar, na ordem em que foram feitas.
//  - Uma operação parada (conflito/erro) bloqueia as seguintes da mesma entidade
//    e as que referenciam essa entidade (ex.: avaliação de uma colônia cujo create
//    foi recusado); uma operação bloqueada bloqueia, por sua vez, as que dependem dela.
//  - O lote termina antes de uma operação que referencia uma entidade criada no
//    próprio lote: ela só vai depois que o servidor responder ao create (se ele for
//    recusado, a dependente fica bloqueada em vez de voltar como "não encontrada").
//  - No máximo `max` operações e `maxBytes` de JSON (limites do servidor).
export function proximoLote(fila: readonly OperacaoFila[], max = MAX_LOTE, maxBytes = MAX_BYTES_LOTE): OperacaoFila[] {
  const bloqueadas = new Set<string>();
  const criadasNoLote = new Set<string>();
  const lote: OperacaoFila[] = [];
  let bytes = 0;
  for (const op of porOrdem(fila)) {
    if (lote.length >= max) break;
    const chaves = [op.entidadeId, ...op.relacionadas];
    if (op.estado !== "pendente" || chaves.some((id) => bloqueadas.has(id))) {
      bloqueadas.add(op.entidadeId);
      continue;
    }
    if (op.relacionadas.some((id) => criadasNoLote.has(id))) break;
    // O lote para antes de passar do limite de tamanho, mas leva sempre ao menos
    // uma operação (se ela sozinha passar do limite, o servidor a recusa e ela é isolada).
    const tamanho = tamanhoDoEnvio(op);
    if (lote.length > 0 && bytes + tamanho > maxBytes) break;
    bytes += tamanho;
    lote.push(op);
    if (op.operacao === "create") criadasNoLote.add(op.entidadeId);
  }
  return lote;
}

// Entidades que nenhum envio alcança até o usuário decidir: as das operações
// paradas e, em cadeia, as que dependem delas (mesma regra de `proximoLote`).
export function entidadesBloqueadas(fila: readonly OperacaoFila[]): Set<string> {
  const bloqueadas = new Set<string>();
  for (const op of porOrdem(fila)) {
    if (op.estado !== "pendente" || [op.entidadeId, ...op.relacionadas].some((id) => bloqueadas.has(id))) bloqueadas.add(op.entidadeId);
  }
  return bloqueadas;
}

// Situação de uma foto guardada no aparelho:
//  - recusada: o servidor recusou o arquivo (estado "erro"); espera o usuário;
//  - presa: o registro dela ainda vai ser criado por uma operação bloqueada atrás
//    de uma decisão; nenhum envio a alcança até o usuário decidir;
//  - aguardando: sobe na próxima sincronização.
export type SituacaoFoto = "aguardando" | "presa" | "recusada";

export function situacaoDaFoto(
  foto: Pick<FotoPendente, "estado" | "entidadeId">,
  fila: readonly OperacaoFila[],
  bloqueadas: ReadonlySet<string> = entidadesBloqueadas(fila)
): SituacaoFoto {
  if (foto.estado === "erro") return "recusada";
  const criadaNaFila = fila.some((op) => op.entidadeId === foto.entidadeId && op.operacao === "create");
  return criadaNaFila && bloqueadas.has(foto.entidadeId) ? "presa" : "aguardando";
}

// Formato do POST /sync (sem os campos de controle local).
export function paraEnvio(op: OperacaoFila): OperacaoSync {
  return {
    id: op.id,
    tipo: op.tipo,
    operacao: op.operacao,
    entidadeId: op.entidadeId,
    ...(op.coloniaId && { coloniaId: op.coloniaId }),
    dados: op.dados,
    ...(op.baseUpdatedAt && { baseUpdatedAt: op.baseUpdatedAt }),
    criadoEm: op.criadoEm,
  };
}

// Esperas entre tentativas depois de falhas transitórias seguidas (rede, timeout,
// 5xx, erro retentável). Usadas pelo ciclo (sincronizacao.ts) e pelo contador de
// falhas do servidor de cada operação.
export const ESPERAS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
export const esperaDaTentativa = (falhasSeguidas: number) =>
  ESPERAS_MS[Math.min(Math.max(falhasSeguidas, 1), ESPERAS_MS.length) - 1]!;

// Erros inesperados do servidor que uma operação aguenta antes de parar como
// "erro" (decisão do usuário): um bug não prende dados para sempre sem aviso.
// Contados no máximo um por degrau de ESPERAS_MS: o 5º leva uns 4 minutos.
export const MAX_FALHAS_SERVIDOR = 5;
// Parada pelas MAX_FALHAS_SERVIDOR falhas, não por uma recusa: reenviar sem mudar
// nada pode dar certo depois de o servidor ser corrigido ("Tentar de novo", tela 35).
// Conflitos ficam de fora pelo estado; recusas, porque a operação para na falha
// que chega ao limite e não é reenviada antes de uma decisão.
export const paradaPorFalhaDoServidor = (op: OperacaoFila) =>
  op.estado === "erro" && (op.falhasServidor ?? 0) >= MAX_FALHAS_SERVIDOR;
export const MENSAGEM_FALHAS_SERVIDOR = `O servidor falhou ${MAX_FALHAS_SERVIDOR} vezes ao aplicar esta mudança (erro interno do servidor).`;

export interface MudancasFila {
  remover: string[];
  atualizar: OperacaoFila[];
}

// Resultado do servidor → mudanças na fila. `aplicado` e `duplicado` saem.
// `conflito` passa pela junção por campos (juncao.ts):
//  - campos distintos → volta a `pendente` só com o que mudou no aparelho, sobre a
//    versão do servidor (reenviada na rodada seguinte do mesmo ciclo);
//  - o servidor já tem os valores → sai da fila;
//  - mesmo campo com valores diferentes → para, esperando decisão (`conflitos`).
// `erro` para com a mensagem. Operação sem resultado na resposta continua pendente.
// `erro` com `retentavel` (falha inesperada do servidor) continua `pendente` e
// soma 1 em `falhasServidor` se já passou a espera do degrau desde a última
// contada (`falhaServidorEm`, `agora` em ms); na MAX_FALHAS_SERVIDOR-ésima para
// como `erro`. As seguintes do lote que dependem dela (mesma entidade ou `relacionadas`, em
// cadeia) e não foram aplicadas ficam como estavam: a recusa delas (ex.: "não
// encontrado" porque o create falhou) é efeito da falha, não delas.
export function aplicarResultados(
  lote: readonly OperacaoFila[],
  resultados: readonly ResultadoOperacaoSync[],
  agora: number = Date.now()
): MudancasFila {
  const porId = new Map(resultados.map((r) => [r.id, r]));
  const mudancas: MudancasFila = { remover: [], atualizar: [] };
  // Entidades atrás de um erro retentável deste lote.
  const retidas = new Set<string>();
  for (const op of lote) {
    const r = porId.get(op.id);
    if (!r) continue;
    if (r.status === "aplicado" || r.status === "duplicado") {
      mudancas.remover.push(op.id);
      continue;
    }
    if ([op.entidadeId, ...op.relacionadas].some((id) => retidas.has(id))) {
      retidas.add(op.entidadeId);
      continue;
    }
    if (r.status === "conflito" && r.servidor) {
      const juncao = juntar({ ...op, servidor: r.servidor });
      if (juncao.tipo === "resolvida") {
        mudancas.remover.push(op.id);
        continue;
      }
      if (juncao.tipo === "juntada") {
        const { servidor: _s, conflitos: _c, ultimoErro: _e, ...resto } = op;
        mudancas.atualizar.push({
          ...resto,
          estado: "pendente",
          dados: juncao.dados,
          baseUpdatedAt: juncao.baseUpdatedAt,
          base: linhaDoServidor(op.tipo, r.servidor),
          tentativas: op.tentativas + 1,
        });
        continue;
      }
      mudancas.atualizar.push({
        ...op,
        estado: "conflito",
        tentativas: op.tentativas + 1,
        ultimoErro: r.erro ?? "Conflito com a versão do servidor.",
        servidor: r.servidor,
        conflitos: juncao.campos,
      });
      continue;
    }
    if (r.status === "erro" && r.retentavel) {
      retidas.add(op.entidadeId);
      // Conta no máximo uma falha por degrau da espera crescente: ciclos seguidos
      // (escritas, aba visível, botão) numa instabilidade curta não esgotam as tentativas.
      const anteriores = op.falhasServidor ?? 0;
      const decorrido = agora - Date.parse(op.falhaServidorEm ?? "");
      const conta = anteriores === 0 || !(decorrido >= 0 && decorrido < esperaDaTentativa(anteriores));
      const falhasServidor = conta ? anteriores + 1 : anteriores;
      const falhaServidorEm = conta ? new Date(agora).toISOString() : op.falhaServidorEm;
      const { ultimoErro: _e, ...resto } = op;
      const base = { ...resto, tentativas: op.tentativas + 1, falhasServidor, falhaServidorEm };
      mudancas.atualizar.push(
        falhasServidor < MAX_FALHAS_SERVIDOR
          ? { ...base, estado: "pendente" }
          : { ...base, estado: "erro", ultimoErro: MENSAGEM_FALHAS_SERVIDOR }
      );
      continue;
    }
    mudancas.atualizar.push({
      ...op,
      estado: r.status,
      tentativas: op.tentativas + 1,
      ultimoErro: r.erro ?? (r.status === "conflito" ? "Conflito com a versão do servidor." : "Recusada pelo servidor."),
      ...(r.status === "conflito" && { servidor: r.servidor }),
    });
  }
  return mudancas;
}
