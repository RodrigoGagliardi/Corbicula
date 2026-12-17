import type {
  ArquivoParametros,
  RespostaAlertas,
  AvaliacaoDetalhada,
  AvaliacaoHistorico,
  AvaliacaoInput,
  AvaliacaoLista,
  Colonia,
  ColoniaDetalhada,
  ColoniaInput,
  Especie,
  FiltrosAvaliacoes,
  FiltrosProducao,
  Foto,
  Meliponario,
  MeliponarioInput,
  ModoAplicacao,
  Parametro,
  ParametroInput,
  Producao,
  ProducaoInput,
  RespostaAuth,
  ResumoAplicacao,
  ResumoImportacao,
  ResumoImportacaoFotos,
  ResumoProducao,
  TemplateParametros,
  Usuario,
} from "../../types/api";
import type { OperacaoSync, RespostaAlteracoes, RespostaSync } from "../offline/tipos";
import { api, baixarArquivo, baixarPorLink, TIMEOUT_LONGO_MS } from "./client";

// Restaurar backup: acima do pior caso do servidor (ver exportacaoApi.restaurarBackup).
export const TIMEOUT_RESTAURAR_MS = 300_000;
// Restaurar fotos: o zip pode ter gigabytes (até 4 GB) e sobe inteiro antes de
// o servidor responder.
export const TIMEOUT_RESTAURAR_FOTOS_MS = 30 * 60_000;

// O POST /alertas/resolvidos/lote aceita até 1000 chaves por requisição.
export const LOTE_ALERTAS = 1000;

// Query string só com os filtros preenchidos.
const consulta = (filtros: object) => {
  const qs = new URLSearchParams(
    Object.entries(filtros).filter(([, v]) => v !== undefined && v !== "") as [string, string][]
  ).toString();
  return qs ? `?${qs}` : "";
};

export const authApi = {
  entrar: (email: string, password: string) => api.post<RespostaAuth>("/auth/login", { email, password }),
  cadastrar: (dados: { name: string; email: string; password: string; meliponario?: { nome: string } }) =>
    api.post<RespostaAuth>("/auth/register", dados),
  eu: () => api.get<Usuario>("/users/me"),
};

export const usuariosApi = {
  atualizarPerfil: (dados: { name?: string; email?: string }) => api.patch<Usuario>("/users/me", dados),
  // PUT: cria o meliponário na primeira vez, atualiza depois (relação 1:1).
  salvarMeliponario: (dados: MeliponarioInput) => api.put<Meliponario>("/users/me/meliponario", dados),
  alterarSenha: (senhaAtual: string, novaSenha: string) => api.put<void>("/users/me/senha", { senhaAtual, novaSenha }),
  // Apaga a conta e todos os dados (LGPD). Senha errada → 400.
  excluirConta: (senha: string) => api.delete("/users/me", { senha }),
};

export const especiesApi = {
  listar: () => api.get<Especie[]>("/especies"),
};

export const coloniasApi = {
  listar: () => api.get<Colonia[]>("/colonias"),
  buscar: (id: string) => api.get<ColoniaDetalhada>(`/colonias/${id}`),
  criar: (dados: ColoniaInput) => api.post<ColoniaDetalhada>("/colonias", dados),
  atualizar: (id: string, dados: Partial<ColoniaInput>) => api.patch<ColoniaDetalhada>(`/colonias/${id}`, dados),
  excluir: (id: string) => api.delete(`/colonias/${id}`),
};

export const avaliacoesApi = {
  historico: (filtros: FiltrosAvaliacoes = {}) => api.get<AvaliacaoHistorico[]>(`/avaliacoes${consulta(filtros)}`),
  listar: (coloniaId: string) => api.get<AvaliacaoLista[]>(`/colonias/${coloniaId}/avaliacoes`),
  buscar: (coloniaId: string, id: string) =>
    api.get<AvaliacaoDetalhada>(`/colonias/${coloniaId}/avaliacoes/${id}`),
  criar: (coloniaId: string, dados: AvaliacaoInput) =>
    api.post<AvaliacaoDetalhada>(`/colonias/${coloniaId}/avaliacoes`, dados),
  // Só nos primeiros 7 dias após o registro (o servidor responde 409 depois).
  atualizar: (coloniaId: string, id: string, dados: Partial<AvaliacaoInput>) =>
    api.patch<AvaliacaoDetalhada>(`/colonias/${coloniaId}/avaliacoes/${id}`, dados),
  excluir: (coloniaId: string, id: string) => api.delete(`/colonias/${coloniaId}/avaliacoes/${id}`),
};

export const parametrosApi = {
  listar: () => api.get<Parametro[]>("/parametros"),
  criar: (dados: ParametroInput) => api.post<Parametro>("/parametros", dados),
  atualizar: (id: string, dados: Partial<ParametroInput>) => api.patch<Parametro>(`/parametros/${id}`, dados),
  excluir: (id: string) => api.delete(`/parametros/${id}`),
  templates: () => api.get<TemplateParametros[]>("/parametros/templates"),
  aplicarTemplate: (id: string, modo: ModoAplicacao) =>
    api.post<ResumoAplicacao>(`/parametros/templates/${id}/aplicar`, { modo }),
  importar: (dados: ArquivoParametros, modo: ModoAplicacao) =>
    api.post<ResumoAplicacao>("/parametros/importar", { modo, dados }),
  exportar: () => baixarArquivo("/parametros/exportar", "corbicula-parametros.json"),
};

