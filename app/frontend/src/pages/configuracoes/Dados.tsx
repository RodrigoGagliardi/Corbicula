import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, CheckCircle2, Download } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Botao } from "../../components/ui/Botao";
import { CabecalhoPagina, Cartao } from "../../components/ui/Cartao";
import { AvisoSemConexao, MensagemErro } from "../../components/ui/Estados";
import { SeletorArquivo } from "../../components/ui/SeletorArquivo";
import { useOnline } from "../../hooks/useOnline";
import { ErroApi } from "../../services/api/client";
import { exportacaoApi } from "../../services/api/endpoints";
import { pendenciasDoAparelho } from "../../services/offline/sessao";
import { pedirCargaCompleta, sincronizacaoOk, sincronizar } from "../../services/offline/sincronizacao";
import { useAuth } from "../../store/auth";
import { useSincronizacao } from "../../store/sincronizacao";
import type { ResumoImportacao, ResumoImportacaoFotos } from "../../types/api";
import {
  contar,
  LIMITE_BACKUP_BYTES,
  LIMITE_ZIP_FOTOS_BYTES,
  lerArquivoBackup,
  motivoBloqueioRestaurar,
  type PreviaBackup,
} from "../../utils/backup";
import { COR_STATUS } from "../../utils/score";
import { VoltarConfiguracoes } from "./Configuracoes";

type Recurso = "colonias" | "avaliacoes" | "producoes";
type Formato = "csv" | "json";

const DICIONARIO = "https://github.com/RodrigoGagliardi/Corbicula/blob/main/docs/exportacao.md";
const CLASSE_LINK = "text-foreground underline decoration-accent decoration-2 underline-offset-4";

const RECURSOS: { recurso: Recurso; titulo: string; descricao: string }[] = [
  {
    recurso: "colonias",
    titulo: "Colônias",
    descricao: "Uma linha por colônia, com espécie, origem, genealogia (mãe e doadora) e localização.",
  },
  {
    recurso: "avaliacoes",
    titulo: "Avaliações",
    descricao: "Formato longo (tidy): uma linha por avaliação × parâmetro, com score, status e clima.",
  },
  {
    recurso: "producoes",
    titulo: "Produção",
    descricao: "Uma linha por colheita, com quantidade e unidade (ml ou g) e características do produto.",
  },
];

const exportar = ({ recurso, formato }: { recurso: Recurso; formato: Formato }) => {
  if (recurso === "colonias") return exportacaoApi.colonias(formato);
  if (recurso === "avaliacoes") return exportacaoApi.avaliacoes({}, formato);
  return exportacaoApi.producoes({}, formato);
};

