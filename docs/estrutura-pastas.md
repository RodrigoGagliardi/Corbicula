# Arquitetura de Pastas — Corbicula

> **Documento vivo.** Este arquivo reflete a estrutura REAL do projeto no disco.
> Sempre que a estrutura mudar (nova pasta, novo módulo, arquivo relevante criado
> ou movido), este documento deve ser atualizado na mesma alteração.
>
> **Instrução ao Claude Code:** ao criar, mover ou remover pastas/arquivos
> estruturais, atualize a árvore abaixo e o histórico no fim do documento antes
> de encerrar a tarefa. Se encontrar divergência entre este documento e o disco,
> o disco é a verdade — corrija o documento para refletir o real.

**Última sincronização (12/11/2026):** backend do MVP completo (inclui fotos, produções, exportação, sync offline, histórico geral de avaliações e dados de desfecho) com 221 testes automatizados (Vitest) e CI no GitHub Actions. Frontend em `app/frontend/` (React + Vite + PWA) com as telas do MVP (colônias com mapa, avaliações, parâmetros, produção, calendário, alertas, configurações e páginas públicas) e o modo offline completo (`services/offline/`, Service Worker em `src/sw.ts`), com testes em Vitest e CI no GitHub Actions (desde 04/12/2026).

---

## Convenção geral

Os três serviços vivem sob `app/`. Documentação em `docs/`. Arquivos de
orquestração, licença e contexto ficam na raiz.

```
CORBICULA/
├── .claude/                   # config do Claude Code + skills do BMAD (ignorado no git)
├── _bmad/                     # BMAD Method v6: config, scripts e overrides em custom/ (ignorado no git)
├── _bmad-output/              # artefatos do BMAD: PRD, specs, stories (ignorado no git)
├── .husky/                    # git hooks (pre-commit + commitlint no commit-msg)
├── .github/
│   └── workflows/
│       ├── backend-tests.yml  # CI: typecheck + testes do backend (Postgres como service)
│       └── frontend-tests.yml # CI: typecheck + testes + build + teste de fumaça do Service Worker
├── .vscode/
│   └── settings.json          # associa *.css ao modo Tailwind (autocomplete do Tailwind v4)
├── CLAUDE.md                  # contexto vivo do projeto (lido pelo Claude Code; ignorado no git)
├── README.md
├── CHANGELOG.md
├── CODE_OF_CONDUCT.md
├── LICENSE                    # Apache 2.0
├── makefile
├── package.json               # tooling da raiz: husky, commitlint, release-it
├── commitlint.config.js       # Conventional Commits
├── .release-it.json           # versionamento + CHANGELOG
├── docker-compose.yml         # ambiente de desenvolvimento
├── docker-compose.prod.yml    # ambiente de produção
├── .env / .env.example
├── docs/                      # documentação detalhada
│   ├── escopo.md
│   ├── prisma-setup.md
│   ├── especies.md
│   ├── telas.md
│   ├── fluxo-fotoclima.md
│   ├── efetividade.md
│   ├── exportacao.md          # dicionário de dados e metodologia da exportação
│   ├── demonstracao-offline.md  # roteiro reproduzível do sinal de sucesso do PWA offline
│   └── estrutura-pastas.md    # este arquivo
└── app/
    ├── backend/               # Node.js + Fastify + Prisma  [EXISTE]
    ├── frontend/              # React + Vite + PWA          [EXISTE]
    └── analytics/             # Python + FastAPI (Fase 2)   [A CRIAR]
```

---

## app/backend — Node.js API [EXISTE]

Arquitetura modular: cada domínio de negócio vive em `src/modules/<nome>/` com seus próprios `routes`, `service`, `repository` e `types`. Código compartilhado fica em `src/shared/`. Serviços externos (weather) ficam em `src/services/`.

```
app/backend/
├── prisma/
│   ├── schema.prisma          # 11 tabelas (ver docs/prisma-setup.md)
│   ├── seed.ts                # 19 espécies + usuário de teste + parâmetros + colônia exemplo
│   └── migrations/            # geradas por prisma migrate: <timestamp>_init/, <timestamp>_colonia_doadora_campeiras/
├── src/
│   ├── config/
│   │   ├── database.ts        # singleton do PrismaClient (driver adapter @prisma/adapter-pg)
│   │   └── swagger.ts         # opções do @fastify/swagger
│   ├── modules/
│   │   ├── auth/
│   │   │   ├── auth.routes.ts
│   │   │   ├── auth.service.ts
│   │   │   └── auth.types.ts
│   │   ├── users/
│   │   │   ├── users.routes.ts       # /users/me (perfil, senha, exclusão da conta) e /users/me/meliponario
│   │   │   ├── users.service.ts      # exclusão da conta apaga também os arquivos de fotos
│   │   │   ├── users.repository.ts
│   │   │   └── users.types.ts
│   │   ├── colonias/
│   │   │   ├── colonias.routes.ts    # registra avaliacoesRoutes como sub-recurso
│   │   │   ├── colonias.service.ts   # geração de código (prefixo Kew + sequencial) e regras de genealogia
│   │   │   ├── colonias.repository.ts
│   │   │   └── colonias.types.ts
│   │   ├── especies/
│   │   │   └── especies.routes.ts    # catálogo fixo, sem service/repository
│   │   ├── parametros/
│   │   │   ├── parametros.routes.ts
│   │   │   ├── parametros.service.ts
│   │   │   ├── parametros.repository.ts  # inclui upsertCriterioEspecie
│   │   │   ├── parametros.templates.ts   # templates (Iniciante…Científico) — fonte única, usada também pelo seed
│   │   │   ├── parametros.conjuntos.ts   # aplicar template/importar (transação), exportar
│   │   │   └── parametros.types.ts
│   │   ├── avaliacoes/
│   │   │   ├── avaliacoes.routes.ts   # /:coloniaId/avaliacoes (CRUD) + /avaliacoes (histórico geral)
│   │   │   ├── avaliacoes.service.ts  # dispara enriquecerComClima após criar; motivos e procedência do clima
│   │   │   ├── avaliacoes.repository.ts  # upsert de parâmetros (preserva fotos vinculadas)
│   │   │   ├── avaliacoes.protocolo.ts   # protocolo da avaliação: conteúdo canônico, hash SHA-256, template de origem
│   │   │   └── avaliacoes.types.ts
│   │   ├── fotos/
│   │   │   ├── fotos.routes.ts        # upload multipart (/fotos): 201 foto nova, 200 reenvio do mesmo id
│   │   │   ├── fotos.service.ts       # regra de integridade das FKs + armazenamento em disco + reenvio idempotente pelo id do aparelho
│   │   │   ├── fotos.repository.ts
│   │   │   └── fotos.types.ts
│   │   ├── producoes/
│   │   │   ├── producoes.routes.ts    # /producoes e /producoes/resumo
│   │   │   ├── producoes.service.ts   # totais/médias/ranking por (tipo, unidade)
│   │   │   ├── producoes.repository.ts
│   │   │   └── producoes.types.ts
│   │   ├── exportacao/
│   │   │   ├── exportacao.routes.ts   # /exportacao/{colonias,avaliacoes,producoes,historico-status,protocolos,backup,fotos}, POST /exportacao/backup/importar (bodyLimit 50 MB), POST /exportacao/fotos/importar (multipart, até 4 GB) e POST /exportacao/link; preHandler: Bearer ou, nos GET, o link de download
│   │   │   ├── exportacao.link.ts     # link de download de uso único (JWT tipo download, 60 s, caminho + consulta exatos, jti usados em memória) e redação do token no log
│   │   │   ├── exportacao.service.ts  # linhas tidy + metadados/metodologia; fotos em zip (nomes, fotos.json, ausentes, limites)
│   │   │   ├── zip.ts                 # escritor de zip em fluxo (STORE, sem ZIP64) e leitor a partir de arquivo (STORE/deflate, CRC, teto por entrada), sem dependência
│   │   │   ├── exportacao.importar.ts # restaurar backup: relações conferidas, gravação numa transação, resumo
│   │   │   ├── exportacao.importarFotos.ts # restaurar fotos do zip: temporário em UPLOADS_DIR/tmp, casamento pelos dados do registro, arquivos + transação
│   │   │   ├── exportacao.types.ts    # filtros da exportação e schema do backup
│   │   │   └── csv.ts                 # serialização RFC 4180
│   │   ├── sync/
│   │   │   ├── sync.routes.ts         # POST /sync, GET /sync/alteracoes, GET /sync/status
│   │   │   ├── sync.service.ts        # aplica operações offline via services existentes; erro inesperado volta como `erro` + `retentavel: true` (as seguintes da mesma entidade no lote ficam sem resultado), recusa sem o campo
│   │   │   └── sync.types.ts
│   │   └── alertas/
│   │       ├── alertas.routes.ts      # GET /alertas, POST/DELETE /alertas/resolvidos
│   │       ├── alertas.service.ts     # cálculo dos alertas a partir das inspeções (regras documentadas)
│   │       ├── alertas.repository.ts
│   │       └── alertas.types.ts       # tipos, critérios (30 dias, queda de 20 pontos), chave da ocorrência
│   ├── services/
│   │   └── weather.service.ts  # Open-Meteo: Forecast + Archive + cache + enrichment
│   ├── shared/
│   │   ├── env.ts              # variáveis de ambiente (inclui UPLOADS_DIR)
│   │   ├── errors.ts           # erros tipados (NOT_FOUND, CONFLICT, BAD_REQUEST)
│   │   ├── json.ts             # parse tolerante de campos JSON-em-texto
│   │   ├── vocabularios.ts     # vocabulários fechados (motivos de status/inspeção/ação, procedência do clima)
│   │   └── middleware/
│   │       └── authenticate.ts # verifica JWT e injeta userId no request
│   ├── types/
│   │   └── fastify.d.ts        # augmentação de FastifyRequest (userId, parts) e FastifySchema
│   ├── app.ts                  # buildApp(): registra plugins (cors, multipart, static) e rotas
│   └── server.ts               # entry point: buildApp() + listen
├── tests/
│   ├── setup/
│   │   ├── test-env.mts        # URL do banco <nome>_test e pasta de uploads temporária
│   │   └── global-setup.ts     # recria o banco de teste (migrate reset + seed) antes da suíte
│   ├── unit/                   # score, CSV, zip, clima (fetch mockado), protocolo
│   ├── integration/            # API via app.inject: auth, colonias, avaliacoes, fotos,
│   │                           # producoes, exportacao, sync, users
│   └── helpers.ts              # cliente autenticado, fábricas de dados, multipart, leitor e montador de zip
├── uploads/                    # fotos (volume Docker backend_uploads; ignorado no git)
├── node_modules/
├── Dockerfile
├── .dockerignore
├── .gitignore
├── package.json
├── prisma.config.ts            # config do Prisma v7 (datasource URL, migrations, comando de seed)
├── vitest.config.mts           # Vitest: env de teste, globalSetup
├── tsconfig.json               # build (src + prisma)
└── tsconfig.test.json          # typecheck incluindo tests/ (npm run typecheck)
```

