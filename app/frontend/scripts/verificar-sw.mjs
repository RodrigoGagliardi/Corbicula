// Teste de fumaça do Service Worker gerado pelo build (`dist/sw.js`).
// Roda depois de `npm run build` (no CI e à mão: `npm run verificar-sw`).
//
// O que confere, sem navegador:
//  1. o precache foi injetado (nenhum `self.__WB_MANIFEST` sobrando) e traz o
//     app shell: index.html, ao menos um .js e um .css;
//  2. o sw.js carrega no Node com um `self` simulado e registra os ouvintes de
//     install, activate, fetch, message e sync. Carregar já prova o fallback de
//     navegação: `createHandlerBoundToURL("/index.html")` lança erro se o
//     index.html não estiver no precache;
//  3. o evento `sync` com a tag do app termina em "sem-sessao" (sem IndexedDB
//     não há sessão espelhada) e uma tag desconhecida é ignorada.
// Não cobre o comportamento num navegador real: isso é o roteiro manual de
// docs/demonstracao-offline.md.

import { readFileSync } from "node:fs";
import vm from "node:vm";

const raiz = new URL("../", import.meta.url);
const falhas = [];
const checar = (ok, mensagem) => {
  if (!ok) falhas.push(mensagem);
};

let codigo;
try {
  codigo = readFileSync(new URL("dist/sw.js", raiz), "utf8");
} catch {
  console.error("dist/sw.js não existe: rode `npm run build` antes.");
  process.exit(1);
}

// A tag vem do código-fonte, para o teste não divergir do app.
const tag = readFileSync(new URL("src/services/offline/segundoPlano.ts", raiz), "utf8").match(
  /TAG_SINCRONIZACAO\s*=\s*"([^"]+)"/
)?.[1];
checar(Boolean(tag), "não achei TAG_SINCRONIZACAO em src/services/offline/segundoPlano.ts");

// 1. Precache injetado.
checar(!codigo.includes("__WB_MANIFEST"), "o precache não foi injetado: `self.__WB_MANIFEST` continua no sw.js");
const entrada = String.raw`\{"revision":(?:null|"[^"]*"),"url":"[^"]*"\}`;
const manifesto = codigo.match(new RegExp(String.raw`\[${entrada}(?:,${entrada})*\]`))?.[0];
const urls = manifesto ? JSON.parse(manifesto).map((e) => e.url) : [];
checar(urls.length > 0, "não achei a lista de precache no sw.js");
checar(urls.includes("index.html"), "index.html fora do precache");
checar(urls.some((u) => u.endsWith(".js") && u !== "registerSW.js"), "nenhum .js do app no precache");
checar(urls.some((u) => u.endsWith(".css")), "nenhum .css no precache");

// 2. Carregar com um `self` simulado.
const ouvintes = new Map();
const escopo = {
  location: new URL("https://corbicula.test/sw.js"),
  registration: { scope: "https://corbicula.test/" },
  addEventListener(tipo, ouvinte) {
    if (!ouvintes.has(tipo)) ouvintes.set(tipo, []);
    ouvintes.get(tipo).push(ouvinte);
  },
  skipWaiting: async () => {},
  clients: { claim: async () => {}, matchAll: async () => [] },
};
for (const nome of [
  "console", "URL", "URLSearchParams", "Request", "Response", "Headers", "fetch", "AbortController",
  "TextEncoder", "TextDecoder", "navigator", "crypto", "Blob", "Event", "EventTarget", "structuredClone",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "atob", "btoa",
]) {
  if (nome in globalThis) escopo[nome] = globalThis[nome];
}
escopo.self = escopo;
vm.createContext(escopo);

let carregou = false;
try {
  vm.runInContext(codigo, escopo, { filename: "dist/sw.js" });
  carregou = true;
} catch (erro) {
  falhas.push(`o sw.js lançou erro ao carregar: ${erro?.message ?? erro}`);
}

if (carregou) {
  for (const tipo of ["install", "activate", "fetch", "message", "sync"]) {
    checar(ouvintes.has(tipo), `nenhum ouvinte de "${tipo}" registrado`);
  }

  // 3. Evento sync.
  const disparar = (tagDoEvento) => {
    const esperas = [];
    for (const ouvinte of ouvintes.get("sync") ?? []) ouvinte({ tag: tagDoEvento, waitUntil: (p) => esperas.push(p) });
    return esperas;
  };
  checar(disparar("outra-tag").length === 0, "um sync com tag desconhecida não deveria fazer nada");
  if (tag && ouvintes.has("sync")) {
    const esperas = disparar(tag);
    checar(esperas.length === 1, `o sync "${tag}" deveria chamar waitUntil uma vez (chamou ${esperas.length})`);
    if (esperas.length === 1) {
      try {
        const desfecho = await esperas[0];
        checar(desfecho === "sem-sessao", `sync sem sessão deveria terminar em "sem-sessao", terminou em ${JSON.stringify(desfecho)}`);
      } catch (erro) {
        falhas.push(`o sync sem sessão rejeitou: ${erro?.message ?? erro}`);
      }
    }
  }
}

if (falhas.length > 0) {
  console.error("Service Worker: falhou\n" + falhas.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
console.log(`Service Worker OK: ${urls.length} entradas no precache; ouvintes ${[...ouvintes.keys()].join(", ")}; sync sem sessão → "sem-sessao".`);
