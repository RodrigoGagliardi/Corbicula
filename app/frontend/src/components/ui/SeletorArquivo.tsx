import { FileUp } from "lucide-react";
import { useId } from "react";

// Escolha de um arquivo .json (importar parâmetros, restaurar backup).
export function SeletorArquivo({
  aoEscolher,
  rotulo = "Escolher arquivo .json",
  desabilitado = false,
}: {
  aoEscolher: (f: File | undefined) => void;
  rotulo?: string;
  desabilitado?: boolean;
}) {
  const id = useId();
  return (
    <div>
      <label
        htmlFor={id}
        aria-disabled={desabilitado || undefined}
        className={`inline-flex items-center gap-2 rounded-xl border border-input bg-card px-4 py-2.5 text-sm font-medium text-foreground ${
          desabilitado ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-muted"
        }`}
      >
        <FileUp className="size-4" aria-hidden /> {rotulo}
      </label>
      <input
        id={id}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        disabled={desabilitado}
        onChange={(e) => {
          aoEscolher(e.target.files?.[0]);
          e.target.value = ""; // permite escolher o mesmo arquivo de novo
        }}
      />
    </div>
  );
}