export function Dados() {
  const online = useOnline();
  const arquivo = useMutation({ mutationFn: exportar });
  const backup = useMutation({ mutationFn: exportacaoApi.backup });
  const fotos = useMutation({ mutationFn: exportacaoApi.fotos });
  // Fotos guardadas offline (aguardando envio ou paradas): ainda não estão no servidor.
  const fotosSoNoAparelho = useSincronizacao((s) => s.fotosPendentes + s.fotosParadas);
  const baixando = (recurso: Recurso, formato: Formato) =>
    arquivo.isPending && arquivo.variables?.recurso === recurso && arquivo.variables.formato === formato;

  return (
    <>
      <CabecalhoPagina
        voltar={<VoltarConfiguracoes />}
        titulo="Exportar e restaurar dados"
        subtitulo="Seus dados completos, prontos para R, Python ou planilhas, e o backup para levar a outra conta ou servidor."
      />
      <AvisoSemConexao>Sem conexão: os arquivos são gerados no servidor, e exportar ou restaurar exige conexão.</AvisoSemConexao>

      <div className="space-y-4">
        <Cartao className="space-y-3">
          <div className="flex items-start gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-primary">
              <Archive className="size-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 className="font-semibold text-foreground">Backup completo</h2>
              <p className="text-sm text-muted-foreground">
                Um arquivo JSON com perfil, meliponário, parâmetros, colônias, avaliações, produções e o registro das fotos.
                As imagens vão à parte, num zip com uma pasta por colônia e o índice <code>fotos.json</code>, que liga cada
                imagem ao registro.
              </p>
            </div>
          </div>
          {fotosSoNoAparelho > 0 && (
            <Aviso>
              {fotosSoNoAparelho === 1
                ? "1 foto ainda está só neste aparelho e fica de fora do zip até ser enviada ao servidor"
                : `${contar(fotosSoNoAparelho, "foto", "fotos")} ainda estão só neste aparelho e ficam de fora do zip até serem enviadas ao servidor`}{" "}
              (veja em{" "}
              <Link to="/app/configuracoes/sync" className={CLASSE_LINK}>
                Sincronização
              </Link>
              ).
            </Aviso>
          )}
          <MensagemErro erro={backup.error} />
          <MensagemErro erro={fotos.error} />
          <div className="flex flex-wrap gap-2">
            <Botao onClick={() => backup.mutate()} carregando={backup.isPending} disabled={!online}>
              <Download className="size-4" aria-hidden /> Baixar backup (JSON)
            </Botao>
            <Botao variante="secundario" onClick={() => fotos.mutate()} carregando={fotos.isPending} disabled={!online}>
              <Download className="size-4" aria-hidden /> Fotos (zip)
            </Botao>
          </div>
        </Cartao>

        <RestaurarBackup />

        <div className="grid gap-4 md:grid-cols-3">
          {RECURSOS.map(({ recurso, titulo, descricao }) => (
            <Cartao key={recurso} className="flex flex-col gap-3">
              <div className="flex-1">
                <h2 className="font-semibold text-foreground">{titulo}</h2>
                <p className="text-sm text-muted-foreground">{descricao}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(["csv", "json"] as const).map((formato) => (
                  <Botao
                    key={formato}
                    variante="secundario"
                    onClick={() => arquivo.mutate({ recurso, formato })}
                    carregando={baixando(recurso, formato)}
                  >
                    <Download className="size-4" aria-hidden /> {formato.toUpperCase()}
                  </Botao>
                ))}
              </div>
            </Cartao>
          ))}
        </div>
        <MensagemErro erro={arquivo.error} />

        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            CSV em UTF-8 (RFC 4180), datas em ISO 8601 (UTC). O JSON traz os mesmos dados com metadados e a metodologia do
            score. Colunas e unidades estão no{" "}
            <a href={DICIONARIO} target="_blank" rel="noreferrer" className={CLASSE_LINK}>
              dicionário de dados
            </a>
            .
          </p>
          <p>
            Para exportar só um período ou uma colônia, use os filtros do{" "}
            <Link to="/app/avaliacoes" className={CLASSE_LINK}>
              histórico de avaliações
            </Link>{" "}
            ou do{" "}
            <Link to="/app/producao" className={CLASSE_LINK}>
              histórico de produção
            </Link>
            . Para exportar ou importar só os parâmetros, use os{" "}
            <Link to="/app/parametros/templates" className={CLASSE_LINK}>
              templates de parâmetros
            </Link>
            .
          </p>
        </div>
      </div>
    </>
  );
}

type EstadoDownload = "baixando" | "ok" | "falhou";

