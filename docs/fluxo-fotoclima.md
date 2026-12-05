# Fluxos Detalhados: Fotos Opcionais + Clima Automático

## Parte A — API Climática (Open-Meteo)

### Por que Open-Meteo para o Corbicula

- Sem chave de API, sem cadastro, sem cartão — zero fricção para projeto pessoal
- Gratuito para uso não comercial até 10.000 chamadas/dia (você nunca chegará perto)
- Arquivo histórico desde 1940 (ERA5) — permite preencher clima de avaliações passadas
- Resolução de até 1 km — precisão suficiente para um meliponário
- Usa latitude/longitude diretamente (você já tem esses campos em `colonias` e `meliponarios`)
- Licença CC BY 4.0 → **atribuição obrigatória** (creditar na tela "Sobre")

### Dois endpoints que o projeto usa

**1. Forecast API (clima atual / últimos 5 dias)**
```
https://api.open-meteo.com/v1/forecast
  ?latitude=-30.03&longitude=-51.23
  &hourly=temperature_2m,relative_humidity_2m,weather_code
  &timezone=UTC
  &past_days=5
  &forecast_days=1
```
Usar para avaliações dos **últimos 5 dias ou hoje**. O parâmetro `past_days=5`
permite recuperar dados recentes sem precisar da Archive API. `timezone=UTC`
simplifica o matching de hora (sem conversão de fuso).

**2. Archive API (histórico ERA5 — dados > 5 dias atrás)**
```
https://archive-api.open-meteo.com/v1/archive
  ?latitude=-30.03&longitude=-51.23
  &start_date=2026-03-15&end_date=2026-03-15
  &hourly=temperature_2m,relative_humidity_2m,weather_code
  &timezone=UTC
```
Usar para avaliações **mais antigas que 5 dias** (dados ERA5 desde 1940).
Também usado para preencher retrospectivamente avaliações offline sincronizadas.

### Variáveis relevantes para meliponicultura

| Variável Open-Meteo | Uso no Corbicula |
|---------------------|------------------|
| `temperature_2m` | Temperatura da inspeção → campo `temperatura` em `Avaliacao` |
| `relative_humidity_2m` | Umidade relativa → campo `umidade` em `Avaliacao` |
| `weather_code` | Mapeado para `condicaoClimatica` (ensolarado/nublado/chuvoso) |
| `wind_speed_10m` | Não implementado no MVP — possível futuro para análise comportamental |

### Mapeamento de weather_code → condicao_climatica

O código WMO do Open-Meteo é numérico. Mapear para os valores que o
sistema já usa:
- 0 → ensolarado (céu limpo)
- 1, 2, 3 → parcialmente nublado / nublado
- 45, 48 → neblina
- 51–67, 80–82 → chuvoso
- 71–77, 85, 86 → neve (raro no RS, mas cobre)
- 95–99 → tempestade

### Estratégia de captura (o ponto-chave da efetividade)

O objetivo é **atrito zero**: o usuário nunca digita clima manualmente.

```
POST /colonias/:id/avaliacoes
      │
      ▼ Avaliação salva → resposta 201 retornada imediatamente
      │
      ▼ (void — assíncrono, não bloqueia)
      enriquecerComClima(avaliacaoId, coloniaId, dataAvaliacao)
      │
      ├─ Busca lat/lon da colônia
      │  └─ Fallback: lat/lon do meliponário do usuário
      │  └─ Sem coordenadas → encerra silenciosamente
      │
      ├─ dataAvaliacao ≤ 5 dias atrás → Forecast API (hourly + past_days)
      │  dataAvaliacao > 5 dias atrás → Archive API (ERA5)
      │
      └─ UPDATE avaliacao SET temperatura, umidade, condicaoClimatica
         (só executado se o clima continua vazio e a avaliação ainda está
          na hora UTC consultada)
```

**Edição da data (04/12/2026):** `PATCH` (ou update pelo `/sync`) que muda a
hora UTC da inspeção (`toISOString().slice(0, 13)`, a resolução da consulta)
numa avaliação cujo clima não é `digitado` grava temperatura, umidade,
condição e `climaFonte` nulos no mesmo update e dispara o mesmo
`void enriquecerComClima(...)` para a nova data. Clima digitado (antes ou no
mesmo PATCH) nunca é apagado nem buscado de novo; mesma hora UTC não muda
nada. Se a busca falhar, a avaliação fica sem clima (nunca com o de outro
momento). Uma busca anterior que ainda esteja em andamento (da criação ou de
outra edição, por exemplo create e update no mesmo `/sync`) não grava: o
`UPDATE` do enriquecimento exige que a `dataAvaliacao` continue na hora UTC
consultada. Regra em `avaliacoesService.atualizar` e `enriquecerComClima`.

