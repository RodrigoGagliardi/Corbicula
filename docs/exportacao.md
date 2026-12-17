# Exportação de dados — endpoints, dicionário e metodologia

A exportação é funcionalidade de primeira classe: os dados coletados no Corbicula
precisam chegar limpos em R, Python (pandas), SPSS ou planilhas.

Implementação: `app/backend/src/modules/exportacao/`.

---

## Endpoints

Todos exigem autenticação (`Authorization: Bearer <token>`) e retornam apenas
os dados do usuário autenticado. Os `GET /exportacao/*` também aceitam, no lugar
do cabeçalho, um link de download de uso único (ver "Baixar por link", abaixo).
Respostas vêm como anexo
(`Content-Disposition: attachment; filename="corbicula_<recurso>_<AAAA-MM-DD>.<ext>"`).

| Endpoint | Filtros (query) | Conteúdo |
|----------|-----------------|----------|
| `GET /exportacao/colonias` | `formato`, `status` | Uma linha por colônia |
| `GET /exportacao/avaliacoes` | `formato`, `coloniaId`, `status`, `desde`, `ate` | Uma linha por **avaliação × parâmetro** (formato longo) |
| `GET /exportacao/producoes` | `formato`, `coloniaId`, `tipoProduto`, `desde`, `ate` | Uma linha por colheita |
| `GET /exportacao/historico-status` | `formato`, `coloniaId`, `desde`, `ate` (pela data percebida) | Uma linha por mudança de status de colônia |
| `GET /exportacao/protocolos` | — (só JSON) | Os protocolos de avaliação: parâmetros e critérios aplicados, hash e template de origem |
| `GET /exportacao/backup` | — | JSON estruturado com todos os dados do usuário |
| `GET /exportacao/fotos` | — | Zip com as imagens de todas as fotos e o índice `fotos.json` — ver "fotos (zip)" |
| `POST /exportacao/backup/importar` | — (body: o arquivo do backup, até 50 MB) | Restaura o backup numa conta sem colônias, avaliações nem colheitas — ver "Restaurar o backup" |
| `POST /exportacao/fotos/importar` | — (multipart, campo `arquivo`: o zip de fotos, até 4 GB) | Restaura as imagens numa conta sem fotos — ver "Restaurar as fotos" |
| `POST /exportacao/link` | — (body: `{ caminho }`) | Link de download de uso único para um dos `GET /exportacao/*` — ver "Baixar por link" |
| `GET /parametros/exportar` | — | Os parâmetros de avaliação (critérios + critérios por espécie), reimportáveis — ver abaixo |

`formato` = `csv` (padrão) ou `json`. Datas dos filtros em ISO 8601 (`2026-01-01` ou `2026-01-01T00:00:00Z`).

### Baixar por link

O zip de fotos pode ter vários GB (até 4 GB; o backup é um JSON sem as imagens, e
a restauração dele aceita até 50 MB). Baixado pelo `fetch` do app, o arquivo inteiro
passaria pela memória do navegador antes de ser salvo, o que pode travar o app no
celular. Por isso o app (desde 17/12/2026) pede ao servidor um link de uso único
e o abre numa aba nova: o navegador baixa direto para o disco, em fluxo, pelo
`Content-Disposition: attachment` da resposta. Conforme o navegador e o app
instalado, a aba fecha sozinha ou fica aberta, vazia.

```
POST /exportacao/link            (Authorization: Bearer <token>)
{ "caminho": "/exportacao/avaliacoes?formato=csv&coloniaId=…" }
→ 200 { "url": "/exportacao/avaliacoes?formato=csv&coloniaId=…&download=<token>",
        "expiraEm": "2026-12-17T12:01:00.000Z" }
```

- **Caminhos aceitos:** os `GET` de `/exportacao/` `colonias`, `avaliacoes`,
  `producoes`, `historico-status`, `protocolos`, `backup` e `fotos`, com a
  consulta opcional. Outro caminho (importar, sync, usuários, parâmetros…), `..`,
  um `download` já na consulta ou um caractere fora de
  `A-Z a-z 0-9 - . _ ~ % ! $ & ( ) * + , ; = : @ / ?` (fragmento `#`, espaço,
  aspas, `<`, `>`, crase, acentos: o navegador os recodificaria ao abrir o link,
  que deixaria de bater com o assinado; mande-os já em `%XX`): 400 *"Este
  endereço não pode ser baixado por link."*, e nada é assinado. Body sem
  `caminho` texto: a mesma recusa.
- **O token** (`download=`) é um JWT assinado com o `JWT_SECRET`, com `tipo:
  "download"`, o usuário (`sub`), o caminho com a consulta exata e um `jti`. A
  `url` é o caminho pedido + `download=<token>` (com `?` ou `&`); some à frente o
  endereço da API.