Notas:
- O código da colônia é **auto-gerado** pelo serviço (`[KEW_CODIGO]-[NNN]`), nunca digitado pelo usuário.
- `avaliacoesRoutes` é registrado como plugin filho dentro de `coloniasRoutes` para herdar o hook de autenticação. `historicoAvaliacoesRoutes` (mesmo arquivo) fica em `/avaliacoes`, só leitura, com o próprio hook.
- `especies.routes.ts` acessa o Prisma diretamente (sem camada de service/repository) por ser somente-leitura.
- `weather.service.ts` implementa a integração Open-Meteo com cache em memória (ver `docs/fluxo-fotoclima.md`).
- Fotos são servidas estaticamente em `/uploads/fotos/<uuid>.<ext>`; excluir foto/colônia/avaliação/colheita remove também os arquivos.
- `POST /fotos` aceita `id` opcional gerado no aparelho: reenvio do mesmo id pelo mesmo usuário e para o mesmo vínculo devolve a foto existente (200, sem linha nem arquivo novos); outro vínculo ou id de outra conta → 409. O nome do arquivo continua aleatório, gerado no servidor (ver `docs/fluxo-fotoclima.md`).
- `sync` não duplica regras: cada operação offline é aplicada pelos mesmos services da API REST.
- Testes: `npm test` (ou `make test` no container). Usam um banco separado (`<DATABASE_URL>_test`), recriado a cada execução, e nunca tocam o banco de desenvolvimento. Cada arquivo cria seus próprios usuários, o que isola os dados entre arquivos. A Open-Meteo nunca é chamada nos testes.

---

## app/frontend — React + PWA [EXISTE]

SPA em React 19 + TypeScript, servida pelo Vite. Estado do servidor com TanStack Query, sessão com Zustand (persistida no localStorage), estilos com Tailwind CSS v4, rotas com React Router v7. O PWA é gerado pelo `vite-plugin-pwa` (manifest + Service Worker com o app shell em cache). Os nomes de componentes e páginas seguem o idioma do projeto (português).

