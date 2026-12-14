// Restaurar backup (tela 34): leitura do arquivo escolhido, prévia das contagens
// e o motivo de o botão estar desabilitado. A validação completa (formato e
// relações entre os registros) é a do servidor
// (app/backend/src/modules/exportacao/exportacao.importar.ts); aqui só o
// essencial para uma mensagem clara antes de enviar.

// Mesmo limite do servidor (bodyLimit da rota).
export const LIMITE_BACKUP_BYTES = 50 * 1024 * 1024;

export const MSG_NAO_E_BACKUP = "Este arquivo não é um backup do Corbicula.";

// Restaurar fotos: o mesmo limite do servidor (um zip sem ZIP64 não passa de 4 GB).
export const LIMITE_ZIP_FOTOS_BYTES = 4 * 1024 ** 3;

export interface PreviaBackup {
  exportadoEm: string | null;
  meliponario: string | null;
  colonias: number;
  avaliacoes: number;
  producoes: number;
  historicoStatus: number;
  parametros: number;
  protocolos: number;
  fotos: number;
}

export type LeituraBackup = { dados: object; previa: PreviaBackup } | { erro: string };

const COLECOES = ["parametros", "colonias", "avaliacoes", "producoes", "fotos", "historicoStatus", "protocolos"] as const;

export function lerArquivoBackup(texto: string): LeituraBackup {
  let dados: unknown;
  try {
    dados = JSON.parse(texto);
  } catch {
    return { erro: MSG_NAO_E_BACKUP };
  }
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return { erro: MSG_NAO_E_BACKUP };
  const d = dados as Record<string, unknown>;
  const meta = d["metadados"] as { fonte?: unknown; recurso?: unknown; exportadoEm?: unknown } | null | undefined;
  if (!meta || typeof meta !== "object" || meta.fonte !== "Corbicula" || meta.recurso !== "backup") {
    return { erro: MSG_NAO_E_BACKUP };
  }
  // Backups antigos podem não ter as coleções mais novas (histórico, protocolos).
  const tamanho = (chave: (typeof COLECOES)[number]) => {
    const lista = d[chave];
    return Array.isArray(lista) ? lista.length : 0;
  };
  const invalida = COLECOES.find((c) => d[c] !== undefined && !Array.isArray(d[c]));
  if (invalida) return { erro: `O backup está corrompido: "${invalida}" não é uma lista.` };

  const usuario = d["usuario"] as { meliponario?: { nome?: unknown } | null } | null | undefined;
  const nomeMeliponario = usuario?.meliponario?.nome;
  return {
    dados: d,
    previa: {
      exportadoEm: typeof meta.exportadoEm === "string" ? meta.exportadoEm : null,
      meliponario: typeof nomeMeliponario === "string" ? nomeMeliponario : null,
      colonias: tamanho("colonias"),
      avaliacoes: tamanho("avaliacoes"),
      producoes: tamanho("producoes"),
      historicoStatus: tamanho("historicoStatus"),
      parametros: tamanho("parametros"),
      protocolos: tamanho("protocolos"),
      fotos: tamanho("fotos"),
    },
  };
}

// Só online e com o aparelho em dia: uma mudança local ainda não enviada
// chegaria depois na conta restaurada (ou travaria numa decisão).
export function motivoBloqueioRestaurar(estado: {
  online: boolean;
  naFila: number;
  fotosPendentes: number;
  fotosParadas: number;
}): string | null {
  if (!estado.online) return "Sem conexão: restaurar um backup exige conexão.";
  if (estado.naFila + estado.fotosPendentes + estado.fotosParadas > 0) {
    return "Há mudanças deste aparelho ainda não enviadas ao servidor. Sincronize (ou resolva as pendências) antes de restaurar.";
  }
  return null;
}

// "1 colônia", "3 colônias".
export const contar = (n: number, singular: string, plural: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? singular : plural}`;