- **Validade de 60 s e uso único:** o servidor guarda em memória os `jti` já
  usados até expirarem (nada vai para o banco; reiniciar o servidor esquece a
  lista, mas os links já valiam só 60 s). Abrir o mesmo link de novo, depois de
  60 s, com outro caminho ou com a consulta mudada (outro `formato`, um filtro a
  mais, outra ordem): 401 *"Link de download expirado ou já usado. Baixe de novo
  pelo app."*. Um link recusado porque o caminho ou a consulta não batem não é
  gasto. Se a conta foi apagada depois de pedir o link, também 401. Um link
  aceito é gasto antes de a exportação começar, mesmo que ela falhe em seguida
  (413 do zip, filtro inválido): para tentar de novo, baixe outra vez pelo app.
- **Sem retomada:** o servidor não atende `Range`, e o link é de uso único. Um
  download interrompido (conexão caída, aba fechada) não continua de onde parou:
  recomece pelo app, que pede um link novo.
- **Resposta:** os mesmos bytes e cabeçalhos do `GET` com o Bearer. Uma falha no
  download por link (o 401 acima, 413 do zip de fotos, filtro inválido) volta em
  `text/plain`, sem `Content-Disposition`, como uma frase legível na aba:
  *"Não foi possível baixar: <mensagem>"*.
- **Separação dos tokens:** o token de download não vale como Bearer em nenhuma
  rota (401 *"Token inválido ou expirado"*), e o token de login não vale como
  `download=` (401). Em outra rota que não um dos `GET` acima, o `download=` é
  ignorado e vale só o Bearer.
- **Log:** o valor de `download=` sai como `[redigido]` na URL do log de
  requisições.
- **Offline:** pedir o link exige login e conexão. Sem conexão, os botões do
  backup e das fotos ficam desabilitados, e os de CSV/JSON mostram o erro de
  conexão, como antes.
- **Pop-ups:** a aba é aberta depois da resposta do `POST`, não no próprio
  clique, e um navegador estrito com pop-ups (o Safari, em especial) pode
  bloqueá-la. Nesse caso o app mostra *"O navegador bloqueou a aba do download.
  Permita pop-ups para este site e tente de novo."*. A conferência no celular
  está em "No celular" (passo 5) de `docs/demonstracao-offline.md`.
- A exportação de parâmetros (`GET /parametros/exportar`, arquivo pequeno)
  continua pelo `fetch` com o Bearer.

### Convenções do CSV

- RFC 4180: separador vírgula, fim de linha CRLF, aspas duplas quando o campo
  contém vírgula, aspas ou quebra de linha.
- UTF-8 **sem BOM**. No Excel, abra por *Dados → De Texto/CSV* e escolha UTF-8.
- Datas em ISO 8601, **UTC** (`2026-09-24T14:30:00.000Z`).
- Decimal com ponto. Valor ausente = campo vazio (`NA` no R, `NaN` no pandas).
- Nomes de coluna em `snake_case`.

```r
# R
av <- readr::read_csv("corbicula_avaliacoes_2026-09-24.csv")
```
```python
# Python
av = pd.read_csv("corbicula_avaliacoes_2026-09-24.csv", parse_dates=["data_avaliacao"])
```

### JSON

`{ "metadados": {...}, "dados": [ ...mesmas linhas do CSV... ] }`.
Os `metadados` trazem fonte, versão da API, data da exportação, filtros aplicados,
total de registros e o bloco `metodologia` (abaixo). O dataset leva junto a
descrição de como foi calculado.

---

## Dicionário de dados

### colonias

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| colonia_id | UUID | Identificador da colônia |
| codigo | texto | Código `[KEW]-[NNN]` gerado automaticamente (ex.: `TETRANGU-001`) |
| status | texto | `ativa`, `inativa`, `morta` |
| status_desde | data-hora | Data em que o usuário percebeu a mudança para o status atual (padrão: o momento do registro; numa mudança feita offline, o momento da operação no aparelho). Nunca no futuro nem antes do dia de entrada. Numa colônia cadastrada já inativa/morta (desde 07/12/2026), é a data informada no cadastro ou, só com o motivo, o momento do registro. Vazio = não registrado (colônia nunca mudou de status nem teve o status corrigido desde 06/11/2026, ou foi cadastrada já inativa/morta sem data nem motivo) |
| motivo_status | texto | Motivo da mudança para o status atual (vocabulário abaixo). Vazio = não registrado |
| motivo_status_detalhe | texto | Texto livre (acompanha `outro`) |
| classe_motivo_status | texto | `evento` ou `censura` (vocabulário abaixo); vazio sem motivo ou com motivo sem classe |
| especie_codigo | texto | Código Kew da espécie (vazio se não identificada) |
| especie_nome_cientifico / especie_nome_popular | texto | Da tabela de espécies |
| data_entrada | data-hora | Entrada da colônia no meliponário |
| origem | texto | `captura`, `compra`, `divisao`, `resgate` |
| tipo_caixa | texto | `INPA`, `PNN`, `Schenck`, `tronco`, `outro` |
| caixa_altura / caixa_largura / caixa_profundidade | número | Dimensões informadas pelo usuário (unidade não padronizada no app) |
| localizacao | texto | Descrição livre da posição |
| latitude / longitude | número | Graus decimais (WGS84) |
| colonia_mae_id / colonia_mae_codigo | UUID / texto | Genealogia (divisão) |
| colonia_doadora_campeiras_id / colonia_doadora_campeiras_codigo | UUID / texto | Divisão: outra colônia que doou campeiras (opcional) |
| frequencia_inspecao_dias | inteiro | Intervalo sugerido entre inspeções desta colônia (vazio = preferência geral do usuário). Sugestão de manejo |
| n_avaliacoes / n_producoes | inteiro | Contagens |
| observacoes | texto | Livre |
| registrado_em / atualizado_em | data-hora | Auditoria |