```
app/frontend/
├── public/
│   └── icons/                 # logos oficiais (Logo Corbicula*.png) + favicon.svg e ícones PWA gerados
├── scripts/
│   ├── gerar-icones.mjs       # gera favicon.svg + PNGs do PWA a partir da geometria do logo (npm run icones)
│   └── verificar-sw.mjs       # teste de fumaça do dist/sw.js gerado pelo build (npm run verificar-sw; roda no CI)
├── src/
│   ├── components/
│   │   ├── ui/                # Botao, Campo, Cartao, Estados (carregando/erro/vazio), SeletorArquivo (.json)
│   │   ├── layout/
│   │   │   ├── AppLayout.tsx      # /app: sidebar verde recolhível (desktop) ↔ barra inferior + "Mais" (mobile)
│   │   │   ├── DialogoSair.tsx    # useSair + aviso de pendências no logout: sincronizar agora, cancelar ou sair descartando (+ .test.tsx)
│   │   │   ├── IndicadorConexao.tsx  # estado da conexão/sincronização, progresso, não enviados e atalho das decisões (+ .test.tsx)
│   │   │   ├── LayoutPublico.tsx  # páginas públicas: cabeçalho + rodapé + <Outlet/>
│   │   │   ├── CartaoAutenticacao.tsx  # cartão de login/cadastro/recuperar senha
│   │   │   ├── Marca.tsx          # logo do favo + nome
│   │   │   └── navegacao.ts       # fonte única dos itens de navegação dos dois layouts
│   │   ├── charts/
│   │   │   └── GraficoScore.tsx   # evolução do score de uma colônia
│   │   └── features/          # CartaoColonia, GaleriaFotos, MapaLeaflet (Leaflet, carregado sob demanda), SeletorClassificacao, SeletorMotivo, SeloScore, AvisoPendencia (aviso no detalhe e nota do "Editar manualmente"), ConflitosPendencia (tabela de conflitos e nomes, tela 35 e nota)
│   ├── pages/
│   │   ├── Landing.tsx, Login.tsx, Cadastro.tsx, RecuperarSenha.tsx, Sobre.tsx, NaoEncontrado.tsx
│   │   ├── Dashboard.tsx
│   │   ├── Alertas.tsx         # Central de Alertas (tela 30)
│   │   ├── Calendario.tsx      # Calendário de inspeções (tela 29)
│   │   ├── EmConstrucao.tsx   # tela "em construção" das rotas ainda não implementadas
│   │   ├── telasPlanejadas.ts # rotas /app pendentes + o que cada tela vai mostrar (docs/telas.md)
│   │   ├── colonias/          # ListaColonias, DetalheColonia, FormColonia (criar/editar), MapaColonias
│   │   ├── configuracoes/     # Configuracoes (central + VoltarConfiguracoes), Perfil, Meliponario, Preferencias, Dados (exportação e restauração do backup)
│   │   ├── avaliacoes/        # HistoricoAvaliacoes, NovaAvaliacao (fluxo rápido; formulário também usado na edição), EditarAvaliacao, DetalheAvaliacao
│   │   ├── parametros/        # ListaParametros, FormParametro (criar/editar), TemplatesParametros
│   │   └── producao/          # HistoricoProducao, FormColheita (registrar/editar), RelatorioProducao
│   ├── hooks/
│   │   ├── useCargaLocal.ts   # dispara o pull do banco local ao abrir o app logado e online (+ .test.ts)
│   │   ├── useDados.ts        # queries do TanStack Query + chaves de cache centralizadas
│   │   └── useOnline.ts       # estado de conexão do navegador
│   ├── services/
│   │   ├── api/
│   │   │   ├── client.ts      # fetch com JWT, ErroApi (status + mensagens do backend); baixarPorLink (exportações, aba nova) e baixarArquivo (parâmetros)
│   │   │   ├── endpoints.ts   # funções por recurso (colônias, avaliações, parâmetros, fotos, sync...) (+ .test.ts)
│   │   │   └── opcoesConsulta.ts  # opções padrão do QueryClient: networkMode "always", refetch ao reconectar, retry (+ .test.ts)
│   │   └── offline/           # dados locais do PWA (IndexedDB via idb), um banco por usuário
│   │       ├── tipos.ts       # linhas do GET /sync/alteracoes, registro meta e operações da fila (contrato do POST /sync)
│   │       ├── mesclar.ts     # regra pura do pull: grava por id, remove o que saiu de idsAtuais, protege pendências (+ .test.ts)
│   │       ├── banco.ts       # banco corbicula-offline-<usuarioId> (versão 3: stores fila e fotos), pull e enfileirar numa transação (+ .test.ts com fake-indexeddb)
│   │       ├── eventoSync.ts  # ligações do evento sync do SW com o ciclo do app (sessão espelhada, 401 apaga a cópia) (+ .test.ts com o ciclo real)
│   │       ├── fila.ts        # regra pura da fila: baseUpdatedAt, lote ordenado ≤ 500 com bloqueio, resultados do /sync (retentável fica pendente até o 5º erro, `falhasServidor`, no máximo um por degrau de `ESPERAS_MS`; `paradaPorFalhaDoServidor`) (+ .test.ts)
│   │       ├── linhaLocal.ts  # regra pura: aplica create/update/delete à cópia local (código provisório, prévia do score) (+ .test.ts)
│   │       ├── escrita.ts     # escritas de colônia/avaliação/colheita: REST online, fila offline ou com pendência relacionada (+ .test.ts)
│   │       ├── juncao.ts      # regra pura: junção por campos de um conflito (aparelho × servidor × base) (+ .test.ts)
│   │       ├── decisoes.ts    # pendências paradas: manter servidor/aparelho, descartar (com dependentes), substituir pela edição manual, tentar de novo a parada pelas falhas do servidor, uma ou todas (+ .test.ts)
│   │       ├── fotos.ts       # anexarFoto: comprime e sobe na hora, ou guarda no aparelho para subir depois do /sync (+ .test.ts)
│   │       ├── validacoes.ts  # regra pura: regras do servidor (genealogia, espécie, 7 dias, parâmetros ativos) checadas antes de enfileirar (+ .test.ts)
│   │       ├── segundoPlano.ts   # Background Sync: pedirSincronizacaoEmSegundoPlano (registra a tag onde houver suporte) e o corpo do evento sync do SW (com janela aberta, rejeita para o navegador tentar depois) (+ .test.ts)
│   │       ├── sessao.ts      # fim da sessão: pendências do aparelho e apagarDadosLocais (fecha e apaga o banco do usuário) (+ .test.ts)
│   │       ├── sessaoSegundoPlano.ts  # cópia da sessão (usuário + token) no IndexedDB corbicula-sessao, para o Service Worker; observarSessao (main.tsx) a mantém (+ .test.ts)
│   │       ├── sincronizacao.ts  # sincronizar (envio da fila, fotos guardadas e pull, nova tentativa com espera crescente também após um erro retentável do /sync, trava Web Locks entre abas e SW), puxarAlteracoes e pedirArmazenamentoPersistente (+ .test.ts, sincronizacaoCiclo.test.ts)
│   │       ├── leituras.ts    # regra pura: monta cada resposta REST (colônias, avaliações, histórico, produções, parâmetros, espécies) a partir das linhas locais (+ .test.ts)
│   │       └── leituraLocal.ts   # comFallbackLocal: com fila não vazia, sem rede ou com ErroApi(0), lê o banco local do usuário da sessão (+ .test.ts)
│   ├── store/
│   │   ├── auth.ts            # sessão (token + usuário) em Zustand persistido
│   │   ├── sincronizacao.ts   # estado observável da sincronização (sincronizando, operações na fila)
│   │   └── preferencias.ts    # tema (claro/escuro/sistema), sidebar recolhida e dias para "inspeção atrasada"
│   ├── types/
│   │   └── api.ts             # tipos das respostas da API
│   ├── utils/
│   │   ├── calendario.ts      # grade do mês, inspeções sugeridas, próxima inspeção (+ .test.ts)
│   │   ├── colonias.ts        # colônias que pedem atenção (nunca avaliada, score baixo, inspeção atrasada)
│   │   ├── format.ts          # datas e números em pt-BR
│   │   ├── imagem.ts          # compressão de foto no cliente (canvas, ~500 KB)
│   │   ├── mapa.ts            # filtros, cores e pior status dos grupos do mapa (+ mapa.test.ts)
│   │   ├── backup.ts          # restaurar backup: leitura/prévia do arquivo e motivo do bloqueio (+ .test.ts)
│   │   ├── conjuntoParametros.ts  # prévia de aplicar template/arquivo e leitura do arquivo (+ .test.ts)
│   │   ├── periodo.ts         # atalhos de período dos filtros (produção, avaliações)
│   │   ├── producao.ts        # rótulos/unidades dos produtos
│   │   ├── score.ts           # faixas do score (Excelente/Boa/Atenção/Crítica) e prazo de edição (7 dias)
│   │   └── vocabularios.ts    # motivos de status/inspeção/ação e procedência do clima (mesmos códigos do backend) + payloads (+ .test.ts)
│   ├── index.css              # Tailwind + tokens do tema (claro/escuro): verde floresta + amarelo do logo
│   ├── main.tsx               # entry point: QueryClient + RouterProvider; na troca de usuário limpa o cache e zera a sincronização; espelha a sessão para o SW
│   ├── sw.ts                  # Service Worker (injectManifest): precache do app shell, fallback de navegação, fontes, evento sync (Background Sync)
│   ├── router.tsx             # rotas públicas + /app/* privadas, guardas e redirecionamento dos endereços antigos
│   └── test-setup.ts          # jest-dom para o Vitest (testes ao lado do código: utils/*.test.ts)
├── node_modules/              # volume Docker frontend_modules
├── Dockerfile                 # targets: development (Vite) → builder → production (nginx)
├── .dockerignore
├── .gitignore                 # node_modules, dist, dev-dist
├── index.html
├── package.json               # scripts: dev, build, typecheck, test, icones
├── tsconfig.json
└── vite.config.ts             # React, Tailwind, PWA (manifest + src/sw.ts via injectManifest), Vitest, polling p/ Docker no Windows
```

