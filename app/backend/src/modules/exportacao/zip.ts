import { open, type FileHandle } from "node:fs/promises";
import { crc32, inflateRawSync } from "node:zlib";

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

// ─── Leitor ───────────────────────────────────────────────────────────────────
// Lê um zip a partir de um arquivo no disco, pelo diretório central (como um
// descompactador faz), sem carregar o zip inteiro: só o diretório central e uma
// entrada por vez. Aceita STORE e deflate (zlib do Node), com o CRC conferido e
// um teto para o tamanho descomprimido de cada entrada. Recusa (ErroZip, com a
// mensagem para o usuário) o que não é zip, ZIP64, zip em partes, criptografia
// e outros métodos de compressão.

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_FIM = 0x06054b50;
const SIG_LOCALIZADOR_ZIP64 = 0x07064b50;
const FLAG_CRIPTOGRAFIA = 0x0001;
const FLAG_CRIPTOGRAFIA_FORTE = 0x0040;
const METODO_STORE = 0;
const METODO_DEFLATE = 8;

// O diretório central fica na memória: bem acima do que 65 535 entradas com
// nomes comuns ocupam (~6 MB), abaixo de um abuso.
export const MAX_DIRETORIO_CENTRAL = 64 * 1024 * 1024;

export const MSG_NAO_E_ZIP = "O arquivo não é um zip válido (ou está corrompido).";
export const MSG_ZIP64 = "Zip no formato ZIP64 não é aceito (o limite é 65 535 arquivos e 4 GB).";
export const MSG_ZIP_EM_PARTES = "Zip dividido em partes não é aceito.";
export const MSG_ZIP_CRIPTOGRAFADO = "Zip protegido por senha não é aceito.";
export const MSG_ZIP_METODO = 'Zip com um método de compressão não aceito (só "store" e "deflate").';

// Recusa do zip inteiro; a mensagem vai para o usuário.
export class ErroZip extends Error {}

export interface EntradaZip {
  nome: string; // como está no zip, com "/" separando as pastas
  metodo: number;
  crc: number;
  comprimido: number;
  tamanho: number;
  deslocamento: number; // do cabeçalho local
}

// `grande`: passa do limite descomprimido; `corrompida`: cabeçalho, dados,
// tamanho ou CRC não conferem.
export type LeituraEntrada = { conteudo: Buffer } | { erro: "grande" | "corrompida" };

export interface ZipAberto {
  entradas: EntradaZip[];
  ler(entrada: EntradaZip, limite: number): Promise<LeituraEntrada>;
  fechar(): Promise<void>;
}

async function lerTrecho(arquivo: FileHandle, posicao: number, tamanho: number): Promise<Buffer> {
  const b = Buffer.alloc(tamanho);
  let lidos = 0;
  while (lidos < tamanho) {
    const { bytesRead } = await arquivo.read(b, lidos, tamanho - lidos, posicao + lidos);
    if (bytesRead === 0) break;
    lidos += bytesRead;
  }
  return lidos === tamanho ? b : b.subarray(0, lidos);
}

// Deflate de dados incompressíveis cresce um pouco (blocos "stored"): o
// comprimido de uma entrada dentro do limite nunca passa disto.
const maxComprimido = (limite: number) => limite + Math.ceil(limite / 1000) + 1024;