### avaliacoes (formato longo)

Cada avaliação gera **uma linha por parâmetro avaliado**. Os campos da avaliação
se repetem nessas linhas. É o formato *tidy* (pronto para `group_by`/pivot).

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| avaliacao_id | UUID | Identificador da avaliação |
| colonia_id / colonia_codigo / especie_codigo | | Colônia avaliada |
| data_avaliacao | data-hora | Momento da inspeção (UTC) |
| motivo_inspecao | texto | Por que a inspeção aconteceu (vocabulário abaixo). Vazio = não registrado |
| motivo_inspecao_detalhe | texto | Texto livre (acompanha `outro`) |
| duracao_minutos | inteiro | Opcional |
| temperatura_c | número | °C, 1 casa decimal |
| umidade_pct | número | Umidade relativa, % |
| condicao_climatica | texto | `ensolarado`, `nublado`, `chuvoso` |
| clima_fonte | texto | Procedência do clima: `api_previsao`, `api_historico`, `digitado` (vocabulário abaixo). Vazio = sem clima ou avaliação anterior a 06/11/2026 (não registrado). Editar `data_avaliacao` para outra hora UTC apaga o clima da API e o busca de novo para a nova data (desde 04/12/2026); se a busca falhar, fica vazio. *Limite:* uma avaliação com a data editada **antes** de 04/12/2026 pode ter mantido o clima (e a `clima_fonte` `api_*`) da data/hora original; esses registros não são identificáveis nem reconstituídos |
| score_geral | inteiro | 0–100 (ver metodologia) |
| status_geral | texto | `excelente`, `boa`, `atencao`, `critica` |
| n_parametros | inteiro | Nº de parâmetros na avaliação (denominador do score) |
| protocolo_hash | texto | SHA-256 (hex) do protocolo vigente na avaliação (ver metodologia e `/exportacao/protocolos`). Vazio = avaliação anterior a 06/11/2026. *Limites:* (a) uma avaliação feita offline recebe o protocolo vigente quando é sincronizada, não o do momento da inspeção; (b) uma edição que muda o conjunto de parâmetros registra os critérios vigentes na hora da edição para **todos** os parâmetros da avaliação, inclusive os que já estavam nela |
| parametro_id / parametro_nome | UUID / texto | Parâmetro avaliado (definido pelo usuário) |
| classificacao | texto | `bom`, `medio`, `ruim` |
| classificacao_pontos | inteiro | 100 / 50 / 0 |
| valor_numerico | inteiro | Opcional, se o usuário registrou uma contagem |
| observacoes_parametro | texto | Livre |
| observacoes_gerais | texto | Livre |
| acoes_tomadas | texto | Lista separada por ` \| ` |
| motivos_acoes | texto (CSV) / objeto (JSON) | CSV: lista **paralela** a `acoes_tomadas` (mesma ordem, mesmo separador) com o motivo de cada ação (`preventiva` ou `resposta_problema`), item vazio na ação sem motivo; campo vazio = nenhum motivo registrado. JSON: o mapa `{ "<ação>": "<motivo>" }` (só as ações com motivo), ou `null` |
| registrado_em | data-hora | Quando o registro foi criado no sistema |

### producoes

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| producao_id | UUID | Identificador da colheita |
| colonia_id / colonia_codigo / especie_codigo | | Colônia de origem |
| data_colheita | data-hora | UTC |
| tipo_produto | texto | `mel`, `polen`, `propolis`, `cera` |
| quantidade | número | Na unidade da coluna seguinte |
| unidade | texto | `ml` (volume) ou `g` (massa) |
| cor / aroma / sabor | texto | Características sensoriais (opcionais) |
| n_fotos | inteiro | Fotos vinculadas |
| observacoes | texto | Livre |
| registrado_em | data-hora | Auditoria |

### historico-status

Uma linha por mudança efetiva de status de colônia, registrada a partir de
06/11/2026. Mudanças anteriores não foram registradas e **não são
reconstituídas**: para elas só existe o status atual em `colonias`.