Notas:
- `VITE_API_URL` é a URL da API vista pelo **navegador** (padrão `http://localhost:3000`), não pela rede Docker.
- Rotas públicas ficam na raiz (`/` é a landing page) dentro de `LayoutPublico`; as privadas ficam sob `/app/*` dentro de `AppLayout`. Endereços antigos sem `/app` redirecionam.
- Telas planejadas e ainda não implementadas têm rota e mostram `EmConstrucao` com o conteúdo de `telasPlanejadas.ts`. A situação de cada tela está em `docs/telas.md`.
- `services/offline/` tem a base local, o pull incremental e as leituras offline: online as telas leem da API; sem conexão, as queries de `hooks/useDados.ts` com cópia local (colônias, avaliações, histórico, produções, parâmetros, espécies) leem o banco local no mesmo formato da rota REST, e o perfil vem da sessão. Alertas, resumo/relatório de produção, templates e fotos só existem no servidor e mostram aviso de conexão. Criar, editar e excluir colônias, avaliações e colheitas passam por `services/offline/escrita.ts`: online vão pela API REST; offline (ou com falha de rede, ou com pendência relacionada) viram operações na fila do IndexedDB, aplicadas na hora à cópia local e enviadas pelo `POST /sync` ao reconectar, ao abrir o app, ao voltar para ele, logo após a escrita, pelo indicador de conexão e, com o app fechado, pelo Background Sync onde o navegador oferece (`segundoPlano.ts`, `sw.ts`). Antes de enfileirar, `validacoes.ts` aplica as regras do servidor com as mesmas mensagens. Fotos anexadas offline ficam guardadas (`fotos.ts`) e sobem depois do `/sync`, com o id gerado no aparelho antes da primeira tentativa (reenviar uma foto que o servidor já gravou não a duplica). Conflitos em campos diferentes se juntam sozinhos (`juncao.ts`); no mesmo campo ou numa recusa do servidor, viram decisões na tela de Sincronização (`decisoes.ts`); um erro inesperado do servidor ao aplicar a operação é tentado de novo sozinho e só vira decisão no 5º (contado no máximo uma vez por degrau da espera crescente: uns 4 minutos, não segundos). Sair da conta apaga os dados locais do usuário (`sessao.ts`), com aviso quando há pendências; o 401 só encerra a sessão. Demonstração em `docs/demonstracao-offline.md`. Ainda não existem as análises. Testes ao lado do código: `utils/*.test.ts`, `components/{features,layout,ui}/*.test.tsx`, `pages/{avaliacoes,colonias,configuracoes,producao}/*.test.tsx`, `services/offline/*.test.ts`, `services/api/*.test.ts` e `hooks/useCargaLocal.test.ts`.
- `watch.usePolling` no Vite é necessário para o hot reload funcionar com bind mount do Windows dentro do Docker.

---

## app/analytics — Python Analytics [A CRIAR — Fase 2]

Estrutura planejada (ajustar quando criada):

```
app/analytics/
├── app/
│   ├── routes/                # endpoints de análise
│   ├── services/              # pandas/NumPy/scikit-learn
│   ├── models/                # Pydantic
│   ├── utils/
│   ├── database.py            # conexão PostgreSQL (mesmo banco)
│   └── main.py                # FastAPI app
├── notebooks/                 # Jupyter para exploração
├── Dockerfile
└── requirements.txt
```

Notas:
- Acessado via proxy pelo backend Node (não diretamente pelo frontend).
- Compartilha o mesmo PostgreSQL do backend.
- Só entra na Fase 2 — o MVP roda sem ele.

---

## Convenções de nomenclatura

- Componentes React: PascalCase (`ColonyCard.tsx`)
- Hooks: camelCase com prefixo `use` (`useColonies.ts`)
- Services/utils Node: camelCase com sufixo (`colonies.service.ts`)
- Python: snake_case (`colony_analysis.py`)
- Pastas: lowercase com hífen

---

## Histórico de alterações estruturais

> O Claude Code registra aqui cada mudança estrutural relevante, com data e descrição.

- **[estado inicial]** — Backend criado em `app/backend/` com Prisma (`prisma.config.ts`),
  `src/`, Dockerfile e configs. Raiz com docker-compose (dev/prod), .env, README,
  CHANGELOG, CODE_OF_CONDUCT, LICENSE (Apache 2.0), makefile, claude.md, handoff_doc.md.
  Frontend e analytics ainda não criados.

- **[backend — implementação do MVP]** — Criados `src/modules/` (auth, users, colonias,
  especies, parametros, avaliacoes), `src/shared/` (env, logger, middleware/authenticate),
  `src/services/weather.service.ts`, `src/types/fastify.d.ts`. Removidos `controllers/`,
  `routes/` e `validators/` como pastas de nível superior — a arquitetura modular eliminou
  a necessidade dessas pastas separadas. Schema Prisma expandido para 11 tabelas (adicionada
  `ParametroEspecie`). `especies.routes.ts` opera diretamente sobre o Prisma sem
  service/repository por ser catálogo somente-leitura.

- **[2026-09-24 — pauta 2 do backend]** — Criados os módulos `src/modules/fotos/`,
  `producoes/`, `exportacao/` e `sync/`; `src/shared/errors.ts` e `src/shared/json.ts`;
  migration `prisma/migrations/<timestamp>_init/`; pasta `uploads/` (volume Docker
  `backend_uploads`). Removidos arquivos mortos: `src/shared/logger.ts` (vazio),
  `src/experiments/` (README vazio), `src/routes/` (pasta vazia) e `src/prisma/client.ts`
  (reexport sem uso). Adicionado `docs/exportacao.md`.

- **[2026-09-25 — testes automatizados]** — Criados `tests/` (unit, integration, setup,
  helpers), `vitest.config.mts`, `tsconfig.test.json` e `.github/workflows/backend-tests.yml`.
  `src/server.ts` dividido: a montagem da aplicação foi para `src/app.ts` (`buildApp()`),
  usada pelos testes via `app.inject`. `tsconfig.json` passou a incluir só `src/` e `prisma/`.

- **[2026-10-01 — frontend]** — Criado `app/frontend/` (React + Vite + PWA) com
  `components/{ui,layout,charts,features}`, `pages/` (colonias, avaliacoes, parametros),
  `hooks/`, `services/api/`, `store/`, `types/`, `utils/`, `public/icons/` e
  `scripts/gerar-icones.mjs`. Serviço `frontend` ativado no `docker-compose.yml` (volume
  `frontend_modules`). Árvore da raiz corrigida para o disco: `handoff_doc.md` não existe mais;
  adicionados `.husky/`, `package.json`, `commitlint.config.js` e `.release-it.json`.

- **[2026-10-06 — colônia doadora de campeiras]** — Migration
  `prisma/migrations/<timestamp>_colonia_doadora_campeiras/` (FK opcional
  `colonia_doadora_campeiras_id` em `colonias`). Regras de genealogia centralizadas em
  `colonias.service.ts`.

- **[2026-10-14 — frontend: tema e rotas]** — Rotas privadas passaram para `/app/*` (endereços
  antigos redirecionam); `/` virou landing page. Criados `components/layout/{LayoutPublico,
  CartaoAutenticacao,Marca}.tsx` (o antigo `LayoutPublico` virou `CartaoAutenticacao`),
  `pages/{Landing,RecuperarSenha,EmConstrucao}.tsx`, `pages/telasPlanejadas.ts` e
  `store/preferencias.ts`. Cores migradas para tokens semânticos em `index.css` (tema
  "Natureza & Científico" + amarelo do logo, com modo escuro).

- **[2026-10-14 — frontend: produção]** — Criados `pages/producao/` e `utils/producao.ts`; as rotas `/app/producao*` deixaram de ser "em construção".

- **[2026-10-15 — histórico e edição de avaliações]** — Backend: `GET /avaliacoes` (histórico geral com filtros) em `avaliacoes.routes.ts`. Frontend: `pages/avaliacoes/{HistoricoAvaliacoes,EditarAvaliacao}.tsx`; os atalhos de período saíram de `utils/producao.ts` para `utils/periodo.ts`; `/app/avaliacoes` deixou de ser "em construção".

- **[2026-11-03 — configurações]** — Backend: `PUT /users/me/senha` e `DELETE /users/me` em `users.routes.ts`; `tests/integration/users.test.ts`. Frontend: criada `pages/configuracoes/` (central, perfil, meliponário, preferências, exportar dados); as rotas `/app/configuracoes*` deixaram de ser "em construção", exceto `sync`. `analises/comportamental` e `analises/predicoes` ganharam entrada em `telasPlanejadas.ts` (antes caíam no 404).

- **[2026-11-03 — mapa de colônias]** — Criados `pages/colonias/MapaColonias.tsx`, `components/features/MapaLeaflet.tsx` e `utils/mapa.ts` (+ `mapa.test.ts`, primeiro teste do frontend); dependências `leaflet` e `leaflet.markercluster`. `/app/colonias/mapa` deixou de ser "em construção".

- **[2026-11-03 — templates de parâmetros]** — Backend: `parametros.templates.ts` e `parametros.conjuntos.ts` (rotas `GET /parametros/templates`, `POST /parametros/templates/:id/aplicar`, `GET /parametros/exportar`, `POST /parametros/importar`); o seed passou a importar o template Iniciante; `tests/integration/parametros.test.ts`; `npm run dev` com `--poll` (hot reload do backend no Windows). Frontend: `pages/parametros/TemplatesParametros.tsx` e `utils/conjuntoParametros.ts`; removido `utils/parametrosSugeridos.ts` (duplicava o seed). `/app/parametros/templates` deixou de ser "em construção".