export async function abrirZip(caminho: string): Promise<ZipAberto> {
  const arquivo = await open(caminho, "r");
  try {
    const { size } = await arquivo.stat();
    if (size < TAM_FIM) throw new ErroZip(MSG_NAO_E_ZIP);

    // Fim do diretório central: nos últimos 22 bytes + comentário (até 65 535).
    const tamCauda = Math.min(size, TAM_FIM + 0xffff);
    const inicioCauda = size - tamCauda;
    const cauda = await lerTrecho(arquivo, inicioCauda, tamCauda);
    let fim = -1;
    for (let i = cauda.length - TAM_FIM; i >= 0; i--) {
      if (cauda.readUInt32LE(i) === SIG_FIM && i + TAM_FIM + cauda.readUInt16LE(i + 20) === cauda.length) {
        fim = i;
        break;
      }
    }
    if (fim < 0) throw new ErroZip(MSG_NAO_E_ZIP);
    const posFim = inicioCauda + fim;

    if (posFim >= 20) {
      const localizador = await lerTrecho(arquivo, posFim - 20, 4);
      if (localizador.length === 4 && localizador.readUInt32LE(0) === SIG_LOCALIZADOR_ZIP64) throw new ErroZip(MSG_ZIP64);
    }
    const disco = cauda.readUInt16LE(fim + 4);
    const discoCentral = cauda.readUInt16LE(fim + 6);
    const noDisco = cauda.readUInt16LE(fim + 8);
    const total = cauda.readUInt16LE(fim + 10);
    const tamCentral = cauda.readUInt32LE(fim + 12);
    const inicioCentral = cauda.readUInt32LE(fim + 16);
    if (tamCentral === 0xffff_ffff || inicioCentral === 0xffff_ffff) throw new ErroZip(MSG_ZIP64);
    if (disco !== 0 || discoCentral !== 0 || noDisco !== total) throw new ErroZip(MSG_ZIP_EM_PARTES);
    if (inicioCentral + tamCentral > posFim || tamCentral > MAX_DIRETORIO_CENTRAL) throw new ErroZip(MSG_NAO_E_ZIP);

    const central = await lerTrecho(arquivo, inicioCentral, tamCentral);
    if (central.length !== tamCentral) throw new ErroZip(MSG_NAO_E_ZIP);

    const entradas: EntradaZip[] = [];
    let p = 0;
    for (let i = 0; i < total; i++) {
      if (p + TAM_CENTRAL > central.length || central.readUInt32LE(p) !== SIG_CENTRAL) throw new ErroZip(MSG_NAO_E_ZIP);
      const flags = central.readUInt16LE(p + 8);
      const metodo = central.readUInt16LE(p + 10);
      const crc = central.readUInt32LE(p + 16);
      const comprimido = central.readUInt32LE(p + 20);
      const tamanho = central.readUInt32LE(p + 24);
      const n = central.readUInt16LE(p + 28);
      const nExtra = central.readUInt16LE(p + 30);
      const nComentario = central.readUInt16LE(p + 32);
      const deslocamento = central.readUInt32LE(p + 42);
      const fimEntrada = p + TAM_CENTRAL + n + nExtra + nComentario;
      if (fimEntrada > central.length) throw new ErroZip(MSG_NAO_E_ZIP);
      const nomeBruto = central.subarray(p + TAM_CENTRAL, p + TAM_CENTRAL + n);
      p = fimEntrada;

      // Só é ZIP64 de fato quando um campo de 32 bits ficou no marcador: alguns
      // compactadores põem o extra ZIP64 (0x0001) até em entradas pequenas, com
      // os valores reais nos campos de 32 bits, e o extra pode ser ignorado.
      if (comprimido === 0xffff_ffff || tamanho === 0xffff_ffff || deslocamento === 0xffff_ffff) {
        throw new ErroZip(MSG_ZIP64);
      }
      // Sem o bit de UTF-8 o nome está em CP437; os nomes que o Corbicula gera
      // são ASCII, iguais nas duas codificações.
      const nome = nomeBruto.toString(flags & FLAG_UTF8 ? "utf8" : "latin1").replace(/\\/g, "/");
      if (nome.endsWith("/")) continue; // pasta
      if (flags & (FLAG_CRIPTOGRAFIA | FLAG_CRIPTOGRAFIA_FORTE)) throw new ErroZip(MSG_ZIP_CRIPTOGRAFADO);
      if (metodo !== METODO_STORE && metodo !== METODO_DEFLATE) throw new ErroZip(MSG_ZIP_METODO);
      if (deslocamento + TAM_LOCAL > inicioCentral) throw new ErroZip(MSG_NAO_E_ZIP);
      entradas.push({ nome, metodo, crc, comprimido, tamanho, deslocamento });
    }

    const ler = async (entrada: EntradaZip, limite: number): Promise<LeituraEntrada> => {
      if (entrada.tamanho > limite) return { erro: "grande" };
      if (entrada.metodo === METODO_STORE && entrada.comprimido !== entrada.tamanho) return { erro: "corrompida" };
      if (entrada.comprimido > maxComprimido(limite)) return { erro: "grande" };

      const local = await lerTrecho(arquivo, entrada.deslocamento, TAM_LOCAL);
      if (local.length !== TAM_LOCAL || local.readUInt32LE(0) !== SIG_LOCAL) return { erro: "corrompida" };
      const inicio = entrada.deslocamento + TAM_LOCAL + local.readUInt16LE(26) + local.readUInt16LE(28);
      if (inicio + entrada.comprimido > inicioCentral) return { erro: "corrompida" };
      const dados = await lerTrecho(arquivo, inicio, entrada.comprimido);
      if (dados.length !== entrada.comprimido) return { erro: "corrompida" };

      let conteudo: Buffer;
      if (entrada.metodo === METODO_STORE) {
        conteudo = dados;
      } else {
        try {
          conteudo = inflateRawSync(dados, { maxOutputLength: Math.max(1, limite) });
        } catch (err) {
          return { erro: (err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "grande" : "corrompida" };
        }
      }
      if (conteudo.length !== entrada.tamanho || crc32(conteudo) !== entrada.crc) return { erro: "corrompida" };
      return { conteudo };
    };

    return { entradas, ler, fechar: () => arquivo.close() };
  } catch (err) {
    await arquivo.close();
    throw err;
  }
}