| Coluna | Tipo | Descrição |
|--------|------|-----------|
| historico_id | UUID | Identificador da entrada |
| colonia_id / colonia_codigo / especie_codigo | | Colônia |
| status_anterior / status_novo | texto | `ativa`, `inativa`, `morta`. `status_anterior` vazio = primeira entrada, sem status anterior conhecido: (a) registrada na criação de colônia já inativa/morta, com a data e/ou o motivo informados no cadastro (desde 07/12/2026); `status_novo` é o status do cadastro; ou (b) nascida de uma correção numa colônia que ainda não tinha histórico (cadastrada já inativa/morta sem data nem motivo, ou que mudou de status antes de 06/11/2026); `status_novo` é o status que ela tinha na correção |
| data_percebida | data-hora | "Data em que percebi" a mudança (padrão: o dia do registro). É um limite superior da data real; o limite inferior vem da última inspeção com a colônia ativa |
| motivo | texto | Vocabulário abaixo. Vazio = não registrado |
| motivo_detalhe | texto | Texto livre |
| classe_motivo | texto | `evento` ou `censura`; vazio sem motivo ou com motivo sem classe |
| registrado_em | data-hora | Quando a mudança foi registrada no sistema |
| atualizado_em | data-hora | Última alteração da entrada; difere de `registrado_em` quando a entrada foi corrigida |

Uma correção (motivo ou data trocados sem mudar o status) altera a última
entrada, não cria outra; o valor anterior não é guardado (`atualizado_em` indica
que houve correção). Sem nenhuma entrada, a correção cria a primeira (com
`status_anterior` vazio); se ela não traz data, `data_percebida` é o
`status_desde` que a colônia já tinha ou, sem ele, o momento da correção.
Uma colônia cadastrada já inativa/morta com data ou motivo (desde 07/12/2026)
ganha a primeira entrada no próprio cadastro, também com `status_anterior`
vazio; só com o motivo, `data_percebida` é o momento do registro (no cadastro
feito offline, o da operação no aparelho). Cadastrada sem data nem motivo, não
ganha entrada.

*Limite para análise de sobrevivência:* uma entrada seguida de outra com motivo
`correcao_registro` foi um registro errado (a colônia não chegou a mudar de
status), e o par deve ser **anulado**: não conte a primeira como evento nem
como censura.

### protocolos (JSON)

`{ metadados, dados: [{ protocoloId, hash, templateCodigo, templateVersao, nAvaliacoes, criadoEm, conteudo }] }`.
`conteudo` é o objeto canônico `{ versao: 1, itens: [{ nome, criterioBom, criterioMedio, criterioRuim, especieCodigo }] }`
(ver metodologia). Junte com `avaliacoes` por `protocolo_hash` = `hash`.

### Vocabulários

Códigos estáveis em `snake_case` (fonte única: `app/backend/src/shared/vocabularios.ts`).
Código fora da lista é recusado pela API (400). Todos os campos são opcionais.

**Motivo da mudança de status** (`motivo_status`, `motivo`). Cada código só vale
para o status novo indicado; `outro` vale para qualquer um.

| Status novo | Código | Rótulo | Classe |
|---|---|---|---|
| morta | `fome_escassez` | Fome / falta de alimento | evento |
| morta | `frio` | Frio | evento |
| morta | `pragas_predadores` | Pragas ou predadores (forídeos, formigas...) | evento |
| morta | `intoxicacao_suspeita` | Intoxicação suspeita (agrotóxico) | evento |
| morta | `orfandade` | Sem rainha / orfandade | evento |
| morta | `falha_divisao` | Divisão não vingou | evento |
| morta | `desconhecida` | Causa desconhecida | evento |
| inativa | `abandono` | A colônia abandonou a caixa | evento |
| inativa | `roubo_perda` | Roubo ou perda da caixa | censura |
| inativa | `venda_doacao` | Venda ou doação | censura |
| inativa | `uniao` | Unida a outra colônia | censura |
| ativa | `recuperada` | Voltou a ser ativa | — |
| ativa | `correcao_registro` | Correção de registro | — |
| qualquer | `outro` | Outro (texto) | conforme o status: morta = evento, inativa = censura, ativa = — |

**Evento** é desfecho (morte, perda da colônia); **censura** é saída do manejo
(venda, doação, união, roubo): a análise de sobrevivência para de acompanhar a
colônia sem que ela tenha morrido. `outro` em `inativa` é classificado como
censura porque a única inativação que é evento (`abandono`) tem código próprio;
confira `motivo_detalhe` antes de usar essas linhas.

**Motivo da inspeção** (`motivo_inspecao`): `rotina` (Rotina),
`problema_observado` (Algo chamou atenção), `retorno_acao` (Retorno após uma
ação), `outro` (texto em `motivo_inspecao_detalhe`).

**Motivo da ação** (`motivos_acoes`): `preventiva` (calendário, estação, rotina)
ou `resposta_problema` (resposta a um problema observado).

