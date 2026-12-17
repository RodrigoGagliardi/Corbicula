import type { FastifyPluginAsync } from "fastify/types/plugin";
import type { FastifyReply } from "fastify/types/reply";
import { erroRequisicao } from "../../shared/errors";
import { authenticate } from "../../shared/middleware/authenticate";
import { gerarCsv, type LinhaCsv } from "./csv";
import { importarBackup } from "./exportacao.importar";
import {
  autenticarPorLink,
  CAMINHOS_LINK,
  criarLinkDownload,
  querAutenticarPorLink,
  VALIDADE_LINK_S,
} from "./exportacao.link";
import { conferirContaSemFotos, importarFotosZip, LIMITES_IMPORTAR_FOTOS } from "./exportacao.importarFotos";
import {
  COLUNAS_AVALIACOES,
  COLUNAS_COLONIAS,
  COLUNAS_HISTORICO_STATUS,
  COLUNAS_PRODUCOES,
  exportacaoService,
  metadados,
} from "./exportacao.service";
import {
  exportarAvaliacoesSchema,
  exportarColoniasSchema,
  exportarHistoricoStatusSchema,
  exportarProducoesSchema,
  type Formato,
} from "./exportacao.types";

const hoje = () => new Date().toISOString().slice(0, 10);

// Tamanho máximo do backup enviado para restaurar (o padrão do Fastify é 1 MiB).
export const LIMITE_BACKUP_BYTES = 50 * 1024 * 1024;

// CSV: apenas os dados (o dicionário de dados está em docs/exportacao.md).
// JSON: { metadados, dados } — metadados incluem filtros e metodologia.
function enviar(
  reply: FastifyReply,
  recurso: string,
  formato: Formato,
  colunas: readonly string[],
  linhas: LinhaCsv[],
  filtros: object
) {
  const arquivo = `corbicula_${recurso}_${hoje()}.${formato}`;
  reply.header("Content-Disposition", `attachment; filename="${arquivo}"`);

  if (formato === "csv") {
    return reply.type("text/csv; charset=utf-8").send(gerarCsv(colunas, linhas));
  }
  return reply
    .type("application/json; charset=utf-8")
    .send({ metadados: metadados(recurso, filtros, linhas.length), dados: linhas });
}