// Restaurar backup: escolha do arquivo → prévia das contagens → confirmação →
// resumo do que entrou e sincronização (carga completa) para a cópia local.
function RestaurarBackup() {
  const queryClient = useQueryClient();
  const online = useOnline();
  const usuarioId = useAuth((s) => s.usuario?.id);
  const naFila = useSincronizacao((s) => s.naFila);
  const fotosPendentes = useSincronizacao((s) => s.fotosPendentes);
  const fotosParadas = useSincronizacao((s) => s.fotosParadas);
  const bloqueio = motivoBloqueioRestaurar({ online, naFila, fotosPendentes, fotosParadas });

  const [arquivo, setArquivo] = useState<{ nome: string; dados: object; previa: PreviaBackup } | null>(null);
  const [erroArquivo, setErroArquivo] = useState<string | null>(null);
  const [resumo, setResumo] = useState<ResumoImportacao | null>(null);
  const [download, setDownload] = useState<EstadoDownload | null>(null);
  // Pendências achadas na conferência direta do banco local (os contadores do
  // store começam em 0 e são preenchidos depois).
  const [bloqueioAparelho, setBloqueioAparelho] = useState<string | null>(null);
  const [conferindo, setConferindo] = useState(false);

  // Depois de gravar no servidor: carga completa para o banco local deste aparelho.
  const baixarCopiaLocal = async () => {
    if (!usuarioId) return;
    setDownload("baixando");
    await pedirCargaCompleta(usuarioId);
    const resultado = await sincronizar(usuarioId);
    setDownload(sincronizacaoOk(resultado) ? "ok" : "falhou");
    await queryClient.invalidateQueries();
  };

  const restaurar = useMutation({
    mutationFn: (dados: object) => exportacaoApi.restaurarBackup(dados),
    onSuccess: (r) => {
      setResumo(r);
      setArquivo(null);
      void baixarCopiaLocal();
    },
  });

  // Sem resposta (prazo esgotado ou conexão caída): o servidor pode ter gravado.
  const semResposta = restaurar.error instanceof ErroApi && restaurar.error.status === 0;

  // Confere a fila e as fotos direto no banco local antes de enviar.
  const confirmar = async (dados: object) => {
    if (!usuarioId) return;
    setConferindo(true);
    try {
      const p = await pendenciasDoAparelho(usuarioId);
      const motivo = motivoBloqueioRestaurar({ online: true, naFila: p.operacoes, fotosPendentes: p.fotos, fotosParadas: 0 });
      setBloqueioAparelho(motivo);
      if (!motivo) restaurar.mutate(dados);
    } finally {
      setConferindo(false);
    }
  };

  const abrirArquivo = async (file: File | undefined) => {
    setErroArquivo(null);
    setArquivo(null);
    setResumo(null);
    setBloqueioAparelho(null);
    setDownload(null);
    restaurar.reset();
    if (!file) return;
    if (file.size > LIMITE_BACKUP_BYTES) return setErroArquivo("Arquivo grande demais: o limite é 50 MB.");
    let texto: string;
    try {
      texto = await file.text();
    } catch {
      return setErroArquivo("Não foi possível ler o arquivo.");
    }
    const lido = lerArquivoBackup(texto);
    if ("erro" in lido) return setErroArquivo(lido.erro);
    setArquivo({ nome: file.name, ...lido });
  };

  return (
    <Cartao className="space-y-3">
      <div className="flex items-start gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-primary">
          <ArchiveRestore className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 space-y-1">
          <h2 className="font-semibold text-foreground">Restaurar backup</h2>
          <p className="text-sm text-muted-foreground">
            Traz de volta um backup baixado aqui, por exemplo depois de trocar de servidor ou de conta. Só numa conta sem
            colônias, avaliações nem colheitas. Tudo entra como foi registrado (códigos das colônias, datas, scores, clima e
            histórico de status); seu meliponário e os parâmetros com o mesmo nome continuam como estão. As imagens não
            vão no backup: depois de restaurá-lo, traga as fotos com o zip, logo abaixo.
          </p>
        </div>
      </div>

      {resumo && <ResumoRestauracao resumo={resumo} download={download} aoTentarDeNovo={() => void baixarCopiaLocal()} />}

      {bloqueio && (
        <p className="text-sm text-muted-foreground" role="status">
          {bloqueio}
        </p>
      )}
      <SeletorArquivo aoEscolher={(f) => void abrirArquivo(f)} rotulo="Escolher backup (.json)" desabilitado={bloqueio !== null || restaurar.isPending} />
      {erroArquivo && (
        <p className="text-sm text-destructive" role="alert">
          {erroArquivo}
        </p>
      )}

      {arquivo && (
        <div className="space-y-3 rounded-xl border border-input bg-background p-3">
          <p className="text-sm text-foreground">
            <strong>{arquivo.nome}</strong>
            {arquivo.previa.exportadoEm && ` · exportado em ${new Date(arquivo.previa.exportadoEm).toLocaleDateString("pt-BR")}`}
            {arquivo.previa.meliponario && ` · meliponário ${arquivo.previa.meliponario}`}
          </p>
          <ul className="list-inside list-disc text-sm text-muted-foreground">
            <li>{contar(arquivo.previa.colonias, "colônia", "colônias")}</li>
            <li>{contar(arquivo.previa.avaliacoes, "avaliação", "avaliações")}</li>
            <li>{contar(arquivo.previa.producoes, "colheita", "colheitas")}</li>
            <li>{contar(arquivo.previa.historicoStatus, "mudança de status", "mudanças de status")}</li>
            <li>
              {contar(arquivo.previa.parametros, "parâmetro", "parâmetros")} e{" "}
              {contar(arquivo.previa.protocolos, "protocolo", "protocolos")}
            </li>
          </ul>
          {arquivo.previa.fotos > 0 && (
            <Aviso>
              {arquivo.previa.fotos === 1
                ? "1 foto registrada no backup não será importada"
                : `${contar(arquivo.previa.fotos, "foto", "fotos")} registradas no backup não serão importadas`}{" "}
              (os arquivos de imagem não vão no backup; restaure-as depois com o zip de fotos).
            </Aviso>
          )}
          {bloqueioAparelho && (
            <p className="text-sm text-destructive" role="alert">
              {bloqueioAparelho}
            </p>
          )}
          {semResposta ? (
            <div className="space-y-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm" role="alert">
              <p className="text-destructive">
                Sem resposta do servidor: o backup pode já ter sido restaurado. Baixe os dados para este aparelho e confira as
                colônias antes de tentar de novo.
              </p>
              <Botao tamanho="sm" variante="secundario" onClick={() => void baixarCopiaLocal()} carregando={download === "baixando"}>
                Baixar os dados para este aparelho
              </Botao>
              <SituacaoDownload download={download} aoTentarDeNovo={() => void baixarCopiaLocal()} />
            </div>
          ) : (
            <MensagemErro erro={restaurar.error} />
          )}
          <div className="flex flex-wrap gap-2">
            <Botao
              onClick={() => void confirmar(arquivo.dados)}
              carregando={restaurar.isPending || conferindo}
              disabled={bloqueio !== null}
            >
              <ArchiveRestore className="size-4" aria-hidden /> Restaurar
            </Botao>
            <Botao
              variante="fantasma"
              disabled={restaurar.isPending}
              onClick={() => {
                setArquivo(null);
                restaurar.reset();
              }}
            >
              Cancelar
            </Botao>
          </div>
        </div>
      )}

      <RestaurarFotos />
    </Cartao>
  );
}