**Procedência do clima** (`clima_fonte`), definida pelo sistema:
`api_previsao` (Open-Meteo Forecast), `api_historico` (Open-Meteo Archive/ERA5),
`digitado` (o usuário informou ou alterou algum dos três campos de clima; um valor
da API editado vira `digitado`; reenviar o mesmo valor não muda a procedência).
Vazio = sem clima, ou avaliação anterior a 06/11/2026.

### backup (JSON)

`metadados`, `usuario` (sem senha, com meliponário), `parametros` (com critérios
por espécie), `colonias`, `avaliacoes` (com parâmetros), `producoes`, `fotos`
(metadados + `url`), `historicoStatus` e `protocolos`. Os campos que o banco guarda como JSON em texto já saem
convertidos em objeto. Os arquivos de imagem **não** entram no JSON: vêm à
parte, em `GET /exportacao/fotos` (abaixo).

### fotos (zip)

`GET /exportacao/fotos` gera `corbicula_fotos_<AAAA-MM-DD>.zip` com as imagens
de **todas** as fotos da conta que já estão no servidor (as mesmas do `fotos` do
backup), como foram enviadas, sem recompressão (método *store*). Fotos que ainda
estão só no aparelho (não sincronizadas) não entram: a tela avisa quantas.

```
corbicula_fotos_2026-12-14.zip
├── TETRANGU-001/
│   ├── 2026-03-15_avaliacao.jpg
│   ├── 2026-03-15_avaliacao_Fluxo-de-entrada.jpg
│   ├── 2026-03-15_avaliacao_Fluxo-de-entrada-2.jpg
│   ├── 2026-04-02_colheita_mel.jpg
│   └── 2026-11-20_colonia.jpg
└── fotos.json
```

- **Uma pasta por colônia**, com o código dela.
- **Nome do arquivo:** `AAAA-MM-DD_tipo[_parâmetro|_produto].<ext>`. `tipo` =
  `avaliacao` (data da avaliação; com o nome do parâmetro quando a foto é de um
  parâmetro avaliado), `colheita` (data da colheita e o produto) ou `colonia`
  (foto só da colônia; data do envio). Datas em UTC, como nos CSVs. Os nomes
  saem sem acentos e só com letras, dígitos, `_` e `-` (`População` →
  `Populacao`); repetidos ganham `-2`, `-3`…. Dentro da pasta, as fotos são
  ordenadas pela data do nome (avaliação, colheita ou envio) e, na mesma data,
  pelo momento do envio: o primeiro enviado fica sem sufixo. A extensão é a do
  arquivo guardado (`jpg`, `png` ou `webp`; `bin` se o tipo não for reconhecido).
- **Arquivo que não está no servidor** (registro sem o arquivo no disco) fica de
  fora e é listado em `ausentes`; a exportação não falha por isso.
- **Limites do formato** (zip sem ZIP64): até 65 535 arquivos e 4 GB no total.
  Acima, 413 *"Fotos demais para um zip só: …"*, sem enviar nada.

`fotos.json`, o último arquivo do zip, liga cada imagem ao registro e traz o que
uma restauração das fotos precisa para achar o registro numa conta com ids novos
(código da colônia, data da avaliação ou da colheita, nome do parâmetro, produto):

```json
{
  "metadados": { "fonte": "Corbicula", "recurso": "fotos", "totalRegistros": 1, "...": "..." },
  "fotos": [
    {
      "arquivo": "TETRANGU-001/2026-03-15_avaliacao_Fluxo-de-entrada.jpg",
      "id": "…", "legenda": null, "tamanhoKb": 184, "createdAt": "2026-03-15T10:12:00.000Z",
      "colonia": { "id": "…", "codigo": "TETRANGU-001" },
      "avaliacao": { "id": "…", "dataAvaliacao": "2026-03-15T10:00:00.000Z" },
      "parametro": { "id": "…", "nome": "Fluxo de entrada", "avaliacaoParametroId": "…" },
      "colheita": null
    }
  ],
  "ausentes": []
}
```

| Campo | Descrição |
|-------|-----------|
| `arquivo` | Caminho da imagem dentro do zip |
| `id` / `legenda` / `tamanhoKb` / `createdAt` | Do registro da foto (o `id` é o mesmo do `fotos` do backup) |
| `colonia` | `{ id, codigo }` |
| `avaliacao` | `{ id, dataAvaliacao }`, ou `null` (foto que não é de avaliação) |
| `parametro` | `{ id, nome, avaliacaoParametroId }`: o parâmetro (id do parâmetro e o do parâmetro avaliado), ou `null` |
| `colheita` | `{ id, dataColheita, tipoProduto }`, ou `null` |

`ausentes` tem os mesmos campos, sem `arquivo` e com a `url` do registro.
`metadados.totalRegistros` conta as fotos que entraram no zip. O zip volta para
uma conta restaurada por `POST /exportacao/fotos/importar` (abaixo).