export const alertasApi = {
  listar: (filtros: { diasSemInspecao: number; incluirResolvidos?: boolean }) =>
    api.get<RespostaAlertas>(
      `/alertas?diasSemInspecao=${filtros.diasSemInspecao}${filtros.incluirResolvidos ? "&incluirResolvidos=true" : ""}`
    ),
  resolver: (chave: string) => api.post<void>("/alertas/resolvidos", { chave }),
  // Vários de uma vez (Resolver todos): blocos de até 1000 chaves, o limite do servidor.
  resolverVarios: async (chaves: string[]) => {
    for (let i = 0; i < chaves.length; i += LOTE_ALERTAS) {
      await api.post<void>("/alertas/resolvidos/lote", { chaves: chaves.slice(i, i + LOTE_ALERTAS) });
    }
  },
  reabrir: (chave: string) => api.delete("/alertas/resolvidos", { chave }),
};

export const fotosApi = {
  listar: (filtro: { coloniaId?: string; avaliacaoId?: string; producaoId?: string }) => {
    const qs = new URLSearchParams(filtro as Record<string, string>).toString();
    return api.get<Foto[]>(`/fotos?${qs}`);
  },
  // `id` gerado no aparelho, o mesmo em todas as tentativas: o reenvio de uma foto
  // que o servidor já gravou volta 200 com ela, sem duplicar (201 = foto nova).
  enviar: (arquivo: Blob, vinculo: Record<string, string>, id: string, legenda?: string) => {
    const form = new FormData();
    form.append("id", id);
    for (const [k, v] of Object.entries(vinculo)) form.append(k, v);
    if (legenda) form.append("legenda", legenda);
    form.append("arquivo", arquivo, "foto.jpg");
    return api.post<Foto>("/fotos", form, { timeoutMs: TIMEOUT_LONGO_MS });
  },
};

export const producoesApi = {
  listar: (filtros: FiltrosProducao = {}) => api.get<Producao[]>(`/producoes${consulta(filtros)}`),
  resumo: (filtros: FiltrosProducao = {}) => api.get<ResumoProducao>(`/producoes/resumo${consulta(filtros)}`),
  buscar: (id: string) => api.get<Producao>(`/producoes/${id}`),
  criar: (dados: ProducaoInput) => api.post<Producao>("/producoes", dados),
  atualizar: (id: string, dados: Partial<Omit<ProducaoInput, "coloniaId">>) => api.patch<Producao>(`/producoes/${id}`, dados),
  excluir: (id: string) => api.delete(`/producoes/${id}`),
};

export const syncApi = {
  // Pull incremental: sem `desde`, carga completa. Use `servidorEm` da resposta como próximo `desde`.
  alteracoes: (desde?: string) =>
    api.get<RespostaAlteracoes>(`/sync/alteracoes${consulta({ desde })}`, { timeoutMs: TIMEOUT_LONGO_MS }),
  // Push da fila: até 500 operações; cada uma volta com aplicado/duplicado/conflito/erro.
  enviar: (operacoes: OperacaoSync[]) => api.post<RespostaSync>("/sync", { operacoes }, { timeoutMs: TIMEOUT_LONGO_MS }),
};

// Downloads por link de uso único (baixarPorLink): o navegador grava o arquivo
// direto no disco, numa aba nova, sem passar pela memória do app.
export const exportacaoApi = {
  colonias: (formato: "csv" | "json" = "csv") =>
    baixarPorLink(`/exportacao/colonias?formato=${formato}`),
  // Todos os dados do usuário em um JSON (sem os arquivos de fotos, só as URLs).
  backup: () => baixarPorLink("/exportacao/backup"),
  // As imagens de todas as fotos já enviadas ao servidor, uma pasta por colônia,
  // com o índice fotos.json (413 acima dos limites do formato zip, mostrado na aba do download).
  fotos: () => baixarPorLink("/exportacao/fotos"),
  // Restaura o backup (o próprio arquivo lido) numa conta sem colônias, avaliações
  // nem colheitas. Prazo bem acima do pior caso do servidor (envio de até 50 MB,
  // validação, espera e transação de até 120 s).
  restaurarBackup: (backup: object) =>
    api.post<ResumoImportacao>("/exportacao/backup/importar", backup, { timeoutMs: TIMEOUT_RESTAURAR_MS }),
  // Restaura as imagens do zip de `fotos` numa conta sem fotos (em geral, depois
  // de restaurar o backup): cada foto volta ao registro com os mesmos dados.
  restaurarFotos: (zip: Blob, nome = "fotos.zip") => {
    const form = new FormData();
    form.append("arquivo", zip, nome);
    return api.post<ResumoImportacaoFotos>("/exportacao/fotos/importar", form, { timeoutMs: TIMEOUT_RESTAURAR_FOTOS_MS });
  },
  // A exportação aceita colônia, status e período (não o filtro por parâmetro).
  avaliacoes: ({ parametroId: _p, classificacao: _c, ...filtros }: FiltrosAvaliacoes, formato: "csv" | "json" = "csv") =>
    baixarPorLink(`/exportacao/avaliacoes${consulta({ ...filtros, formato })}`),
  producoes: (filtros: FiltrosProducao, formato: "csv" | "json" = "csv") =>
    baixarPorLink(`/exportacao/producoes${consulta({ ...filtros, formato })}`),
};
