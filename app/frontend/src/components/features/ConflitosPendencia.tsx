import { useQuery } from "@tanstack/react-query";
import { useEspecies } from "../../hooks/useDados";
import { abrirBanco, indexedDbDisponivel } from "../../services/offline/banco";
import type { OperacaoFila } from "../../services/offline/tipos";
import { useAuth } from "../../store/auth";
import { formatarValorCampo, rotuloCampo, type ContextoValores } from "../../utils/pendencias";

// Os campos de um conflito lado a lado (aparelho × servidor), na tela de
// Sincronização e na nota do formulário aberto por "Editar manualmente".

// Nomes para os ids que aparecem nos valores (parâmetros, colônias, espécies).
export function useNomesPendencia(): ContextoValores {
  const usuarioId = useAuth((s) => s.usuario?.id);
  const { data: especies } = useEspecies();
  // Começa com "sincronizacao": as invalidações depois de sincronizar e de decidir releem.
  const { data: nomes = {} } = useQuery({
    queryKey: ["sincronizacao", "nomes", usuarioId],
    enabled: Boolean(usuarioId) && indexedDbDisponivel(),
    queryFn: async () => {
      const db = await abrirBanco(usuarioId!);
      const [parametros, colonias] = await Promise.all([db.getAll("parametros"), db.getAll("colonias")]);
      return Object.fromEntries([...parametros.map((p) => [p.id, p.nome]), ...colonias.map((c) => [c.id, c.codigo])]);
    },
  });
  return { nomes: { ...nomes, ...Object.fromEntries((especies ?? []).map((e) => [e.id, e.nomePopular])) } };
}

export function TabelaConflitos({ conflitos, ctx }: { conflitos: NonNullable<OperacaoFila["conflitos"]>; ctx: ContextoValores }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Campos alterados nos dois lados</caption>
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="py-1 pr-3 font-medium">Campo</th>
            <th className="py-1 pr-3 font-medium">Neste aparelho</th>
            <th className="py-1 font-medium">No servidor</th>
          </tr>
        </thead>
        <tbody>
          {conflitos.map((c) => (
            <tr key={c.campo} className="border-t border-border align-top">
              <th scope="row" className="py-2 pr-3 font-medium text-foreground">{rotuloCampo(c.campo)}</th>
              <td className="py-2 pr-3 text-foreground">{formatarValorCampo(c.campo, c.local, ctx)}</td>
              <td className="py-2 text-foreground">{formatarValorCampo(c.campo, c.servidor, ctx)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
