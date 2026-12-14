import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  abrirZip,
  cabeNoZip,
  conferirNome,
  gerarZip,
  LIMITES_ZIP,
  MSG_NAO_E_ZIP,
  MSG_ZIP64,
  MSG_ZIP_CRIPTOGRAFADO,
  MSG_ZIP_EM_PARTES,
  MSG_ZIP_METODO,
  tamanhoDoZip,
  type ArquivoZip,
  type LeituraEntrada,
} from "../../src/modules/exportacao/zip";
import { crc32Teste, lerZip, montarZip } from "../helpers";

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

describe("leitor de zip (arquivo no disco)", () => {
  const pasta = path.join(os.tmpdir(), `corbicula-zip-teste-${randomUUID()}`);
  beforeAll(() => mkdir(pasta, { recursive: true }));
  afterAll(() => rm(pasta, { recursive: true, force: true }));

  async function salvar(zip: Buffer): Promise<string> {
    const caminho = path.join(pasta, `${randomUUID()}.zip`);
    await writeFile(caminho, zip);
    return caminho;
  }

  // Abre, lê todas as entradas (com o limite) e fecha.
  async function lerTudo(zip: Buffer, limite = 10 * 1024 * 1024): Promise<Record<string, LeituraEntrada>> {
    const aberto = await abrirZip(await salvar(zip));
    try {
      const lidas: Record<string, LeituraEntrada> = {};
      for (const e of aberto.entradas) lidas[e.nome] = await aberto.ler(e, limite);
      return lidas;
    } finally {
      await aberto.fechar();
    }
  }

  const conteudo = (lida: LeituraEntrada | undefined) => {
    if (!lida || "erro" in lida) throw new Error(`entrada não lida: ${JSON.stringify(lida)}`);
    return lida.conteudo;
  };

  const binario = Buffer.from(Array.from({ length: 20_000 }, (_, i) => (i * 7919) % 256));

  it("ida e volta com o escritor (STORE)", async () => {
    const lidas = await lerTudo(await zipar([arquivo("TETRANGU-001/a.jpg", binario), arquivo("fotos.json", '{"x":1}')]));
    expect(Object.keys(lidas)).toEqual(["TETRANGU-001/a.jpg", "fotos.json"]);
    expect(conteudo(lidas["TETRANGU-001/a.jpg"]).equals(binario)).toBe(true);
    expect(conteudo(lidas["fotos.json"]).toString()).toBe('{"x":1}');
  });

  it("zip recompactado em deflate, com pastas e comentário: conteúdo intacto, pastas puladas", async () => {
    const texto = Buffer.from("abc".repeat(5000));
    const zip = montarZip(
      [
        { nome: "corbicula_fotos/", conteudo: Buffer.alloc(0), metodo: 0 },
        { nome: "corbicula_fotos/a.jpg", conteudo: binario },
        { nome: "corbicula_fotos/b.txt", conteudo: texto },
        { nome: "pasta\\c.png", conteudo: Buffer.from("c"), flags: 0 }, // barra invertida, nome sem UTF-8
      ],
      { comentario: "feito por outro programa" }
    );
    const lidas = await lerTudo(zip);
    expect(Object.keys(lidas)).toEqual(["corbicula_fotos/a.jpg", "corbicula_fotos/b.txt", "pasta/c.png"]);
    expect(conteudo(lidas["corbicula_fotos/a.jpg"]).equals(binario)).toBe(true);
    expect(conteudo(lidas["corbicula_fotos/b.txt"]).equals(texto)).toBe(true);
  });

  it("teto por entrada: acima do limite descomprimido é `grande`, inclusive quando o tamanho declarado mente", async () => {
    const zeros = Buffer.alloc(200_000); // comprime para quase nada
    const lidas = await lerTudo(
      montarZip([
        { nome: "store.bin", conteudo: Buffer.alloc(1001), metodo: 0 },
        { nome: "deflate.bin", conteudo: zeros },
        { nome: "bomba.bin", conteudo: zeros, tamanhoDeclarado: 10 },
        { nome: "cabe.bin", conteudo: Buffer.alloc(1000, 1) },
      ]),
      1000
    );
    expect(lidas["store.bin"]).toEqual({ erro: "grande" });
    expect(lidas["deflate.bin"]).toEqual({ erro: "grande" });
    expect(lidas["bomba.bin"]).toEqual({ erro: "grande" });
    expect(conteudo(lidas["cabe.bin"])).toHaveLength(1000);
  });

  it("CRC errado, tamanho errado ou deflate inválido: `corrompida` (só a entrada)", async () => {
    const lidas = await lerTudo(
      montarZip([
        { nome: "crc.jpg", conteudo: binario, crc: 0x1234 },
        { nome: "crc-store.jpg", conteudo: binario, metodo: 0, crc: 0x1234 },
        { nome: "tamanho.jpg", conteudo: binario, tamanhoDeclarado: binario.length - 1 },
        { nome: "boa.jpg", conteudo: binario },
      ])
    );
    expect(lidas["crc.jpg"]).toEqual({ erro: "corrompida" });
    expect(lidas["crc-store.jpg"]).toEqual({ erro: "corrompida" });
    expect(lidas["tamanho.jpg"]).toEqual({ erro: "corrompida" });
    expect(conteudo(lidas["boa.jpg"]).equals(binario)).toBe(true);

    // Dados que não são deflate (STORE declarado como deflate).
    const falso = montarZip([{ nome: "x.bin", conteudo: Buffer.from([0xff, 0xff, 0xff, 0xff]), metodo: 0 }]);
    falso.writeUInt16LE(8, 8); // local
    falso.writeUInt16LE(8, 30 + 5 + 4 + 10); // central (após local + nome + dados)
    expect((await lerTudo(falso))["x.bin"]).toEqual({ erro: "corrompida" });
  });

  it("recusa o que não é zip, zip cortado e zip vazio de bytes", async () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from("não sou zip"), Buffer.from('{"metadados":{}}'), Buffer.alloc(5000, 7)]) {
      await expect(abrirZip(await salvar(bytes))).rejects.toThrow(MSG_NAO_E_ZIP);
    }
    const zip = await zipar([arquivo("a.jpg", binario)]);
    await expect(abrirZip(await salvar(zip.subarray(0, zip.length - 30)))).rejects.toThrow(MSG_NAO_E_ZIP);
    // Diretório central apontando para fora do arquivo.
    const torto = Buffer.from(zip);
    torto.writeUInt32LE(zip.length, zip.length - 6);
    await expect(abrirZip(await salvar(torto))).rejects.toThrow(MSG_NAO_E_ZIP);
  });

  it("entrada pequena com o extra ZIP64 (0x0001) e os valores reais nos campos de 32 bits: lida normalmente", async () => {
    const extra64 = Buffer.alloc(20);
    extra64.writeUInt16LE(0x0001, 0);
    extra64.writeUInt16LE(16, 2);
    extra64.writeBigUInt64LE(BigInt(binario.length), 4);
    extra64.writeBigUInt64LE(BigInt(binario.length), 12);
    const lidas = await lerTudo(montarZip([{ nome: "a.jpg", conteudo: binario, metodo: 0, extra: extra64 }, { nome: "b.jpg", conteudo: binario, extra: extra64 }]));
    expect(conteudo(lidas["a.jpg"]).equals(binario)).toBe(true);
    expect(conteudo(lidas["b.jpg"]).equals(binario)).toBe(true);
  });

  it("recusa ZIP64, zip em partes, criptografia e outros métodos", async () => {
    const a = { nome: "a.jpg", conteudo: binario };
    await expect(abrirZip(await salvar(montarZip([a], { localizadorZip64: true })))).rejects.toThrow(MSG_ZIP64);
    const offset64 = montarZip([a]);
    offset64.writeUInt32LE(0xffff_ffff, offset64.length - 6);
    await expect(abrirZip(await salvar(offset64))).rejects.toThrow(MSG_ZIP64);

    const partes = montarZip([a]);
    partes.writeUInt16LE(1, partes.length - 22 + 4);
    await expect(abrirZip(await salvar(partes))).rejects.toThrow(MSG_ZIP_EM_PARTES);

    await expect(abrirZip(await salvar(montarZip([{ ...a, flags: 0x0801 }])))).rejects.toThrow(MSG_ZIP_CRIPTOGRAFADO);
    await expect(abrirZip(await salvar(montarZip([{ ...a, metodo: 12 }])))).rejects.toThrow(MSG_ZIP_METODO);
  });
});
