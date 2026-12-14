import { afterEach, describe, expect, it } from "vitest";
import { cabeNoZip, conferirNome, gerarZip, LIMITES_ZIP, tamanhoDoZip, type ArquivoZip } from "../../src/modules/exportacao/zip";
import { crc32Teste, lerZip } from "../helpers";

async function zipar(arquivos: Iterable<ArquivoZip> | AsyncIterable<ArquivoZip>): Promise<Buffer> {
  const partes: Buffer[] = [];
  for await (const parte of gerarZip(arquivos)) partes.push(parte);
  return Buffer.concat(partes);
}

const DATA = new Date("2026-03-15T14:30:42.000Z");
const arquivo = (nome: string, conteudo: string | Buffer, data = DATA): ArquivoZip => ({
  nome,
  conteudo: Buffer.isBuffer(conteudo) ? conteudo : Buffer.from(conteudo),
  data,
});

const LIMITES_ORIGINAIS = { ...LIMITES_ZIP };
afterEach(() => Object.assign(LIMITES_ZIP, LIMITES_ORIGINAIS));

describe("zip em fluxo (STORE)", () => {
  it("CRC32 do teste confere com o valor de referência", () => {
    expect(crc32Teste(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  it("zip vazio: só o fim do diretório central (22 bytes)", async () => {
    const zip = await zipar([]);
    expect(zip).toHaveLength(22);
    expect(lerZip(zip)).toEqual([]);
  });

  it("arquivos em pastas, conteúdo intacto, sem compressão, CRC e tamanho exato", async () => {
    const binario = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 37) % 256));
    const zip = await zipar([arquivo("fotos.json", '{"a":1}'), arquivo("TETRANGU-001/2026-03-15_colonia.jpg", binario)]);
    const lidas = lerZip(zip);
    expect(lidas.map((e) => e.nome)).toEqual(["fotos.json", "TETRANGU-001/2026-03-15_colonia.jpg"]);
    expect(lidas[1]!.conteudo.equals(binario)).toBe(true);
    expect(lidas[0]!.conteudo.toString()).toBe('{"a":1}');
    expect(lidas.every((e) => e.metodo === 0)).toBe(true);
    expect(lidas[0]!.crc).toBe(crc32Teste(Buffer.from('{"a":1}')));
    expect(zip.length).toBe(
      tamanhoDoZip([
        { nome: "fotos.json", tamanho: 7 },
        { nome: "TETRANGU-001/2026-03-15_colonia.jpg", tamanho: binario.length },
      ])
    );
  });

  it("data e hora no formato MS-DOS (UTC); antes de 1980 vira 01/01/1980", async () => {
    const [e, antiga] = lerZip(await zipar([arquivo("a.txt", "x"), arquivo("b.txt", "y", new Date("1970-01-01T00:00:00Z"))]));
    expect(e!.dia).toBe(((2026 - 1980) << 9) | (3 << 5) | 15);
    expect(e!.hora).toBe((14 << 11) | (30 << 5) | 21);
    expect(antiga!.dia).toBe((1 << 5) | 1);
    expect(antiga!.hora).toBe(0);
  });

  it("puxa um arquivo por vez da fonte (não monta tudo na memória)", async () => {
    let lidos = 0;
    function* fonte() {
      for (let i = 0; i < 3; i++) {
        lidos++;
        yield arquivo(`f${i}.bin`, Buffer.alloc(10, i));
      }
    }
    const gerador = gerarZip(fonte());
    await gerador.next(); // cabeçalho do primeiro
    await gerador.next(); // conteúdo do primeiro
    expect(lidos).toBe(1);
    const resto: Buffer[] = [];
    for await (const parte of gerador) resto.push(parte);
    expect(lidos).toBe(3);
  });

  it("recusa nomes inseguros", () => {
    for (const nome of ["", "../x.jpg", "a/../b.jpg", "/abs.jpg", "a\\b.jpg", "a//b.jpg", "a/./b.jpg", "pasta/", "a\u0001.jpg", "a\nb"]) {
      expect(() => conferirNome(nome), JSON.stringify(nome)).toThrow(/Nome inválido/);
    }
    expect(() => conferirNome("TETRANGU-001/2026-03-15_avaliacao_Fluxo-de-entrada-2.jpg")).not.toThrow();
  });

  it("recusa nomes repetidos, sem diferenciar maiúsculas", async () => {
    await expect(zipar([arquivo("A/x.jpg", "1"), arquivo("a/X.jpg", "2")])).rejects.toThrow(/Nome repetido/);
  });

  it("limites do formato sem ZIP64: 65 535 arquivos e 4 GB", () => {
    const vazios = (n: number) => Array.from({ length: n }, (_, i) => ({ nome: `${i}`, tamanho: 0 }));
    expect(cabeNoZip(vazios(65_535))).toBe(true);
    expect(cabeNoZip(vazios(65_536))).toBe(false);

    const maximo = 0xffff_ffff - tamanhoDoZip([{ nome: "a", tamanho: 0 }]);
    expect(cabeNoZip([{ nome: "a", tamanho: maximo }])).toBe(true);
    expect(cabeNoZip([{ nome: "a", tamanho: maximo + 1 }])).toBe(false);
    expect(cabeNoZip([{ nome: "a", tamanho: 3 * 1024 ** 3 }, { nome: "b", tamanho: 1024 ** 3 }])).toBe(false);
  });

  it("acima dos limites durante a escrita: erro, nunca um zip inválido", async () => {
    LIMITES_ZIP.arquivos = 2;
    await expect(zipar([arquivo("a", "1"), arquivo("b", "2"), arquivo("c", "3")])).rejects.toThrow(/limite do formato/);
    Object.assign(LIMITES_ZIP, LIMITES_ORIGINAIS);

    LIMITES_ZIP.bytes = 100;
    await expect(zipar([arquivo("a", Buffer.alloc(80))])).rejects.toThrow(/limite do formato/);
    await expect(zipar([arquivo("a", Buffer.alloc(40))])).rejects.toThrow(/limite do formato/); // com o diretório central passa
    expect(lerZip(await zipar([arquivo("a", Buffer.alloc(0))]))).toHaveLength(1); // exatamente 100 bytes
  });
});