### Restaurar o backup

`POST /exportacao/backup/importar` recebe o próprio arquivo de
`GET /exportacao/backup` (corpo JSON, até 50 MB; acima, 413) e o grava na conta
autenticada. Na tela: *Configurações → Exportar e restaurar dados → Restaurar
backup* (só online e com a fila do aparelho vazia; depois de gravar, o app faz
uma carga completa da cópia local).

- **Só em conta vazia:** sem colônias, avaliações nem colheitas (parâmetros e
  meliponário podem existir). Senão, 409 *"Só dá para restaurar um backup numa
  conta sem colônias, avaliações nem colheitas."*
- **Tudo ou nada:** o arquivo inteiro é validado antes de gravar, e a gravação é
  uma transação só. Arquivo de outro tipo (parâmetros, CSV, `metadados.fonte`
  ≠ `Corbicula` ou `recurso` ≠ `backup`): 400 *"Este arquivo não é um backup do
  Corbicula."*. Campo inválido ou relação quebrada (avaliação de colônia que não
  está no arquivo, parâmetro avaliado sem par, id ou código repetido): 400 com
  `detalhes: [{ campo, mensagem }]`, a mensagem começando pelo registro e campo
  (`avaliacoes[1].coloniaId: …`).
- **Nada é recalculado:** códigos das colônias, datas, score e status das
  avaliações, clima e `clima_fonte` (sem nova busca na Open-Meteo), protocolo,
  motivos e histórico de status entram como vieram.
- **Ids novos** para todos os registros, com as relações remapeadas. `createdAt`
  (`registrado_em`) é o original; `updatedAt` (`atualizado_em`) é o momento da
  restauração, para o PWA baixar tudo. Exceção: no histórico de status o
  `updatedAt` original é mantido, porque indica uma entrada corrigida.
- **Parâmetros** casados pelo nome sem diferenciar maiúsculas/acentos (a regra da
  importação de parâmetros): o que a conta já tem fica com os critérios dela
  (reativado se o do backup estava ativo); os demais são criados com os critérios
  do backup, inclusive os inativos referenciados por avaliações. Conta sem
  parâmetros recebe a ordem do backup.
- **Espécies** pelo código Kew. Código fora do catálogo desta instalação: a
  colônia entra sem espécie (o código dela é mantido) e o critério por espécie é
  ignorado; os dois aparecem no resumo.
- **Protocolos** casados pelo `hash` com os que a conta já tem; os demais são
  gravados como vieram.
- **Meliponário:** o da conta é mantido; sem ele, entra o do backup.
- **Fotos** não entram (os arquivos não estão no JSON); o resumo diz quantas.
  As imagens vêm à parte: baixe o zip da conta antiga em `GET /exportacao/fotos`
  e, depois de restaurar o backup, importe-o (ver "Restaurar as fotos").
- Alertas resolvidos e preferências não estão no backup. E-mail, nome e senha da
  conta nunca mudam.

Resposta (resumo):

```json
{
  "colonias": 4, "avaliacoes": 3, "producoes": 2, "historicoStatus": 2,
  "protocolos": { "criados": 3, "existentes": 0 },
  "parametros": { "criados": ["Sanidade"], "existentes": ["População"], "reativados": [] },
  "meliponario": "importado",
  "fotosNaoImportadas": 1,
  "especiesIgnoradas": [], "coloniasSemEspecie": []
}
```

`meliponario` = `importado`, `mantido` (a conta já tinha) ou `ausente` (nem a
conta nem o backup tinham).

### Restaurar as fotos

`POST /exportacao/fotos/importar` (multipart/form-data, campo `arquivo`) recebe o
zip de `GET /exportacao/fotos` e liga cada imagem ao registro da conta
autenticada. Uso típico: restaurar o backup numa conta nova e, em seguida, o zip
de fotos da conta antiga. Na tela: *Configurações → Exportar e restaurar dados →
Restaurar fotos (zip)* (só online).

- **Só em conta sem fotos.** Senão, 409 *"A conta já tem fotos: restaurar só é
  possível numa conta sem fotos."*, sem receber o zip; a conferência se repete
  dentro da transação.
- **Formato aceito:** o zip do Corbicula ou o mesmo conteúdo recompactado por
  outro programa (entradas *store* ou *deflate*), desde que traga o `fotos.json`
  (na raiz ou numa pasta só, se o conteúdo foi compactado dentro de uma pasta;
  os caminhos do índice são relativos a ela). Até 4 GB (acima, 413). Não são
  aceitos ZIP64, zip em partes, zip com senha nem outros métodos de compressão
  (400 com a mensagem). Arquivo que não é zip ou está corrompido: 400 *"O arquivo
  não é um zip válido (ou está corrompido)."*. Zip sem o `fotos.json`, ou com
  índice inválido (outro `recurso`, foto sem `colonia.codigo`, foto com
  avaliação e colheita ao mesmo tempo, parâmetro sem avaliação): 400 *"O arquivo
  não é um zip de fotos do Corbicula."*. Nesses casos nada é gravado.