- **[2026-11-04 — calendário e alertas]** — Migration `calendario_alertas`: `colonias.frequenciaInspecaoDias` (opcional) e tabela `alertas_resolvidos` (12 tabelas). Backend: módulo `src/modules/alertas/` e `tests/integration/alertas.test.ts`. Frontend: `pages/Alertas.tsx`, `pages/Calendario.tsx`, `utils/calendario.ts` (+ teste); contador de alertas no `AppLayout`; campo de frequência no formulário da colônia. `/app/alertas` e `/app/calendario` deixaram de ser "em construção".

- **[2026-11-05 — BMAD Method]** — Instalado o BMAD Method v6.12.4 (módulo BMM, Claude Code) na branch `chore/bmad-setup`: `_bmad/` (config e scripts), `_bmad-output/` (artefatos) e 29 skills em `.claude/skills/bmad-*`. Tudo local, fora do git. Regras do projeto para os agentes em `_bmad/custom/regras-corbicula.md`, carregadas por `_bmad/custom/<skill>.toml` (`persistent_facts`).

- **[2026-11-05 — PWA offline: base local e pull]** — Frontend: criada `src/services/offline/` (`tipos.ts`, `mesclar.ts`, `banco.ts`, `sincronizacao.ts` + testes) e `src/hooks/useCargaLocal.ts` (+ teste), chamado pelo `AppLayout`; `syncApi.alteracoes` em `services/api/endpoints.ts` (+ `endpoints.test.ts`). Dependências: `idb` (runtime) e `fake-indexeddb` (dev, só testes). Backend: criar, editar ou excluir um critério por espécie passa a atualizar o `updatedAt` do parâmetro na mesma transação (`parametros.repository.ts`), para o pull incremental trazer os critérios; teste em `tests/integration/sync.test.ts`.

- **[2026-11-06 — PWA offline: leituras offline nas telas]** — Frontend: `services/offline/leituras.ts` (derivação pura das respostas REST) e `leituraLocal.ts` (`comFallbackLocal`, ponto único da decisão online/local), com testes; `hooks/useDados.ts` envolve as 9 leituras com cópia local e o `useEu` (sessão), sem mudar as chaves; `main.tsx` com `networkMode: "always"` e sem retry de erro de conexão sem rede; `ErroCarregamento` com texto de conexão e novos `AvisoSemConexao`/`NotaSemConexao` em `components/ui/Estados.tsx`, usados em parâmetros, perfil, meliponário, exportação, alertas, resumo de produção e fotos.

- **[2026-11-06 — dados de desfecho e contexto (backend)]** — Migration `20261106230000_dados_de_desfecho` (tabelas `colonias_status_historico` e `protocolos`; colunas novas em `colonias` e `avaliacoes`; 14 tabelas). Criados `src/shared/vocabularios.ts`, `src/modules/avaliacoes/avaliacoes.protocolo.ts` e `tests/unit/protocolo.test.ts`. Exportação ganhou `/exportacao/historico-status` e `/exportacao/protocolos`.

- **[2026-11-09 — dados de desfecho e contexto (frontend)]** — Criados `src/utils/vocabularios.ts` (vocabulários e payloads, + teste) e `src/components/features/SeletorMotivo.tsx` (chips de escolha única opcional, + teste); testes de render `pages/avaliacoes/NovaAvaliacao.test.tsx` e `pages/colonias/FormColonia.test.tsx`. Campos novos em `types/api.ts`; formulário e detalhe da colônia, nova/editar avaliação e detalhe da avaliação mostram e coletam data/motivo do status, histórico de status, motivos da inspeção e das ações e procedência do clima.

- **[2026-11-09 — PWA offline: fila de operações e envio pelo /sync]** — Frontend: `services/offline/fila.ts`, `linhaLocal.ts`, `escrita.ts` (+ testes) e `sincronizacaoCiclo.test.ts`; `store/sincronizacao.ts`. Banco local na versão 2 (store `fila`, upgrade sem perder dados); `aplicarPull` protege as entidades da fila lidas na mesma transação. `client.ts` com timeout (30 s; 120 s no upload de foto e no `/sync`); `syncApi.enviar`; `useCargaLocal` sincroniza (envio + pull) e `main.tsx` invalida as queries quando uma sincronização muda dados. As telas de escrita (formulários e exclusões de colônia, avaliação e colheita) usam `escritas`.

- **[2026-11-10 — PWA offline: validações locais]** — Frontend: `services/offline/validacoes.ts` (+ teste) espelha as regras de `colonias.service.ts` e `avaliacoes.service.ts` com os mesmos textos; `escrita.ts` as aplica no caminho da fila (a escrita recusada não entra nela). A colônia filha criada offline sem espécie herda a da mãe na cópia local.

- **[2026-11-10 — PWA offline: fotos offline]** — Frontend: `services/offline/fotos.ts` (+ teste); banco local na versão 3 (store `fotos`, bytes + tipo); `sincronizacao.ts` envia as fotos guardadas entre a fila e o pull (404 descarta, outro 4xx para, falha transitória retenta); `GaleriaFotos` mostra as fotos guardadas (+ teste) e Nova Avaliação/colheita avisam quando a foto fica para depois.

- **[2026-11-10 — PWA offline: conflitos e decisões]** — Frontend: `services/offline/juncao.ts` e `decisoes.ts` (+ testes); `fila.ts` passa o conflito pela junção (campos distintos voltam a ser enviados no mesmo ciclo); `banco.ts` ganhou `aplicarDecisao` e a recarga completa (`meta.recarregar`). Tela 35 em `pages/configuracoes/Sincronizacao.tsx` (rota real, seção Pendências; saiu de `telasPlanejadas.ts`), `components/features/AvisoPendencia.tsx` nos detalhes e `utils/pendencias.ts` (rótulos e valores dos campos). "Editar manualmente" usa os formulários de colônia, avaliação e colheita com `?pendencia=`.

- **[2026-11-11 — PWA offline: indicadores e tela de Sincronização]** — Frontend: `components/layout/IndicadorConexao.tsx` (saiu do `AppLayout`; estado, progresso, contador de não enviados e atalho das decisões, + teste), `hooks/useRegistrosNaFila.ts` e `components/features/SeloEnvio.tsx` (marca "Não enviado"/"Precisa de decisão" em colônias, avaliações e colheitas, + teste); `store/sincronizacao.ts` com progresso, decisões, servidor inacessível e última sincronização; tela 35 com status, "Sincronizar agora", fila de envio, fotos aguardando e armazenamento.

- **[2026-11-11 — PWA offline: logout com pendências]** — Frontend: `services/offline/sessao.ts` (+ teste) conta as pendências do aparelho (operações, fotos e decisões) e apaga o banco local do usuário: encerra a sessão, espera o ciclo de sincronização em andamento (`aguardarSincronizacao`), cancela a nova tentativa, zera o store, `fecharBanco` em `banco.ts` e `deleteDB` com prazo de 5 s (outra aba presa no banco não trava o logout); `components/layout/DialogoSair.tsx` (+ teste) assume o `useSair` do `AppLayout`: sem pendências sai direto, com pendências avisa e oferece sincronizar agora (online e só se houver o que enviar), cancelar ou sair descartando (com confirmação); mudanças esperando decisão ganham um atalho para a tela de Sincronização. A exclusão da conta (`Perfil.tsx`) também apaga os dados locais. `main.tsx` limpa o cache das telas e zera `store/sincronizacao.ts` (`resetarSincronizacao`) quando o usuário da sessão muda. O 401 continua só encerrando a sessão: a fila e a cópia local ficam para o próximo login do mesmo usuário.

