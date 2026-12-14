import { z } from "zod";
import {
  CODIGOS_MOTIVO_ACAO,
  CODIGOS_MOTIVO_INSPECAO,
  CODIGOS_MOTIVO_STATUS,
  FONTES_CLIMA,
  type FonteClima,
} from "../../shared/vocabularios";
import { CLASSIFICACOES, CONDICOES_CLIMATICAS, STATUS_AVALIACAO } from "../avaliacoes/avaliacoes.types";
import { ORIGENS, STATUS_COLONIA, TIPOS_CAIXA } from "../colonias/colonias.types";
import { TIPOS_PRODUTO, UNIDADES } from "../producoes/producoes.types";

export const FORMATOS = ["csv", "json"] as const;

const formato = z.enum(FORMATOS, { message: "Formato deve ser: csv ou json" }).default("csv");

export const exportarColoniasSchema = z.object({
  formato,
  status: z.enum(STATUS_COLONIA).optional(),
});

export const exportarAvaliacoesSchema = z.object({
  formato,
  coloniaId: z.uuid().optional(),
  status: z.enum(STATUS_AVALIACAO).optional(),
  desde: z.coerce.date().optional(),
  ate: z.coerce.date().optional(),
});

export const exportarProducoesSchema = z.object({
  formato,
  coloniaId: z.uuid().optional(),
  tipoProduto: z.enum(TIPOS_PRODUTO).optional(),
  desde: z.coerce.date().optional(),
  ate: z.coerce.date().optional(),
});

// desde/ate filtram pela data percebida da mudança de status.
export const exportarHistoricoStatusSchema = z.object({
  formato,
  coloniaId: z.uuid().optional(),
  desde: z.coerce.date().optional(),
  ate: z.coerce.date().optional(),
});

export type Formato = (typeof FORMATOS)[number];
// Filtros sem o campo `formato` (consumido na rota).
export type ExportarColoniasInput = Omit<z.infer<typeof exportarColoniasSchema>, "formato">;
export type ExportarAvaliacoesInput = Omit<z.infer<typeof exportarAvaliacoesSchema>, "formato">;
export type ExportarProducoesInput = Omit<z.infer<typeof exportarProducoesSchema>, "formato">;
export type ExportarHistoricoStatusInput = Omit<z.infer<typeof exportarHistoricoStatusSchema>, "formato">;

// ─── Restaurar backup (POST /exportacao/backup/importar) ─────────────────────
// Formato de GET /exportacao/backup: linhas do banco com ids, datas em ISO 8601
// e os campos JSON já em objeto. Os ids só ligam os registros do próprio
// arquivo (a importação gera ids novos). Campos que backups antigos não tinham
// (contexto, protocolo, status) são opcionais; chaves desconhecidas são
// ignoradas. As relações entre os registros são conferidas em
// exportacao.importar.ts.

// Conferido antes do schema: arquivo de outro tipo recebe esta mensagem.
export const MSG_NAO_E_BACKUP = "Este arquivo não é um backup do Corbicula.";

const INT4_MAX = 2_147_483_647;
const id = z.string().min(1, "Id obrigatório");
const data = z.iso.datetime({ offset: true, error: "Data inválida (use ISO 8601)" }).transform((s) => new Date(s));
const texto = z.string().nullish();
const inteiro = z.number().int().min(-INT4_MAX).max(INT4_MAX);
const numero = z.number();
const especieRef = z.object({ codigo: z.string().min(1) });
const CODIGOS_FONTE_CLIMA = Object.keys(FONTES_CLIMA) as [FonteClima, ...FonteClima[]];

const criteriosBackup = {
  criterioBom: z.string().min(1),
  criterioMedio: z.string().min(1),
  criterioRuim: z.string().min(1),
};

const meliponarioBackupSchema = z.object({
  nome: z.string().min(1),
  endereco: texto,
  cidade: texto,
  estado: texto,
  latitude: numero.nullish(),
  longitude: numero.nullish(),
  bioma: texto,
  areaTotal: numero.nullish(),
  createdAt: data.optional(),
});

const parametroBackupSchema = z.object({
  id,
  nome: z.string().trim().min(1),
  ordem: inteiro.default(0),
  ...criteriosBackup,
  ativo: z.boolean().default(true),
  createdAt: data.optional(),
  criteriosEspecie: z
    .array(z.object({ ...criteriosBackup, especie: especieRef, createdAt: data.optional() }))
    .default([]),
});