export const exportacaoRoutes: FastifyPluginAsync = async (app) => {
  // Bearer em todas as rotas; nos GET de exportação listados em exportacao.link.ts,
  // também o link de uso único (?download=<token>), pedido em POST /exportacao/link.
  app.addHook("preHandler", async (request, reply) => {
    if (querAutenticarPorLink(request)) return autenticarPorLink(request);
    return authenticate(request, reply);
  });

  app.post("/link", {
    // O body declarado é para o Swagger; quem valida é o Zod (pedidoLinkSchema),
    // com a mesma mensagem de caminho recusado.
    attachValidation: true,
    schema: {
      tags: ["exportacao"],
      summary: "Pede um link de download de uso único para uma exportação",
      body: {
        type: "object",
        required: ["caminho"],
        properties: { caminho: { type: "string" } },
      },
      description:
        `Body: { caminho } = um destes GET (${CAMINHOS_LINK.join(", ")}) com a consulta exata, ` +
        "ex.: /exportacao/avaliacoes?formato=csv. Devolve { url, expiraEm }, " +
        `url = caminho + download=<token>: baixa sem o cabeçalho Authorization, uma vez só, por ${VALIDADE_LINK_S} s ` +
        "e só com o mesmo caminho e consulta (senão, 401 em text/plain). O navegador grava o arquivo direto no disco. " +
        "Caminho fora da lista: 400.",
    },
  }, async (request) => criarLinkDownload(request.userId, request.body));

  app.get("/colonias", {
    schema: {
      tags: ["exportacao"],
      summary: "Exporta colônias (CSV ou JSON)",
      description: "Query: formato=csv|json (padrão csv), status.",
    },
  }, async (request, reply) => {
    const { formato, ...filtros } = exportarColoniasSchema.parse(request.query);
    const linhas = await exportacaoService.linhasColonias(request.userId, filtros);
    return enviar(reply, "colonias", formato, COLUNAS_COLONIAS, linhas, filtros);
  });

  app.get("/avaliacoes", {
    schema: {
      tags: ["exportacao"],
      summary: "Exporta avaliações em formato longo (uma linha por avaliação × parâmetro)",
      description: "Query: formato=csv|json, coloniaId, status, desde, ate (datas ISO).",
    },
  }, async (request, reply) => {
    const { formato, ...filtros } = exportarAvaliacoesSchema.parse(request.query);
    const linhas = await exportacaoService.linhasAvaliacoes(request.userId, filtros, formato);
    return enviar(reply, "avaliacoes", formato, COLUNAS_AVALIACOES, linhas, filtros);
  });

  app.get("/producoes", {
    schema: {
      tags: ["exportacao"],
      summary: "Exporta colheitas (CSV ou JSON)",
      description: "Query: formato=csv|json, coloniaId, tipoProduto, desde, ate.",
    },
  }, async (request, reply) => {
    const { formato, ...filtros } = exportarProducoesSchema.parse(request.query);
    const linhas = await exportacaoService.linhasProducoes(request.userId, filtros);
    return enviar(reply, "producoes", formato, COLUNAS_PRODUCOES, linhas, filtros);
  });

  app.get("/historico-status", {
    schema: {
      tags: ["exportacao"],
      summary: "Exporta o histórico de mudanças de status das colônias (CSV ou JSON)",
      description:
        "Uma linha por mudança de status (data percebida, motivo e classe evento/censura). " +
        "Query: formato=csv|json, coloniaId, desde, ate (pela data percebida).",
    },
  }, async (request, reply) => {
    const { formato, ...filtros } = exportarHistoricoStatusSchema.parse(request.query);
    const linhas = await exportacaoService.linhasHistoricoStatus(request.userId, filtros);
    return enviar(reply, "historico-status", formato, COLUNAS_HISTORICO_STATUS, linhas, filtros);
  });

  app.get("/protocolos", {
    schema: {
      tags: ["exportacao"],
      summary: "Exporta os protocolos de avaliação (JSON)",
      description:
        "Parâmetros e critérios aplicados em cada protocolo, com hash, template de origem e " +
        "número de avaliações. Só JSON (o conteúdo é uma lista aninhada).",
    },
  }, async (request, reply) => {
    const dados = await exportacaoService.protocolos(request.userId);
    reply.header("Content-Disposition", `attachment; filename="corbicula_protocolos_${hoje()}.json"`);
    return reply
      .type("application/json; charset=utf-8")
      .send({ metadados: metadados("protocolos", {}, dados.length), dados });
  });

  app.get("/backup", {
    schema: {
      tags: ["exportacao"],
      summary: "Backup completo em JSON estruturado",
      description:
        "Todos os dados do usuário (meliponário, parâmetros, colônias, avaliações, produções, " +
        "metadados de fotos, histórico de status e protocolos). Os arquivos de imagem não são incluídos.",
    },
  }, async (request, reply) => {
    const backup = await exportacaoService.backupCompleto(request.userId);
    reply.header("Content-Disposition", `attachment; filename="corbicula_backup_${hoje()}.json"`);
    return reply.type("application/json; charset=utf-8").send(backup);
  });

  app.get("/fotos", {
    schema: {
      tags: ["exportacao"],
      summary: "Imagens de todas as fotos da conta em zip",
      description:
        "Uma pasta por colônia (código), com nomes AAAA-MM-DD_tipo[_parâmetro|_produto].ext (sufixo -2, -3… " +
        "nos repetidos), as imagens como foram enviadas (sem recompressão) e o índice fotos.json, que liga cada " +
        "arquivo ao registro (colônia, avaliação, parâmetro, colheita) e lista em `ausentes` as fotos cujo " +
        "arquivo não está no servidor. Acima dos limites do formato (65 535 arquivos ou 4 GB), 413 e nada enviado.",
    },
  }, async (request, reply) => {
    const zip = await exportacaoService.zipFotos(request.userId);
    reply.header("Content-Disposition", `attachment; filename="corbicula_fotos_${hoje()}.zip"`);
    return reply.type("application/zip").send(zip);
  });

  app.post("/backup/importar", {
    bodyLimit: LIMITE_BACKUP_BYTES,
    schema: {
      tags: ["exportacao"],
      summary: "Restaura um backup completo (JSON de GET /exportacao/backup)",
      description:
        "Body: o próprio arquivo do backup (até 50 MB). Só numa conta sem colônias, avaliações nem colheitas " +
        "(409); parâmetros e meliponário podem existir. Valida o arquivo inteiro (400 com o registro e o campo) e " +
        "grava tudo numa transação, com ids novos: códigos das colônias, datas, score, clima, protocolo e " +
        "histórico de status entram como vieram. Parâmetros casados pelo nome (os da conta mantêm os critérios), " +
        "espécies pelo código Kew (fora do catálogo = colônia sem espécie), protocolos pelo hash; o meliponário " +
        "da conta é mantido. Fotos não são importadas (só contadas). Devolve o resumo do que entrou.",
    },
  }, async (request) => importarBackup(request.userId, request.body));

  app.post("/fotos/importar", {
    schema: {
      tags: ["exportacao"],
      summary: "Restaura as fotos a partir do zip de GET /exportacao/fotos (multipart/form-data)",
      description:
        "Campo `arquivo`: o zip exportado (até 4 GB; acima, 413), ou o mesmo conteúdo recompactado (deflate), desde " +
        "que traga o fotos.json. Só numa conta sem nenhuma foto (409). Cada foto do índice é ligada ao registro da " +
        "conta pelos dados dele, nunca pelos ids antigos: colônia pelo código; avaliação pela colônia + data exata; " +
        "parâmetro pelo nome (sem maiúsculas/acentos) dentro da avaliação; colheita pela colônia + data exata + " +
        "produto. As que casam são gravadas numa transação (ids e arquivos novos, legenda e data de envio mantidas); " +
        "as outras voltam em `ignoradas` com o motivo (registro não encontrado, mais de um registro igual, arquivo " +
        "ausente no zip, tipo ou tamanho inválido, arquivo corrompido). Foto acima de 5 MB descomprimida fica de fora. " +
        "Zip inválido, ZIP64, com senha ou com outro método de compressão, ou sem o fotos.json: 400. " +
        "Resposta: { importadas, ignoradas: [{ arquivo, motivo }], ausentesNaExportacao } (este último: fotos " +
        "que já não tinham arquivo quando o zip foi exportado, a lista `ausentes` do índice).",
    },
  }, async (request) => {
    if (!request.isMultipart()) throw erroRequisicao("Envie o zip como multipart/form-data (campo 'arquivo').");
    await conferirContaSemFotos(request.userId);
    const parte = await request.file({ limits: { fileSize: LIMITES_IMPORTAR_FOTOS.zipBytes, files: 1 } });
    if (!parte || parte.fieldname !== "arquivo") {
      parte?.file.resume(); // descarta o arquivo de outro campo
      throw erroRequisicao("Nenhum arquivo enviado (campo 'arquivo').");
    }
    return importarFotosZip(request.userId, parte.file);
  });
};