**Regra de ouro:** clima é sempre *enriquecimento automático*, nunca
requisito. Se a API falhar ou não houver coordenada, a avaliação já está
salva e os campos ficam nulos (editáveis como fallback). Nenhum erro
é propagado ao cliente.

### Onde fica no backend (Node.js)

Implementado em `src/services/weather.service.ts`:

```
src/services/weather.service.ts
  - buscarClima(lat, lon, dataHora)         → entry point público; roteia para Forecast ou Archive
  - buscarPrevisao(lat, lon, dataHora)      → Forecast API (≤ 5 dias)
  - buscarArquivo(lat, lon, dataHora)       → Archive API (> 5 dias)
  - mapearWMO(code)                         → "ensolarado" | "nublado" | "chuvoso"
  - enriquecerComClima(avaliacaoId, coloniaId, dataAvaliacao) → orquestra tudo + UPDATE no banco
```

Fluxo de integração: `avaliacoes.service.ts` salva a avaliação → dispara
`void enriquecerComClima(...)` de forma assíncrona → `weather.service.ts`
busca coordenadas, chama a API e atualiza o registro. Sem controller no meio —
o projeto usa arquitetura modular sem camada de controller separada.

### Cache para economizar chamadas

Clima do mesmo ponto + mesma hora não muda. Cachear por
(lat arredondada, lon arredondada, hora) evita chamadas repetidas quando
várias colônias do mesmo meliponário são avaliadas na mesma manhã.
Uma tabela simples ou cache em memória resolve. Reduz drasticamente o
volume de chamadas (uma manhã inteira de inspeções = 1 chamada, não 20).

### Atribuição obrigatória

Adicionar na tela "Sobre" ou rodapé:
"Dados meteorológicos por Open-Meteo.com (CC BY 4.0)"

---

## Parte B — Fotos como Opcional

### Princípio de design

Foto é a funcionalidade de **maior atrito** do sistema. Decisão:
mantê-la existente mas **nunca no caminho crítico**. O usuário que quer
documentar consegue; o usuário apressado nunca é bloqueado por ela.

### Mudança de conceito: "por parâmetro" → "por inspeção"

O modelo original permitia foto em cada parâmetro (3–8 fotos por
inspeção = irreal). Novo padrão:

- **1 foto-resumo opcional por inspeção** (o caso comum, baixo atrito)
- Foto por parâmetro **continua possível no schema**, mas escondida atrás
  de um "＋ adicionar foto" discreto (para o power user documentar uma
  praga específica, por exemplo)

O schema (tabela `fotos` com 4 FKs opcionais: colônia, avaliação, parâmetro
avaliado e colheita) **suporta todos os casos**. É só uma decisão de interface,
não de banco. A colheita (tela 26) também aceita 1 foto opcional via `producaoId`.

### Onde a foto aparece no fluxo de avaliação

```
Step 1: Selecionar colônia
Step 2: Dados da inspeção (clima já vem automático)
Step 3: Avaliar parâmetros (Bom/Médio/Ruim)  ← núcleo, rápido
        └─ cada parâmetro tem "＋ foto" discreto (opcional, recolhido)
Step 4: Observações gerais
        └─ "📷 Adicionar foto da inspeção" (1 toque, opcional)
Step 5: Ações tomadas
Step 6: Salvar  ← nunca exige foto
```

A foto **nunca** tem asterisco de obrigatório. O botão de salvar nunca
fica desabilitado por falta de foto.

### Tratamento técnico para reduzir atrito

**1. Compressão no cliente antes do upload**
Foto de celular tem 3–8 MB. Comprimir para ~200–500 KB no navegador
(antes de enviar) torna o upload rápido mesmo em 3G/4G fraco no campo.
Bibliotecas: `browser-image-compression` ou canvas nativo.