- **[2026-11-12 — PWA offline: Background Sync progressivo]** — Frontend: o PWA passa de `generateSW` a `injectManifest` com `src/sw.ts` (mesmo precache, fallback de navegação, cache das fontes e atualização automática, mais o evento `sync`); `workbox-*` (`^7.4.1`, a mesma faixa do `workbox-build` do plugin) viraram devDependencies diretas (já vinham com o `vite-plugin-pwa`). `services/offline/sessaoSegundoPlano.ts` espelha a sessão no IndexedDB (o SW não lê o localStorage): `observarSessao`, chamado no `main.tsx`, grava a cada mudança e apaga no logout e no 401; um 401 dentro do SW também apaga a cópia (`eventoSync.ts`), e o logout a apaga antes do banco. `services/offline/segundoPlano.ts` registra a tag onde há `SyncManager` (depois de uma escrita, foto ou decisão offline, de um ciclo offline com pendências e de um ciclo com falha transitória) e, no SW, roda o mesmo `sincronizar` do app; com uma janela do app aberta ou em falha transitória, rejeita para o navegador tentar de novo. `sincronizacao.ts` passa a usar Web Locks (`comTrava`) para um ciclo por usuário entre abas e o SW; o logout espera o ciclo de outro contexto por até 5 s (`PRAZO_TRAVA_MS`). Testes em `segundoPlano.test.ts`, `sessaoSegundoPlano.test.ts`, `eventoSync.test.ts` (ciclo real), `sincronizacaoCiclo.test.ts`, `fotos.test.ts` e `decisoes.test.ts`.

- **[2026-11-12 — PWA offline: documentação final]** — Criado `docs/demonstracao-offline.md` (roteiro reproduzível do sinal de sucesso; execução no navegador real pendente). Atualizados para o estado real: cabeçalho e nota de `services/offline/` deste documento, `docs/telas.md` (tela 35), `docs/escopo.md` (módulo 9, Fase 1, critérios e status), `README.md` e `CLAUDE.md`.

- **[2026-11-13 — PWA offline: fotos paradas]** — Frontend: `fila.ts` ganhou `entidadesBloqueadas` e `situacaoDaFoto` (aguardando, presa atrás de uma decisão ou recusada pelo servidor); `fotos.ts` lista as fotos guardadas com o registro (`listarFotosNoAparelho`) e oferece `tentarFotoDeNovo`, `descartarFoto` e `baixarFoto`. O store de sincronização ganhou `fotosParadas` (`fotosPendentes` passa a contar só as que sobem) e `operacoesPresas` (operações bloqueadas atrás de uma parada, fora do contador de não enviados): o indicador soma as paradas ao atalho de decisões, a foto recusada marca o registro como "Precisa de decisão", a galeria leva a foto parada à Sincronização, a tela 35 ganhou a seção "Fotos guardadas neste aparelho" e o aviso de logout não conta fotos paradas como enviáveis.

- **[2026-11-17 — PWA offline: lote recusado não trava a fila]** — Frontend: `fila.ts` limita o lote também por tamanho (`MAX_BYTES_LOTE`, ~800 KB de JSON, sob o 1 MiB do servidor; `tamanhoDoEnvio`). Em `sincronizacao.ts`, um lote recusado inteiro pelo `/sync` (400 por operação malformada ou 413 por tamanho) isola a operação culpada (direto pelo índice que o 400 de validação aponta em `operacoes.N`, ou dividindo o lote ao meio), que para como `erro` com a mensagem do servidor (vai para as decisões); o resto da fila segue no mesmo ciclo; se as rodadas do ciclo acabarem com fila enviável, o ciclo seguinte é agendado na hora. Rede, 5xx, 401, 408 e 429 continuam falhas transitórias.

- **[2026-11-17 — Cores de status e modo escuro]** — Frontend: paleta "Floresta" nas cores de status do score (`index.css`: tons 700 no claro, 400 no escuro dentro de `.dark`, e o token novo `--color-sobre-status` para o texto sobre a cor cheia); botões Bom/Médio/Ruim, marcadores do mapa e contadores de alertas usam `text-sobre-status`; o fundo dos selos de status ficou mais definido (`utils/score.ts`); o selo "Ruim" do detalhe da avaliação ganhou cores do modo escuro; o marcador "Sem avaliação" do mapa usa `text-background`. Novo `components/layout/SeletorTema.tsx` (+ teste): Claro, Escuro e Sistema lado a lado, o mesmo seletor no menu do app (variante `sidebar`) e no cabeçalho das páginas públicas (variante `pagina`), com a mesma preferência; `store/preferencias.ts` só consulta `matchMedia` dentro de `aplicarTema`.

- **[2026-11-19 — Resolver todos os alertas]** — Backend: `POST /alertas/resolvidos/lote` (`{ chaves }`, 1 a 1000, cada chave com a validação de `chaveAlertaSchema`; `createMany` com `skipDuplicates`, idempotente) em `alertas.{types,repository,service,routes}.ts`, com testes em `tests/integration/alertas.test.ts`. Frontend: `alertasApi.resolverVarios` (blocos de até 1000 chaves, o limite do servidor) e o botão "Resolver todos" na Central de Alertas (`pages/Alertas.tsx`, + `Alertas.test.tsx`), com confirmação e atualização otimista.

- **[2026-12-04 — CI do frontend]** — `.github/workflows/frontend-tests.yml`: em push para `main`/`development` e em pull requests que alterem `app/frontend/`, roda `npm ci`, `typecheck`, `npm test` (Vitest), `npm run build` e `npm run verificar-sw` (Node 22). Novo `app/frontend/scripts/verificar-sw.mjs`: carrega o `dist/sw.js` no Node com um `self` simulado e confere o precache injetado (index.html, .js e .css), os ouvintes install/activate/fetch/message/sync, o fallback de navegação (`createHandlerBoundToURL` lança erro sem o index.html no precache) e o evento `sync` sem sessão ("sem-sessao"). Badge no README.

- **[2026-12-04 — Node 22]** — Imagens Docker do backend (`base` e `production`) e do frontend passam de `node:20-alpine` (fora de suporte desde abril de 2026) para `node:22-alpine`; `backend-tests.yml` também roda no Node 22, como o `frontend-tests.yml`. Verificado nas imagens novas: backend com typecheck e 230 testes (5 execuções, inclusive com o Postgres recém-iniciado), imagem de produção subindo e fazendo login (bcrypt + Prisma); frontend com typecheck, 398 testes, build, `verificar-sw` e a imagem nginx servindo `/`, `/sw.js` e o manifest. As imagens locais só mudam depois de `docker compose build`.

- **[2026-12-04 — clima ao editar a data da avaliação]** — Backend: `avaliacoesService.atualizar` apaga o clima da API e chama `enriquecerComClima` de novo quando a hora UTC da inspeção muda (REST e `/sync`; clima digitado é mantido); casos novos no describe "procedência do clima" de `tests/integration/avaliacoes.test.ts`, que passou a embrulhar `enriquecerComClima` num `vi.fn` para esperar cada chamada. Frontend: `DetalheAvaliacao` lê o clima de novo também depois de uma edição; criado `pages/avaliacoes/DetalheAvaliacao.test.tsx`; texto da edição em `NovaAvaliacao.tsx`. Docs: `exportacao.md` (`clima_fonte` e metodologia, limitação dos registros anteriores), `telas.md` (tela 15) e `fluxo-fotoclima.md`.

- **[2026-12-04 — erro inesperado no /sync é tentado de novo]** — Backend: `sync.service.ts` separa recusa (Zod, `NOT_FOUND`/`CONFLICT`/`BAD_REQUEST`, id malformado como "Registro não encontrado", erros com `statusCode` 4xx) de erro inesperado, que continua `status: "erro"` (também no `SyncQueue`) e ganha `retentavel: true` em `ResultadoSync` (`sync.types.ts`; descrição da rota em `sync.routes.ts`); depois de um erro retentável, as operações seguintes da mesma entidade no lote não são aplicadas nem registradas e voltam sem resultado (o cliente as mantém na fila), para não serem aplicadas fora de ordem (ex.: o delete de uma colônia cujo create falhou); casos novos em `tests/integration/sync.test.ts` com `vi.spyOn(producoesService, "criar")` e `vi.spyOn(coloniasService, "criar")`. Frontend: `ResultadoOperacaoSync.retentavel`, `OperacaoFila.falhasServidor` e `falhaServidorEm` em `tipos.ts`; `aplicarResultados` (`fila.ts`, que passou a guardar `ESPERAS_MS`/`esperaDaTentativa`, reexportados por `sincronizacao.ts`) mantém a operação retentável `pendente` e soma 1 em `falhasServidor` só se já passou a espera do degrau desde a última falha contada (`falhaServidorEm`), para ciclos seguidos (escritas, aba visível, botão) não esgotarem as tentativas: o 5º (`MAX_FALHAS_SERVIDOR`) leva uns 4 minutos e para como `erro` com `MENSAGEM_FALHAS_SERVIDOR`; as seguintes do lote que dependem dela ficam como estavam; `enviarFila` (`sincronizacao.ts`) grava os outros resultados do lote e encerra o ciclo como falha transitória do servidor (espera crescente de `ESPERAS_MS`), sem reenviar no mesmo ciclo; "Editar manualmente" (`decisoes.ts`) zera o contador e a hora. Testes em `fila.test.ts`, `sincronizacaoCiclo.test.ts` e `decisoes.test.ts`.