const coloniaBackupSchema = z.object({
  id,
  codigo: z.string().min(1),
  dataEntrada: data,
  origem: z.enum(ORIGENS),
  tipoCaixa: z.enum(TIPOS_CAIXA),
  dimensoesCaixa: z
    .object({ altura: numero.optional(), largura: numero.optional(), profundidade: numero.optional() })
    .nullish(),
  localizacao: texto,
  latitude: numero.nullish(),
  longitude: numero.nullish(),
  observacoes: texto,
  status: z.enum(STATUS_COLONIA).default("ativa"),
  statusDesde: data.nullish(),
  motivoStatus: z.enum(CODIGOS_MOTIVO_STATUS).nullish(),
  motivoStatusDetalhe: texto,
  frequenciaInspecaoDias: inteiro.nullish(),
  especie: especieRef.nullish(),
  coloniaMaeId: id.nullish(),
  coloniaDoadoraCampeirasId: id.nullish(),
  createdAt: data.optional(),
});

const avaliacaoBackupSchema = z.object({
  id,
  coloniaId: id,
  protocoloId: id.nullish(),
  dataAvaliacao: data,
  duracaoMinutos: inteiro.nullish(),
  temperatura: numero.nullish(),
  umidade: numero.nullish(),
  condicaoClimatica: z.enum(CONDICOES_CLIMATICAS).nullish(),
  observacoesGerais: texto,
  acoesTomadas: z.array(z.string()).nullish(),
  motivoInspecao: z.enum(CODIGOS_MOTIVO_INSPECAO).nullish(),
  motivoInspecaoDetalhe: texto,
  motivosAcoes: z.record(z.string(), z.enum(CODIGOS_MOTIVO_ACAO)).nullish(),
  climaFonte: z.enum(CODIGOS_FONTE_CLIMA).nullish(),
  scoreGeral: z.number().int().min(0).max(100),
  statusGeral: z.enum(STATUS_AVALIACAO),
  createdAt: data.optional(),
  parametros: z.array(
    z.object({
      parametroId: id,
      classificacao: z.enum(CLASSIFICACOES),
      valorNumerico: inteiro.nullish(),
      observacoes: texto,
      createdAt: data.optional(),
    })
  ),
});

const producaoBackupSchema = z.object({
  id,
  coloniaId: id,
  dataColheita: data,
  tipoProduto: z.enum(TIPOS_PRODUTO),
  quantidade: numero,
  unidade: z.enum(UNIDADES),
  caracteristicas: z
    .object({ cor: z.string().optional(), aroma: z.string().optional(), sabor: z.string().optional() })
    .nullish(),
  observacoes: texto,
  createdAt: data.optional(),
});

const historicoBackupSchema = z.object({
  id,
  coloniaId: id,
  statusAnterior: z.enum(STATUS_COLONIA).nullish(),
  statusNovo: z.enum(STATUS_COLONIA),
  dataPercebida: data,
  motivo: z.enum(CODIGOS_MOTIVO_STATUS).nullish(),
  motivoDetalhe: texto,
  createdAt: data.optional(),
  // Mantido: atualizado_em ≠ registrado_em indica uma entrada corrigida.
  updatedAt: data.optional(),
});

const protocoloBackupSchema = z.object({
  id,
  hash: z.string().min(1),
  conteudo: z.record(z.string(), z.unknown()),
  templateCodigo: texto,
  templateVersao: inteiro.nullish(),
  createdAt: data.optional(),
});

export const backupSchema = z.object({
  usuario: z.object({ meliponario: meliponarioBackupSchema.nullish() }).nullish(),
  parametros: z.array(parametroBackupSchema).default([]),
  colonias: z.array(coloniaBackupSchema).default([]),
  avaliacoes: z.array(avaliacaoBackupSchema).default([]),
  producoes: z.array(producaoBackupSchema).default([]),
  // Fotos não são importadas (os arquivos de imagem não estão no JSON): só contadas.
  fotos: z.array(z.unknown()).default([]),
  historicoStatus: z.array(historicoBackupSchema).default([]),
  protocolos: z.array(protocoloBackupSchema).default([]),
});

export type Backup = z.infer<typeof backupSchema>;