**2. Upload em background / offline-friendly**
No modo offline (PWA), a foto comprimida fica no IndexedDB (store `fotos`,
separado da fila de operações) e sobe por `POST /fotos` depois do `POST /sync`,
quando o registro a que ela pertence já existe no servidor. Se o envio falhar,
o registro continua sincronizado e a foto tenta de novo (implementado em
`services/offline/fotos.ts`, 10/11/2026).
O usuário não espera o upload terminar para continuar.
Ordem ao reconectar: primeiro `POST /sync` (cria colônias/avaliações/colheitas
com os UUIDs gerados no cliente); depois cada foto via `POST /fotos`
referenciando esses mesmos UUIDs.
Envio idempotente (05/12/2026): a foto também tem um id gerado no aparelho, uma
vez só, antes da primeira tentativa (o envio online e a cópia guardada depois de
uma falha transitória usam o mesmo), e ele vai no campo `id` do multipart. Se a
resposta se perde depois de o servidor gravar, o reenvio do mesmo id, pelo mesmo
usuário e para o mesmo vínculo (o resolvido, com as FKs derivadas), volta **200**
com a foto existente, sem linha nem arquivo novos (a legenda do reenvio é
ignorada), e a foto sai do aparelho; foto nova volta **201**. O mesmo id com
outro vínculo, ou id de foto de outra conta, volta **409** "Já existe um registro
com este id." (sem nada da foto existente; no app a foto para como recusada).
As validações (formato, tamanho, vínculos e posse) vêm antes: o reenvio de uma
foto cujo registro foi excluído continua 404. Dois envios simultâneos do mesmo
id: o insert do segundo falha por chave duplicada, o arquivo que ele gravou é
apagado e a mesma regra é aplicada (200 ou 409). Sem `id` (app antigo), o
servidor gera o id, como antes. Limite da transição: uma foto guardada no
aparelho antes desta versão, depois de um envio online que o servidor gravou com
o id dele, ainda pode duplicar uma vez (o id da cópia guardada é outro).

**3. Câmera direto, sem sair do fluxo**
No mobile, `<input type="file" accept="image/*" capture="environment">`
abre a câmera traseira direto. Um toque para fotografar, sem trocar de app.

### Regra de integridade da tabela fotos

Como a foto pode referenciar colônia, avaliação, parâmetro avaliado OU colheita,
`fotos.service.ts` garante (na aplicação, não no banco):
- Toda foto tem **pelo menos uma** referência (não fica órfã) → senão 400
- A referência é definida pelo contexto onde foi tirada
  (foto no step 4 → avaliacao_id; foto num parâmetro → avaliacao_parametro_id;
  foto da colheita → producao_id)
- As FKs superiores são **derivadas e conferidas**: avaliacao_parametro →
  avaliacao → colonia; producao → colonia. `colonia_id` fica sempre preenchido
  (galeria da colônia) e vínculos incoerentes ou de outro usuário são rejeitados
- Uma foto não pode apontar para avaliação e colheita ao mesmo tempo
- Se um parâmetro sair da avaliação (edição), a FK vira `NULL` e a foto continua
  ligada à avaliação

### Armazenamento local (custo zero)

Como o projeto roda em Docker local:
- Fotos vão para o volume Docker `backend_uploads` (`/app/uploads/fotos/<uuid>.<ext>`)
- Caminho público salvo em `fotos.url` (`/uploads/fotos/<uuid>.<ext>`), servido
  estaticamente pelo backend; nome UUID aleatório, não adivinhável, gerado no
  servidor (nunca o id da foto enviado pelo aparelho)
- Formatos aceitos: JPEG, PNG, WebP (HEIC deve ser convertido no cliente); limite
  de 5 MB no servidor
- Excluir foto, colônia, avaliação ou colheita remove também os arquivos do disco
- Comprimidas, ocupam pouco espaço (200 KB × milhares = alguns GB)

Se um dia for para nuvem, trocar as funções de armazenamento em
`fotos.service.ts` (`salvarArquivo`/`apagarArquivos`) por S3/Cloudinary sem
mexer no resto.

---

## Resumo das decisões

| Item | Decisão |
|------|---------|
| API de clima | Open-Meteo (sem chave, histórico desde 1940, 1km) |
| Captura de clima | Automática via lat/long; manual só como fallback |
| Clima offline | Preenchido pelo Archive API ao sincronizar |
| Cache de clima | Por (lat, lon, hora) — 1 manhã = 1 chamada |
| Fotos | Opcionais, nunca bloqueiam, 1 por inspeção como padrão |
| Foto por parâmetro | Mantida no schema, escondida atrás de botão discreto |
| Compressão | No cliente, antes do upload (~200–500 KB) |
| Foto offline | IndexedDB (store `fotos`) → `POST /fotos` depois do `/sync` |
| Atribuição | "Dados por Open-Meteo.com (CC BY 4.0)" na tela Sobre |