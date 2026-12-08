import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import { pendenciaDoRegistro } from "../../services/offline/decisoes";
import type { OperacaoFila } from "../../services/offline/tipos";
import { TabelaConflitos, useNomesPendencia } from "./ConflitosPendencia";

// Aviso no detalhe de um registro cuja mudança parou na fila (conflito ou
// recusa do servidor), com link para decidir na tela de Sincronização.
export function AvisoPendencia({ entidadeId }: { entidadeId: string }) {
  // Começa com "sincronizacao": as invalidações depois de sincronizar e de decidir releem.
  const { data: op } = useQuery({
    queryKey: ["sincronizacao", "pendencia", entidadeId],
    queryFn: () => pendenciaDoRegistro(entidadeId),
  });
  if (!op) return null;
  const texto =
    op.estado === "conflito"
      ? "Este registro foi alterado aqui e em outro lugar ao mesmo tempo. Escolha qual versão vale."
      : `O servidor recusou uma mudança deste registro: ${op.ultimoErro ?? "motivo não informado"}`;
  return (
    <div className="mb-4 flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-foreground" role="status">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      <p>
        {texto}{" "}
        <Link to="/app/configuracoes/sync" className="font-medium underline decoration-accent decoration-2 underline-offset-2">
          Resolver pendência
        </Link>
      </p>
    </div>
  );
}

// Nota no formulário aberto por "Editar manualmente" (`?pendencia=`): num
// conflito, mostra os campos em conflito com a versão do aparelho e a do
// servidor (só consulta); numa recusa, o motivo do servidor.
export function NotaResolvendoPendencia({ entidadeId, pendencia }: { entidadeId: string; pendencia: string }) {
  // Mesma chave do AvisoPendencia: as invalidações de "sincronizacao" releem.
  const { data } = useQuery({
    queryKey: ["sincronizacao", "pendencia", entidadeId],
    queryFn: () => pendenciaDoRegistro(entidadeId),
  });
  // Só a operação aberta: a primeira parada do registro pode ser outra, ou a
  // aberta já pode ter sido resolvida (outra aba, sincronização).
  const op = data && data.id === pendencia ? data : undefined;
  const conflitos = op?.estado === "conflito" && op.conflitos?.length ? op.conflitos : undefined;
  return (
    <div className="mb-4 space-y-3 rounded-xl border border-border bg-muted px-4 py-3 text-sm text-foreground">
      <p role="status">
        Você está resolvendo uma pendência: ao salvar, estes dados substituem a mudança que ficou parada e são enviados ao
        servidor. Para desistir, volte sem salvar.
      </p>
      {conflitos && (
        <>
          <p>O formulário abaixo começa com a versão deste aparelho; a tabela mostra o que está no servidor.</p>
          <ConflitosDaNota conflitos={conflitos} />
        </>
      )}
      {op?.estado === "erro" && <p role="status">O servidor recusou esta mudança: {op.ultimoErro ?? "motivo não informado"}</p>}
    </div>
  );
}

// Os nomes (parâmetros, colônias, espécies) só são lidos quando há tabela.
function ConflitosDaNota({ conflitos }: { conflitos: NonNullable<OperacaoFila["conflitos"]> }) {
  return <TabelaConflitos conflitos={conflitos} ctx={useNomesPendencia()} />;
}
