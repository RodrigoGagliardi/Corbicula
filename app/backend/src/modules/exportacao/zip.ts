import { crc32 } from "node:zlib";

// Escritor de zip mínimo, em fluxo e sem dependência (APPNOTE 6.3 da PKWARE):
// - método STORE (sem recompressão: as fotos já são JPEG/PNG/WebP comprimidos);
// - CRC32 e tamanhos no cabeçalho local (o conteúdo de cada arquivo é lido antes
//   de ser escrito), sem "data descriptor", que alguns descompactadores não leem
//   em entradas STORE;
// - diretório central no fim; sem ZIP64, daí os limites do formato abaixo.
// Só um arquivo fica na memória por vez (mais o diretório central, que é pequeno).

// Objeto (e não constantes soltas) para os testes de integração poderem baixar
// os limites sem gerar 4 GB.
export const LIMITES_ZIP = {
  arquivos: 0xffff, // 65 535 entradas
  bytes: 0xffff_ffff, // 4 GiB − 1: deslocamentos e tamanhos têm 32 bits
};

export interface ArquivoZip {
  nome: string; // caminho dentro do zip, com "/" separando as pastas
  conteudo: Buffer;
  data: Date;
}

const TAM_LOCAL = 30;
const TAM_CENTRAL = 46;
const TAM_FIM = 22;
const VERSAO = 20; // 2.0: pastas no nome (APPNOTE 4.4.3.2)
const FLAG_UTF8 = 0x0800; // bit 11: nome em UTF-8

// Tamanho exato do zip que gerarZip escreve para estes arquivos.
export function tamanhoDoZip(arquivos: readonly { nome: string; tamanho: number }[]): number {
  let total = TAM_FIM;
  for (const a of arquivos) {
    const nome = Buffer.byteLength(a.nome, "utf8");
    total += TAM_LOCAL + nome + a.tamanho + TAM_CENTRAL + nome;
  }
  return total;
}

// Os arquivos cabem num zip sem ZIP64? Limitar o tamanho total garante que todo
// deslocamento e todo tamanho caibam nos 32 bits.
export function cabeNoZip(arquivos: readonly { nome: string; tamanho: number }[]): boolean {
  return arquivos.length <= LIMITES_ZIP.arquivos && tamanhoDoZip(arquivos) <= LIMITES_ZIP.bytes;
}

// Nome inválido aqui é bug de quem monta os nomes: a exportação já os entrega seguros.
const CONTROLE = /[\u0000-\u001f\u007f]/;

export function conferirNome(nome: string): void {
  const erro = (motivo: string) => new Error(`Nome inválido no zip (${motivo}): ${JSON.stringify(nome)}`);
  if (!nome) throw erro("vazio");
  if (Buffer.byteLength(nome, "utf8") > 0xffff) throw erro("longo demais");
  if (CONTROLE.test(nome)) throw erro("caractere de controle");
  if (nome.includes("\\")) throw erro("barra invertida");
  if (nome.split("/").some((parte) => parte === "" || parte === "." || parte === "..")) throw erro("caminho");
}

// Data e hora no formato do MS-DOS (sem fuso; aqui em UTC, como os CSVs).
function dataDos(data: Date): { hora: number; dia: number } {
  const valida = Number.isNaN(data.getTime()) ? new Date(0) : data;
  const ano = Math.min(Math.max(valida.getUTCFullYear(), 1980), 2107);
  if (ano !== valida.getUTCFullYear()) {
    return { hora: 0, dia: ((ano - 1980) << 9) | (1 << 5) | 1 };
  }
  return {
    hora: (valida.getUTCHours() << 11) | (valida.getUTCMinutes() << 5) | (valida.getUTCSeconds() >> 1),
    dia: ((ano - 1980) << 9) | ((valida.getUTCMonth() + 1) << 5) | valida.getUTCDate(),
  };
}

interface Registro {
  nome: Buffer;
  crc: number;
  tamanho: number;
  hora: number;
  dia: number;
  deslocamento: number;
}