- **Casamento pelos dados do registro**, nunca pelos ids antigos (a conta
  restaurada tem ids novos), e só entre os registros da conta:

  | Foto de | Casada por |
  |---------|-----------|
  | colônia | `colonia.codigo` |
  | avaliação | colônia + `avaliacao.dataAvaliacao` exata (ao milissegundo) |
  | parâmetro avaliado | a avaliação acima + `parametro.nome` sem diferenciar maiúsculas/acentos (a regra da restauração do backup) |
  | colheita | colônia + `colheita.dataColheita` exata + `colheita.tipoProduto` |

- **As que casam entram; as outras ficam de fora** e voltam em `ignoradas` com o
  motivo. Nenhum registro é recriado. Motivos: `Colônia não encontrada`,
  `Avaliação não encontrada`, `Parâmetro não encontrado`, `Colheita não
  encontrada`, `Mais de um registro igual` (duas avaliações da colônia na mesma
  data, duas colheitas iguais...), `Arquivo ausente no zip`, `Tipo de arquivo
  inválido (aceitos: JPEG, PNG e WebP)`, `Arquivo maior que 5 MB` e `Arquivo
  corrompido no zip` (CRC ou tamanho não conferem).
- **Cada imagem:** lida uma por vez, com teto de 5 MB descomprimida (o mesmo de
  `POST /fotos`) e CRC conferido; o tipo (JPEG, PNG ou WebP) vem dos bytes
  iniciais, não da extensão do nome (uma imagem PNG salva como `.jpg` volta como
  `.png`). Id e nome do arquivo novos, gerados no servidor. `legenda` e
  `createdAt` vêm do índice (valores registrados, como no backup); `tamanhoKb` é
  recalculado. A foto de um parâmetro também é ligada à avaliação e à colônia.
- **Tudo ou nada na gravação:** os arquivos são gravados antes, e as linhas numa
  transação só; se ela falhar, os arquivos gravados são apagados. O zip enviado
  fica num arquivo temporário sob `UPLOADS_DIR/tmp` (nunca inteiro na memória;
  essa pasta não é servida em `/uploads/`) e é apagado ao fim, com sucesso ou
  erro. Um temporário de importação interrompida (o servidor parou no meio) com
  mais de 24 h é apagado na próxima importação.
- O arquivo tem de vir no campo `arquivo`; em outro campo, 400. O `fotos.json`
  pode ter BOM (gravado por um editor de texto). Um extra ZIP64 numa entrada
  pequena (valores reais nos campos de 32 bits) é ignorado; só é ZIP64 (400)
  quando o zip precisa dele de fato.

Resposta:

```json
{
  "importadas": 5,
  "ignoradas": [{ "arquivo": "COL-001/2026-04-01_avaliacao.jpg", "motivo": "Avaliação não encontrada" }],
  "ausentesNaExportacao": 1
}
```

`ausentesNaExportacao` = tamanho da lista `ausentes` do índice: fotos cujo
arquivo já não estava no servidor quando o zip foi exportado. Não estão no zip e
não voltam (0 quando o índice não tem a lista).

*Limite:* uma avaliação ou colheita editada depois do backup (outra data ou
produto), ou um parâmetro renomeado (além de maiúsculas e acentos), não casa e fica de fora: o casamento é
exato, para nunca ligar uma foto ao registro errado.

### parâmetros (JSON reimportável)

`GET /parametros/exportar` gera `corbicula-parametros-<AAAA-MM-DD>.json`, aceito
de volta por `POST /parametros/importar` (`{ "modo": "mesclar" | "substituir", "dados": <arquivo> }`).
Serve para documentar e compartilhar o **protocolo de coleta**: quem importa
avalia com os mesmos critérios.

```json
{
  "formato": "corbicula-parametros",
  "versao": 1,
  "exportadoEm": "2026-11-03T22:00:00.000Z",
  "metodologia": "…",
  "parametros": [
    {
      "nome": "Sanidade", "ativo": true,
      "criterioBom": "…", "criterioMedio": "…", "criterioRuim": "…",
      "criteriosEspecie": [{ "especie": "TETRANGU", "criterioBom": "…", "criterioMedio": "…", "criterioRuim": "…" }]
    }
  ]
}
```

- `especie` é o código Kew (estável entre instalações; o UUID não é). Códigos
  desconhecidos são ignorados e listados na resposta (`especiesIgnoradas`).
- Ao importar, parâmetro com o mesmo nome (sem diferenciar maiúsculas/acentos)
  **mantém os critérios do usuário** — o arquivo nunca altera o significado de
  avaliações já feitas. "substituir" desativa (não exclui) os que ficam de fora.
- Templates prontos: `GET /parametros/templates` (cada um com `versao`).

---

## Metodologia

**Score da avaliação**