- **[2026-12-05 — foto não duplica no reenvio]** — Backend: `POST /fotos` aceita `id` opcional (`z.uuid()`) no multipart (`vinculoFotoSchema` em `fotos.types.ts`); `fotosService.criar` (`fotos.service.ts`), depois do tipo e de `resolverVinculos`, procura a foto pelo id (`existeId` em `fotos.repository.ts`): do mesmo usuário e com o mesmo vínculo resolvido devolve a existente sem gravar arquivo (`criada: false` → 200 em `fotos.routes.ts`; legenda do reenvio ignorada); outro vínculo ou id de outra conta → 409 "Já existe um registro com este id."; nova grava o arquivo (nome aleatório do servidor, nunca o id do cliente) e cria com o id (201); um P2002 no insert (dois envios simultâneos) apaga o arquivo recém-gravado e reaplica a regra. Sem migration. Casos novos no describe "id gerado no aparelho" de `tests/integration/fotos.test.ts` (arquivos contados no disco pelo conteúdo, corrida com `Promise.all`). Frontend: `fotosApi.enviar(arquivo, vinculo, id, legenda?)` manda o `id` antes do arquivo (`endpoints.ts`); `anexarFoto` (`services/offline/fotos.ts`) gera o id uma vez, antes do envio online, e o reusa na cópia guardada depois de uma falha transitória; `enviarFotos` (`sincronizacao.ts`) manda `FotoPendente.id`; 409 continua parando a foto como recusada. Testes em `fotos.test.ts` e `client.test.ts`. Docs: `fluxo-fotoclima.md` e `demonstracao-offline.md`.

- **[2026-12-07 — data e motivo do status na criação]** — Backend: `criarColoniaSchema` (`colonias.types.ts`) aceita `statusDesde`, `motivoStatus` e `motivoStatusDetalhe` (mesmas definições do PATCH, agora compartilhadas); `resolverStatusInicial` (`colonias.service.ts`, reaproveita `conferirStatusDesde`, `conferirMotivo` e `dataPadrao`, extraídos de `resolverStatus`) recusa os campos em colônia criada ativa (400 "Data e motivo do status só valem na criação de colônia inativa ou morta."), confere data e motivo com as mensagens do PATCH antes de gravar e, com data ou motivo, monta a primeira entrada do histórico (`statusAnterior` nulo; só com o motivo, data = agora ou o `criadoEm` da operação no `/sync`, se não estiver no futuro); detalhe sozinho → 400; sem nada, como antes. `coloniasRepository.criar` (`colonias.repository.ts`, tipo `StatusInicial`) grava a colônia e a entrada numa `prisma.$transaction`; `sync.service.ts` passa `statusDesdePadrao` também no create. Comentário de `schema.prisma` atualizado (sem migration). Testes novos em `colonias.test.ts`, `sync.test.ts` e `exportacao.test.ts`. Frontend: `FormColonia.tsx` mostra data e motivo na criação de colônia inativa/morta (`CamposStatus` sem colônia; `CamposDataMotivo` compartilhado com a edição), data começando vazia; `estadoStatusCriacao` e `payloadStatusCriacao` em `utils/vocabularios.ts` (campos só quando informados); `novaColonia` (`services/offline/linhaLocal.ts`) copia os campos para a cópia local como o servidor. Testes em `FormColonia.test.tsx` e `linhaLocal.test.ts`. Revisão: "Editar manualmente" de um create de colônia recusado usa as regras da criação (`FormColonia` carrega a operação; `substituirPendencia` tira `statusDesde`/`motivoStatus`/`motivoStatusDetalhe` antigos de `op.dados`), `trocarStatusCriacao` mantém a data entre inativa e morta, `novaColonia` ignora os campos com status ativa, e o `POST /colonias` ganhou descrição no Swagger; testes em `decisoes.test.ts` e `vocabularios.test.ts`. Docs: `exportacao.md`, `telas.md` e `prisma-setup.md`.

- **[2026-12-08 — "Editar manualmente" mostra a versão do servidor]** — Frontend: criado `src/components/features/ConflitosPendencia.tsx` com `TabelaConflitos` (Campo / Neste aparelho / No servidor) e `useNomesPendencia` (nomes de parâmetros e colônias da cópia local e de espécies), extraídos de `pages/configuracoes/Sincronizacao.tsx`, que passa a usá-los sem mudança visível. `NotaResolvendoPendencia` (`components/features/AvisoPendencia.tsx`) recebe `entidadeId` e `pendencia`, relê a operação parada pela chave `["sincronizacao","pendencia",id]` e, se for a do `?pendencia=`, mostra a tabela só com os campos em conflito ou a mensagem da recusa; `FormColonia.tsx`, `NovaAvaliacao.tsx` e `FormColheita.tsx` passam as props. Testes em `AvisoPendencia.test.tsx`, `FormColonia.test.tsx`, `NovaAvaliacao.test.tsx` e no novo `pages/producao/FormColheita.test.tsx`. Docs: `telas.md` (telas 10, 15, 26 e 35).

- **[2026-12-13 — restaurar backup]** — Backend: `POST /exportacao/backup/importar` (`exportacao.routes.ts`, `bodyLimit` de 50 MB só nela) e o novo `exportacao.importar.ts`: confere o arquivo (`metadados.fonte`/`recurso`; schema `backupSchema` em `exportacao.types.ts`, com mensagens do Zod em pt-BR) e as relações internas (ids, códigos, nomes e hashes repetidos; colônia, protocolo e parâmetro referenciados), depois grava tudo numa `prisma.$transaction` (trava a linha do usuário; 409 se a conta já tem colônia, avaliação ou colheita) com ids novos e `createMany` em lotes, na ordem meliponário → parâmetros (+ critérios por espécie) → protocolos → colônias (mãe/doadora numa segunda passada) → histórico de status → avaliações (+ parâmetros) → colheitas; nada recalculado, `createdAt` original e `updatedAt` = agora (o histórico mantém o seu). Parâmetros casados pelo nome normalizado (`normalizarNome` de `parametros.conjuntos.ts`), espécies pelo código Kew, protocolos pelo hash. `app.ts` traduz o 413 de corpo grande demais, em qualquer rota ("Conteúdo grande demais: o limite é N MB." ou "N KB" abaixo de 1 MB). O cartão confere a fila e as fotos direto no banco local (`pendenciasDoAparelho`) antes de enviar, e o envio tem prazo de 300 s (`TIMEOUT_RESTAURAR_MS`); sem resposta, avisa que o backup pode já ter sido restaurado e oferece baixar a cópia local. Testes em `exportacao.test.ts` (ida e volta, matriz de casos, transação). Frontend: cartão "Restaurar backup" em `pages/configuracoes/Dados.tsx` (prévia, confirmação, resumo e carga completa da cópia local), `utils/backup.ts` (+ teste), teste de página `Dados.test.tsx`, `exportacaoApi.restaurarBackup` em `endpoints.ts`, `pedirCargaCompleta` em `services/offline/sincronizacao.ts` (marca `meta.recarregar`) e `SeletorArquivo` extraído de `TemplatesParametros.tsx` para `components/ui/`. A central e a tela passam a se chamar "Exportar e restaurar dados". Docs: `exportacao.md`, `telas.md` (tela 34) e `escopo.md`.