function cabecalhoLocal(r: Registro): Buffer {
  const b = Buffer.alloc(TAM_LOCAL);
  b.writeUInt32LE(0x04034b50, 0);
  b.writeUInt16LE(VERSAO, 4);
  b.writeUInt16LE(FLAG_UTF8, 6);
  b.writeUInt16LE(0, 8); // STORE
  b.writeUInt16LE(r.hora, 10);
  b.writeUInt16LE(r.dia, 12);
  b.writeUInt32LE(r.crc, 14);
  b.writeUInt32LE(r.tamanho, 18); // comprimido = original (STORE)
  b.writeUInt32LE(r.tamanho, 22);
  b.writeUInt16LE(r.nome.length, 26);
  b.writeUInt16LE(0, 28); // sem campo extra
  return b;
}

function cabecalhoCentral(r: Registro): Buffer {
  const b = Buffer.alloc(TAM_CENTRAL);
  b.writeUInt32LE(0x02014b50, 0);
  b.writeUInt16LE(VERSAO, 4); // feito por: MS-DOS (atributos externos zerados)
  b.writeUInt16LE(VERSAO, 6);
  b.writeUInt16LE(FLAG_UTF8, 8);
  b.writeUInt16LE(0, 10);
  b.writeUInt16LE(r.hora, 12);
  b.writeUInt16LE(r.dia, 14);
  b.writeUInt32LE(r.crc, 16);
  b.writeUInt32LE(r.tamanho, 20);
  b.writeUInt32LE(r.tamanho, 24);
  b.writeUInt16LE(r.nome.length, 28);
  b.writeUInt16LE(0, 30); // extra
  b.writeUInt16LE(0, 32); // comentário
  b.writeUInt16LE(0, 34); // disco
  b.writeUInt16LE(0, 36); // atributos internos
  b.writeUInt32LE(0, 38); // atributos externos
  b.writeUInt32LE(r.deslocamento, 42);
  return b;
}

function fimDoDiretorio(total: number, tamanhoCentral: number, inicioCentral: number): Buffer {
  const b = Buffer.alloc(TAM_FIM);
  b.writeUInt32LE(0x06054b50, 0);
  b.writeUInt16LE(0, 4);
  b.writeUInt16LE(0, 6);
  b.writeUInt16LE(total, 8);
  b.writeUInt16LE(total, 10);
  b.writeUInt32LE(tamanhoCentral, 12);
  b.writeUInt32LE(inicioCentral, 16);
  b.writeUInt16LE(0, 20); // sem comentário
  return b;
}

const erroLimite = () => new Error("O zip passou do limite do formato (65 535 arquivos ou 4 GB).");

// Gera o zip aos pedaços, puxando um arquivo por vez da fonte. Nomes repetidos
// (sem diferenciar maiúsculas, como no Windows/macOS) ou acima dos limites:
// erro, nunca um zip inválido.
export async function* gerarZip(arquivos: Iterable<ArquivoZip> | AsyncIterable<ArquivoZip>): AsyncGenerator<Buffer> {
  const registros: Registro[] = [];
  const usados = new Set<string>();
  let deslocamento = 0;

  for await (const arquivo of arquivos) {
    conferirNome(arquivo.nome);
    const chave = arquivo.nome.toLowerCase();
    if (usados.has(chave)) throw new Error(`Nome repetido no zip: ${JSON.stringify(arquivo.nome)}`);
    usados.add(chave);

    const nome = Buffer.from(arquivo.nome, "utf8");
    const fim = deslocamento + TAM_LOCAL + nome.length + arquivo.conteudo.length;
    if (registros.length + 1 > LIMITES_ZIP.arquivos || fim > LIMITES_ZIP.bytes) throw erroLimite();

    const registro: Registro = {
      nome,
      crc: crc32(arquivo.conteudo),
      tamanho: arquivo.conteudo.length,
      ...dataDos(arquivo.data),
      deslocamento,
    };
    registros.push(registro);
    yield Buffer.concat([cabecalhoLocal(registro), nome]);
    yield arquivo.conteudo;
    deslocamento = fim;
  }

  const central = Buffer.concat(registros.flatMap((r) => [cabecalhoCentral(r), r.nome]));
  if (deslocamento + central.length + TAM_FIM > LIMITES_ZIP.bytes) throw erroLimite();
  yield central;
  yield fimDoDiretorio(registros.length, central.length, deslocamento);
}