```
score_geral = round((n_bom × 100 + n_medio × 50 + n_ruim × 0) / n_parametros)
80–100 excelente | 60–79 boa | 40–59 atencao | 0–39 critica
```

Os parâmetros e seus critérios Bom/Médio/Ruim são definidos por cada usuário,
então scores de usuários diferentes só são comparáveis se usarem o mesmo conjunto
de parâmetros. Para análises entre meliponários, prefira as colunas
`parametro_nome` + `classificacao`, e compare apenas avaliações com o mesmo
`protocolo_hash`.

**Protocolo da avaliação.** Ao criar a avaliação, o servidor registra o protocolo
vigente: os parâmetros avaliados e o texto dos critérios Bom/Médio/Ruim
aplicados, já com o critério específico da espécie da colônia quando existe. O
conteúdo canônico é `{ versao: 1, itens }`, com `itens` = esses parâmetros
ordenados pelo nome normalizado (minúsculas, sem acentos), cada item com
`{ nome, criterioBom, criterioMedio, criterioRuim, especieCodigo }`
(`especieCodigo` vazio quando vale o critério genérico). Cada texto entra em
Unicode NFC e sem espaços nas pontas, para que o mesmo texto visível (acento
composto ou decomposto, espaço sobrando) dê o mesmo hash. `hash` = SHA-256 do
`JSON.stringify` desse objeto. Não entram ids nem a ordem dos parâmetros, então
o mesmo hash indica os mesmos critérios em qualquer meliponário. `versao` muda
se a forma canônica mudar; hashes de versões diferentes não se comparam.
Avaliações com o mesmo conteúdo compartilham o protocolo.
- Editar um critério depois **não** altera o protocolo de avaliações já feitas;
  a próxima avaliação recebe outro protocolo. Um "Bom" de antes e um de depois da
  mudança têm hashes diferentes.
- Na edição de uma avaliação, o protocolo só é resolvido de novo quando muda o
  conjunto de parâmetros avaliados, com os critérios vigentes no momento da
  edição para todos os parâmetros (inclusive os que já estavam na avaliação).
- Uma avaliação feita offline recebe o protocolo vigente quando é sincronizada.
  Se os critérios mudaram entre a inspeção e a sincronização, o protocolo
  registrado é o novo.
- `templateCodigo`/`templateVersao` são preenchidos quando o conjunto avaliado tem
  exatamente os parâmetros de um template publicado (`GET /parametros/templates`),
  com os mesmos textos; vale a maior versão compatível. Avaliar só parte de um
  template não conta como o template.
- Avaliações anteriores a 06/11/2026 ficam sem protocolo: não se sabe quais
  critérios estavam vigentes.

**Motivos e mortalidade.** O motivo da inspeção e o motivo de cada ação existem
para separar o efeito de uma ação da regressão à média: uma colônia inspecionada
porque `problema_observado` tende a melhorar na inspeção seguinte mesmo sem ação.
Compare antes/depois só dentro do mesmo motivo. Para mortalidade, use
`historico-status` (data percebida + classe), não a contagem de colônias com
status `morta`, e anule as entradas desfeitas por uma seguinte com
`correcao_registro`. Motivos nunca entram no score. Ver o segundo eixo de
`docs/efetividade.md`.

**Clima.** Quando o usuário não informa, `temperatura_c`, `umidade_pct` e
`condicao_climatica` vêm da [Open-Meteo](https://open-meteo.com) para a hora UTC
da avaliação, na coordenada da colônia (fallback: meliponário). Avaliações até 5
dias atrás usam a Forecast API; as mais antigas usam a Archive API (reanálise
ERA5). `condicao_climatica` é derivada do código WMO 4677 (0–1 ensolarado;
2–3, neblina e neve nublado; garoa, chuva, pancadas e trovoadas chuvoso). Dados
climáticos: Open-Meteo.com, licença CC BY 4.0.
A coluna `clima_fonte` indica a procedência de cada avaliação (desde
06/11/2026). Quando o usuário informa o clima, a API não sobrescreve.
Desde 04/12/2026, editar a data de uma avaliação para outra hora UTC apaga o
clima da API e o busca de novo para a nova data (mesma regra pela rota REST e
pelo `/sync`); clima digitado é mantido. Se a busca falhar ou não houver
coordenada, a avaliação fica sem clima: nunca com o clima de outro momento.
Avaliações com a data editada antes dessa correção podem ter mantido o clima da
data original e não são reconstituídas.

**Produção.** Quantidades em unidades diferentes (ml × g) nunca são somadas:
converter volume em massa exige a densidade medida. O resumo
(`GET /producoes/resumo`) agrupa por (tipo_produto, unidade) e usa médias
aritméticas simples.

**Espécies.** `especie_codigo` segue o padrão Kew: 4 letras do gênero + 4 do
epíteto específico (+ `_` + 4 da subespécie). Ver `docs/especies.md`.