const formatarTamanho = (bytes: number) => {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} GB`;
  if (bytes >= 1024 ** 2) return `${Math.ceil(bytes / 1024 ** 2).toLocaleString("pt-BR")} MB`;
  return `${Math.ceil(bytes / 1024).toLocaleString("pt-BR")} KB`;
};

// Restaurar fotos: o zip de "Fotos (zip)" baixado da conta antiga. Cada foto
// volta ao registro com os mesmos dados (colônia, data da avaliação ou da
// colheita, parâmetro); as que não acham o registro voltam listadas.
function RestaurarFotos() {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [erroArquivo, setErroArquivo] = useState<string | null>(null);
  const [resumo, setResumo] = useState<ResumoImportacaoFotos | null>(null);

  const restaurar = useMutation({
    mutationFn: (zip: File) => exportacaoApi.restaurarFotos(zip, zip.name),
    onSuccess: (r) => {
      setResumo(r);
      setArquivo(null);
      void queryClient.invalidateQueries();
    },
  });
  const semResposta = restaurar.error instanceof ErroApi && restaurar.error.status === 0;

  const escolher = (file: File | undefined) => {
    setErroArquivo(null);
    setArquivo(null);
    setResumo(null);
    restaurar.reset();
    if (!file) return;
    if (file.size > LIMITE_ZIP_FOTOS_BYTES) return setErroArquivo("Arquivo grande demais: o limite é 4 GB.");
    setArquivo(file);
  };

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="space-y-1">
        <h3 className="font-semibold text-foreground">Restaurar fotos (zip)</h3>
        <p className="text-sm text-muted-foreground">
          Depois do backup, escolha o zip de fotos baixado da conta antiga. Cada foto volta à colônia, avaliação, parâmetro
          ou colheita com os mesmos dados (código da colônia, data, nome do parâmetro, produto); as que não acharem o
          registro ficam de fora e são listadas. Só numa conta ainda sem fotos.
        </p>
      </div>

      {resumo && <ResumoFotos resumo={resumo} />}

      {!online && (
        <p className="text-sm text-muted-foreground" role="status">
          Sem conexão: restaurar as fotos exige conexão.
        </p>
      )}
      <SeletorArquivo
        aoEscolher={escolher}
        rotulo="Escolher zip de fotos (.zip)"
        aceitar="application/zip,.zip"
        desabilitado={!online || restaurar.isPending}
      />
      {erroArquivo && (
        <p className="text-sm text-destructive" role="alert">
          {erroArquivo}
        </p>
      )}

      {arquivo && (
        <div className="space-y-3 rounded-xl border border-input bg-background p-3">
          <p className="text-sm text-foreground">
            <strong>{arquivo.name}</strong> · {formatarTamanho(arquivo.size)}
          </p>
          {semResposta ? (
            <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive" role="alert">
              Sem resposta do servidor: as fotos podem já ter sido restauradas. Confira as fotos de uma colônia antes de tentar
              de novo (numa conta que já tem fotos, o servidor recusa).
            </p>
          ) : (
            <MensagemErro erro={restaurar.error} />
          )}
          <div className="flex flex-wrap gap-2">
            <Botao onClick={() => restaurar.mutate(arquivo)} carregando={restaurar.isPending} disabled={!online}>
              <ArchiveRestore className="size-4" aria-hidden /> Restaurar fotos
            </Botao>
            <Botao
              variante="fantasma"
              disabled={restaurar.isPending}
              onClick={() => {
                setArquivo(null);
                restaurar.reset();
              }}
            >
              Cancelar
            </Botao>
          </div>
        </div>
      )}
    </div>
  );
}

function ResumoFotos({ resumo }: { resumo: ResumoImportacaoFotos }) {
  const n = resumo.ignoradas.length;
  return (
    <div className="space-y-2 rounded-xl border border-primary bg-background p-3" role="status">
      <h4 className="flex items-center gap-2 font-semibold text-foreground">
        <CheckCircle2 className="size-5 text-primary" aria-hidden />{" "}
        {contar(resumo.importadas, "foto restaurada", "fotos restauradas")}
      </h4>
      {resumo.ausentesNaExportacao > 0 && (
        <Aviso>
          {contar(resumo.ausentesNaExportacao, "foto já faltava", "fotos já faltavam")} quando o zip foi exportado e não
          {resumo.ausentesNaExportacao === 1 ? " voltou." : " voltaram."}
        </Aviso>
      )}
      {n > 0 && (
        <>
          <Aviso>{contar(n, "foto ficou de fora", "fotos ficaram de fora")}, com o motivo:</Aviso>
          <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
            {resumo.ignoradas.map((f, i) => (
              <li key={`${f.arquivo}-${i}`}>
                <span className="break-all font-medium text-foreground">{f.arquivo}</span>{" "}
                <span className="text-muted-foreground">— {f.motivo}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ResumoRestauracao({
  resumo,
  download,
  aoTentarDeNovo,
}: {
  resumo: ResumoImportacao;
  download: EstadoDownload | null;
  aoTentarDeNovo: () => void;
}) {
  const protocolos = resumo.protocolos.criados + resumo.protocolos.existentes;
  const parametros: [string, string[]][] = [
    ["Parâmetros criados", resumo.parametros.criados],
    ["Parâmetros que você já tinha (mantidos com os seus critérios)", resumo.parametros.existentes],
    ["Parâmetros reativados", resumo.parametros.reativados],
  ];
  return (
    <div className="space-y-2 rounded-xl border border-primary bg-background p-3" role="status">
      <h3 className="flex items-center gap-2 font-semibold text-foreground">
        <CheckCircle2 className="size-5 text-primary" aria-hidden /> Backup restaurado
      </h3>
      <p className="text-sm text-foreground">
        Entraram {contar(resumo.colonias, "colônia", "colônias")}, {contar(resumo.avaliacoes, "avaliação", "avaliações")},{" "}
        {contar(resumo.producoes, "colheita", "colheitas")},{" "}
        {contar(resumo.historicoStatus, "mudança de status", "mudanças de status")} e{" "}
        {contar(protocolos, "protocolo", "protocolos")}.
      </p>
      <ul className="space-y-1 text-sm">
        {parametros
          .filter(([, nomes]) => nomes.length > 0)
          .map(([rotulo, nomes]) => (
            <li key={rotulo}>
              <span className="font-medium text-foreground">
                {rotulo} ({nomes.length}):
              </span>{" "}
              <span className="text-muted-foreground">{nomes.join(", ")}</span>
            </li>
          ))}
        {resumo.meliponario === "importado" && <li className="text-muted-foreground">O meliponário do backup foi gravado.</li>}
        {resumo.meliponario === "mantido" && <li className="text-muted-foreground">Seu meliponário atual foi mantido.</li>}
      </ul>
      {resumo.fotosNaoImportadas > 0 && (
        <Aviso>
          {resumo.fotosNaoImportadas === 1
            ? "1 foto registrada no backup não foi importada"
            : `${contar(resumo.fotosNaoImportadas, "foto", "fotos")} registradas no backup não foram importadas`}{" "}
          (os arquivos de imagem não vão no backup). Para trazê-las, use "Restaurar fotos (zip)" com o zip baixado da
          conta antiga.
        </Aviso>
      )}
      {resumo.especiesIgnoradas.length > 0 && (
        <Aviso>
          Espécies que não estão no catálogo foram ignoradas: {resumo.especiesIgnoradas.join(", ")}.
          {resumo.coloniasSemEspecie.length > 0 && ` Colônias gravadas sem espécie: ${resumo.coloniasSemEspecie.join(", ")}.`}
        </Aviso>
      )}
      <SituacaoDownload download={download} aoTentarDeNovo={aoTentarDeNovo} />
    </div>
  );
}

// Situação da carga completa da cópia local depois de restaurar.
function SituacaoDownload({ download, aoTentarDeNovo }: { download: EstadoDownload | null; aoTentarDeNovo: () => void }) {
  if (!download) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {download === "baixando" && "Baixando os dados para este aparelho…"}
      {download === "ok" && "Os dados do servidor já estão neste aparelho, também para uso offline."}
      {download === "falhou" && (
        <>
          Os dados ainda não chegaram a este aparelho.{" "}
          <button type="button" onClick={aoTentarDeNovo} className="font-medium text-foreground underline underline-offset-4">
            Tentar de novo
          </button>
        </>
      )}
    </p>
  );
}

function Aviso({ children }: { children: ReactNode }) {
  return <p className={`rounded-lg px-3 py-2 text-sm ${COR_STATUS.atencao.fundo} ${COR_STATUS.atencao.texto}`}>{children}</p>;
}