- **[2026-12-14 — fotos em zip]** — Backend: `GET /exportacao/fotos` (`exportacao.routes.ts`, mesmo `preHandler` de auth, `application/zip`, `corbicula_fotos_<AAAA-MM-DD>.zip`) e `exportacaoService.zipFotos` (`exportacao.service.ts`): as fotos da conta pela colônia (o filtro do backup), uma pasta por código de colônia, nomes `AAAA-MM-DD_tipo[_parâmetro|_produto].ext` sem acentos nem caracteres inseguros e únicos sem diferenciar maiúsculas (`-2`, `-3`…), `stat` de cada arquivo antes do primeiro byte (ausente vai para `ausentes`; acima de 65 535 arquivos ou 4 GB, 413 "Fotos demais para um zip só: …" por `erroGrandeDemais` em `shared/errors.ts`) e o índice `fotos.json` por último (lista também um arquivo que sumir durante o envio). Novo `zip.ts`: escritor de zip em fluxo sem dependência (STORE, `zlib.crc32`, CRC e tamanhos no cabeçalho local, diretório central, sem ZIP64; confere nomes, repetidos e os limites de `LIMITES_ZIP`). Testes: `tests/unit/zip.test.ts` e o describe "fotos em zip" de `tests/integration/exportacao.test.ts` (lê o zip devolvido: entradas, CRC, bytes iguais aos enviados, índice, ausentes, outra conta, 413 com os limites baixados) e `tests/integration/exportacao-fotos-sumidas.test.ts` (`readFile` mockado: foto que some entre o `stat` e a leitura); `tests/helpers.ts` ganhou `bruto` na resposta e um leitor de zip independente (`lerZip`, CRC32 próprio). Frontend: botão "Fotos (zip)" no cartão do backup de `pages/configuracoes/Dados.tsx`, aviso das fotos só no aparelho (`fotosPendentes` + `fotosParadas`), os dois botões do cartão desabilitados offline e o "Ainda não disponível: fotos em zip" removido; `exportacaoApi.fotos` em `endpoints.ts`; `baixarArquivo` (`client.ts`) troca a falha ao ler o corpo por `ErroApi(0, "O download foi interrompido. Tente de novo.")`. Testes em `Dados.test.tsx`, `endpoints.test.ts` e `client.test.ts`. Docs: `exportacao.md`, `telas.md` (tela 34) e `escopo.md`.

- **[2026-12-14 — "Tentar de novo" na parada por falhas do servidor]** — Frontend: `services/offline/fila.ts` ganhou `paradaPorFalhaDoServidor` (`estado: "erro"` com `falhasServidor >= MAX_FALHAS_SERVIDOR`); `services/offline/decisoes.ts` ganhou `planoTentarDeNovo` (volta a `pendente` no mesmo lugar da fila, sem `ultimoErro`, `falhasServidor` e `falhaServidorEm`, o que abre um ciclo novo de 5 falhas contadas), `reenvioPossivel` (fora o update de avaliação que passou dos 7 dias, que o servidor recusaria) e `tentarDeNovo` (409 se a parada não é por falha do servidor ou se o reenvio não é possível; sincroniza ou pede o Background Sync como as outras decisões); `Pendencia.podeTentarDeNovo`. `pages/configuracoes/Sincronizacao.tsx`: botão "Tentar de novo" (secundário), selo "Falha do servidor" e explicação nessas paradas. Testes em `decisoes.test.ts` e `Sincronizacao.test.tsx`. Sem mudança no backend.

- **[2026-12-14 — restaurar fotos do zip]** — Backend: `POST /exportacao/fotos/importar` (`exportacao.routes.ts`, multipart com limite próprio de 4 GB em `request.file`; 409 antes de receber o zip se a conta já tem fotos) e o novo `exportacao.importarFotos.ts`: grava o zip em `UPLOADS_DIR/tmp` (apagado ao fim), lê o `fotos.json` (na raiz ou numa pasta só), casa cada foto pelos dados do registro (código da colônia, data exata da avaliação/colheita, nome normalizado do parâmetro, produto; sempre por `userId`), confere o tipo pelos bytes iniciais, grava os arquivos e depois as linhas numa transação (com a conta travada e a checagem de conta sem fotos repetida); se a transação falha, apaga os arquivos. `zip.ts` ganhou o leitor (`abrirZip`: diretório central, STORE/deflate via `zlib.inflateRawSync` com `maxOutputLength`, CRC, recusa de ZIP64, partes, criptografia e outros métodos). `src/types/fastify.d.ts` espelha `file` e `isMultipart` do `@fastify/multipart`. Testes: `tests/unit/zip.test.ts` (leitor), `tests/integration/exportacao.test.ts` (ida e volta, recompactado, parcial, ambíguo, outra conta, 409, índice inválido, não é zip, foto inválida) e o novo `tests/integration/exportacao-importar-fotos-falha.test.ts` (falha no meio da transação e temporário apagado em cada desfecho, com mocks próprios); `tests/helpers.ts` ganhou `montarZip` e `formZip`. Frontend: `exportacaoApi.restaurarFotos` (multipart, prazo de 30 min), `ResumoImportacaoFotos` em `types/api.ts`, `SeletorArquivo` com `aceitar`, `LIMITE_ZIP_FOTOS_BYTES` em `utils/backup.ts` e "Restaurar fotos (zip)" no cartão "Restaurar backup" de `pages/configuracoes/Dados.tsx` (testes em `Dados.test.tsx` e `endpoints.test.ts`).

- **[2026-12-17 — "Tentar todas de novo"]** — Frontend: `services/offline/decisoes.ts` ganhou `tentarTodasDeNovo` (as paradas pelas falhas do servidor com `reenvioPossivel`, cada uma pelo `planoTentarDeNovo`, só entre os `opIds` que a tela mostrou, numa transação e numa sincronização só; 404 se não há nenhuma; devolve quantas voltaram). `pages/configuracoes/Sincronizacao.tsx`: aviso com o botão "Tentar todas de novo" no topo das Pendências quando há duas ou mais (o erro continua visível se a releitura esvaziar a lista); as decisões da tela compartilham uma `mutationKey` e ficam desabilitadas enquanto uma está em andamento. Testes em `decisoes.test.ts` e `Sincronizacao.test.tsx`. Sem mudança no backend.

- **[2026-12-17 — download das exportações em fluxo, por link]** — Backend: novo `src/modules/exportacao/exportacao.link.ts` (lista `CAMINHOS_LINK` dos GET de `/exportacao/*`; `criarLinkDownload` assina um JWT com `tipo: "download"`, `sub`, o caminho com a consulta exata e um `jti`, válido por 60 s; `autenticarPorLink` confere token, caminho, consulta, uso único — `jti` usados num `Map` em memória até expirarem — e a conta; `redigirTokenDownload`/`serializarRequisicao` para o log). `exportacao.routes.ts`: `POST /exportacao/link` e o `preHandler` que aceita o `?download=` só nos GET listados (o resto continua no Bearer). `shared/middleware/authenticate.ts` recusa como Bearer um token com `tipo`. `app.ts`: serializador de `req` do logger sem o token; o tratador de erros passou a montar status e corpo em `respostaDoErro` e, numa requisição por link, responde `text/plain` ("Não foi possível baixar: …") sem `Content-Disposition`. Testes: novo `tests/integration/exportacao-link.test.ts` (matriz da spec, bytes do zip e do backup iguais aos do Bearer com o relógio fixo, rotas que ignoram o `download=`, log). Frontend: `baixarPorLink` em `services/api/client.ts` (pede o link pela `api` e abre `API_URL + url` com `window.open(…, "_blank")` e anula o `opener`; aba bloqueada → `ErroApi(0, MSG_ABA_BLOQUEADA)`); `exportacaoApi` (colônias, avaliações, produções, backup, fotos) usa-o, e `parametrosApi.exportar` continua no `baixarArquivo`. Testes em `endpoints.test.ts` e `Dados.test.tsx`. `app.ts` exporta `opcoesLogger()` (as opções do logger, usadas pelo `buildApp` e pelo teste do log); o `POST /exportacao/link` valida o body com `pedidoLinkSchema` (Zod) e aceita só caracteres de URL que o navegador não recodifica. Docs: `exportacao.md` ("Baixar por link"), `telas.md` (tela 34) e `demonstracao-offline.md` ("No celular", passo 5).
