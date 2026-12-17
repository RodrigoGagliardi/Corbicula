# Escopo Completo - Projeto Corbicula

## 📋 Informações do Projeto

**Nome:** Corbicula  
**Tipo:** Aplicação Web Open-Source (PWA)  
**Objetivo:** Coleta e análise científica de dados de colônias de abelhas sem ferrão — voltado a academia/pesquisa, portfólio e uso público  
**Licença:** Apache 2.0  
**Tecnologia:** Node.js + Python + React + PostgreSQL  
**Ambiente:** Docker (desenvolvimento local)

---

## 🚫 Fora do Escopo (MVP)

Para manter o foco e evitar inchaço, os itens abaixo estão **explicitamente fora** do MVP:

- **Cadastro/edição de espécies pelo usuário.** A tabela `especies` é um catálogo fixo, populado por seed com as ~19 espécies do RS. O usuário apenas seleciona de uma lista; não cria nem edita espécies. Só há leitura exposta na API.
- **Cadastro de espécie por ADM.** Possibilidade em aberto para o futuro, ainda não decidida (dúvida sobre custo/benefício e risco). Não construir agora.
- **Expansão para outras regiões além do RS.** Backlog futuro.
- **Multiusuário / compartilhamento de meliponário.** Pós-MVP.
- **App mobile nativo, IoT/sensores, marketplace.** Roadmap distante (ver seção futura).

Esses itens podem ser reconsiderados em versões futuras, mas não devem influenciar decisões de arquitetura ou interface do MVP.

---

## 🎯 Visão Geral

O Projeto Corbicula é uma aplicação web gratuita e open-source (licença Apache 2.0) para coleta e análise científica de dados de abelhas sem ferrão (Meliponini), com foco no Rio Grande do Sul. Seu propósito primário é **acadêmico e de pesquisa**, servindo também como portfólio técnico do autor e como ferramenta de auxílio ao público geral (meliponicultores, conservacionistas). O sistema permite:

1. **Gestão completa de meliponários** (cadastro e monitoramento de colônias)
2. **Avaliações personalizáveis** (cada usuário define seus próprios critérios)
3. **Funcionamento offline** (PWA com sincronização automática)
4. **Análises científicas** (estatísticas, correlações e, mais tarde, predições), sempre com o tamanho da amostra e a metodologia visíveis
5. **Controle genealógico** (linhagem materna das colônias: mãe → filhas em divisões; não é genética, porque o pai é desconhecido)
6. **Padrões de manejo e sazonalidade** (quando as inspeções acontecem, variação do score nas estações, produtividade)

> **Limites do dado (06/11/2026).** Algumas promessas originais dependem de campos que o app ainda não coleta: atividade das abelhas por horário (o horário registrado é o da inspeção), velocidade de postura e idade da rainha (não há contagem de discos de cria nem eventos de rainha), diversidade genética (exige genotipagem). Elas ficam como "possível se você registrar X". O porquê de cada limite está no segundo eixo de [`efetividade.md`](efetividade.md).

---

## 👥 Público-Alvo

### Primário
- **Meliponicultores iniciantes e intermediários** (5-50 colônias)
- **Pesquisadores acadêmicos** (coleta de dados científicos)
- **Técnicos extensionistas** (EMATER, EMBRAPA)

### Secundário
- **Meliponicultores comerciais** (50+ colônias)
- **Projetos de conservação** (espécies ameaçadas)
- **Educadores** (escolas, projetos ambientais)

---

## 🎨 Personas

### Persona 1: João - Meliponicultor Iniciante
- **Idade:** 35 anos
- **Perfil:** Tem 8 colônias de jataí no quintal
- **Necessidade:** Aprender a avaliar suas colônias corretamente
- **Uso:** Avaliações mensais, consulta de histórico, alertas

### Persona 2: Dra. Ana - Pesquisadora
- **Idade:** 42 anos
- **Perfil:** Professora universitária, estuda mandaçaias
- **Necessidade:** Coletar dados padronizados para pesquisa
- **Uso:** Análises estatísticas, exportação de dados, correlações

### Persona 3: Carlos - Criador Comercial
- **Idade:** 50 anos
- **Perfil:** 120 colônias de várias espécies
- **Necessidade:** Identificar melhores matrizes, otimizar produção
- **Uso:** Controle genealógico, ranking de produtividade, divisões

---

## 🔧 Funcionalidades Detalhadas

### **MÓDULO 1: Gestão de Colônias**

#### 1.1 Cadastro de Colônias
**Descrição:** Registro completo de cada colônia no meliponário

**Campos obrigatórios:**
- Código/identificação única (ex: TETRANGU-001) — **gerado automaticamente pelo sistema** a partir do código Kew da espécie; o usuário nunca digita
- Espécie (selecionada de lista — catálogo fixo)
- Data de entrada no meliponário

**Campos opcionais:**
- Origem (captura, compra, divisão)
- Colônia-mãe (se veio de divisão)
- Colônia doadora de campeiras (se veio de divisão)
- Tipo de caixa (INPA, PNN, Schenck, tronco, outro)
- Dimensões da caixa
- Localização no meliponário
- Coordenadas GPS
- Fotos da colônia
- Observações gerais

**Ações:**
- Criar nova colônia
- Editar informações
- Marcar como inativa/morta
- Ver histórico completo
- Duplicar (para criar colônia-filha)

**Validações:**
- Código único por usuário
- Datas coerentes
- Campos obrigatórios preenchidos
- Genealogia (validada no servidor): a espécie não muda depois de definida; mãe e doadora só em colônias de origem divisão; mãe, filha e doadora da mesma espécie; a filha não entra no meliponário antes da mãe e da doadora; a árvore não tem ciclos

#### 1.2 Visualização de Colônias
**Layouts:**
- Lista (tabela com filtros e ordenação)
- Cards (visual com foto principal)
- Mapa (localização geográfica)
- Árvore genealógica (relacionamentos)

**Filtros:**
- Por espécie
- Por status (ativa, inativa, morta)
- Por origem
- Por localização
- Por score de saúde
- Por data de entrada

**Ordenação:**
- Alfabética
- Data de entrada (mais recente/antiga)
- Score de saúde (melhor/pior)
- Última avaliação

---

### **MÓDULO 2: Parâmetros Personalizáveis**

#### 2.1 Configuração de Parâmetros
**Descrição:** Sistema flexível onde usuário define seus próprios critérios de avaliação

**Estrutura de um parâmetro:**
```
Nome: "População e Atividade"
Tipo: Seleção (Bom/Médio/Ruim)

Critério BOM: "20+ abelhas/minuto na entrada"
Critério MÉDIO: "10-20 abelhas/minuto"
Critério RUIM: "Menos de 10 abelhas/minuto"

Ordem de exibição: 1
Permite observações: Sim
Permite foto: Sim
```

**Parâmetros pré-configurados (sugeridos):**
1. População e Atividade Externa
2. Potes de Mel
3. Discos de Cria
4. Condição da Rainha
5. Potes de Pólen
6. Sanidade (pragas e doenças)
7. Estrutura do Ninho
8. Reservas Alimentares

**Ações:**
- Criar novo parâmetro
- Editar parâmetro existente
- Reordenar parâmetros
- Ativar/desativar parâmetro
- Importar conjunto de parâmetros (templates)
- Exportar seus parâmetros

**Validações:**
- Nome único
- Pelo menos 1 parâmetro ativo
- Critérios preenchidos

---

### **MÓDULO 3: Avaliações de Colônias**

#### 3.1 Registro de Avaliação
**Descrição:** Interface rápida para avaliar colônias durante inspeção

**Fluxo:**
1. Seleciona colônia
2. Inicia avaliação (registra data/hora automaticamente)
3. Para cada parâmetro:
   - Marca Bom/Médio/Ruim (botões visuais)
   - Adiciona observação (opcional)
   - Anexa foto (opcional)
4. Adiciona observações gerais
5. Registra ações tomadas (checkboxes)
6. Salva (calcula score automaticamente)

**Dados registrados:**
- Data e hora da avaliação
- Duração da inspeção
- Temperatura ambiente (manual ou automático)
- Umidade ambiente (manual ou automático)
- Condições climáticas (ensolarado, nublado, chuvoso)
- Classificação de cada parâmetro
- Observações por parâmetro
- Fotos por parâmetro
- Observações gerais
- Ações realizadas
- Score geral calculado
- Status geral (Excelente/Boa/Atenção/Crítica)

**Ações possíveis (checkboxes):**
- Alimentação artificial fornecida
- Limpeza realizada
- Divisão executada
- Tratamento aplicado
- Troca de caixa
- Nenhuma intervenção

**Cálculo do Score:**
```
Score = (Parâmetros BOM × 100 + Parâmetros MÉDIO × 50 + Parâmetros RUIM × 0) / Total de Parâmetros

Classificação:
- 80-100%: Excelente
- 60-79%: Boa
- 40-59%: Atenção
- 0-39%: Crítica
```

**Validações:**
- Data não pode ser futura
- Pelo menos 1 parâmetro avaliado
- Fotos em formato válido (JPG, PNG)
- Tamanho máximo de foto: 5MB

#### 3.2 Histórico de Avaliações
**Visualizações:**
- Linha do tempo (cronológica)
- Gráfico de evolução (score ao longo do tempo)
- Tabela comparativa
- Cards resumidos

**Filtros:**
- Por período (última semana, mês, ano, customizado)
- Por avaliador (se multiusuário)
- Por status
- Por parâmetros específicos

#### 3.3 Edição e Exclusão de Avaliações
**Regras:**
- Pode editar avaliações dos últimos 7 dias (após 7 dias → 409 Conflict)
- Pode excluir avaliações (sem restrição de prazo — permite corrigir cadastros errados)
- Se parâmetros forem enviados na edição, substituem todos os anteriores e o score é recalculado

---

### **MÓDULO 4: Análises Básicas (Node.js)**

#### 4.1 Dashboard Geral
**Widgets:**
- Total de colônias (ativas/inativas)
- Distribuição por espécie (gráfico pizza)
- Status geral do meliponário (gráfico barras)
- Colônias que precisam atenção (lista)
- Últimas avaliações (lista)
- Próximas inspeções sugeridas (calendário)

#### 4.2 Estatísticas de Colônia
**Para cada colônia:**
- Score atual
- Tendência (subindo/estável/descendo)
- Média dos últimos 30 dias
- Média dos últimos 12 meses
- Melhor e pior avaliação
- Total de avaliações
- Dias desde última avaliação
- Gráfico de evolução temporal

#### 4.3 Comparação Entre Colônias
**Funcionalidade:**
- Seleciona 2-10 colônias
- Compara scores
- Compara parâmetros específicos
- Gráficos lado a lado
- Identifica diferenças

---

### **MÓDULO 5: Análises Avançadas (Python)**

**Regras de análise (06/11/2026).** Valem para toda análise deste módulo; vêm de uma simulação de meliponário com verdade conhecida (ver [`efetividade.md`](efetividade.md)):
- Toda relação com clima ou data é ajustada pela estação. Sem isso, o inverno aparece como "efeito do clima" mesmo quando o clima não faz nada.
- Cada parâmetro é ordinal (Bom > Médio > Ruim, sem distância igual entre eles), e várias inspeções da mesma colônia não são observações independentes: a colônia entra como efeito aleatório.
- O n e o poder estatístico ficam visíveis. Num meliponário de ~30 colônias, a maioria dos efeitos realistas tem menos de 60% de chance de ser detectada.
- Nada é apresentado como "efeito" sem grupo de comparação. Antes e depois de uma ação ("alimentei e o score subiu") nunca é eficácia: a maior parte do ganho é regressão à média.
- Uma análise nova só vai para a tela depois de recuperar um efeito conhecido e de não acusar efeito no mundo nulo, nos dados simulados.

#### 5.1 Análises Estatísticas
**Correlações:**
- Entre parâmetros (ex: mel vs cria), por correlação de postos (Spearman). Parâmetro × score não entra: é circular, porque o score é calculado dos próprios parâmetros
- Matriz de correlação
- Teste de significância estatística
- Interpretação textual

**Análise de Séries Temporais:**
- Tendências de longo prazo
- Sazonalidade
- Médias móveis
- Detecção de anomalias

**Comparações:**
- Entre espécies
- Entre origens (captura vs compra vs divisão)
- Entre tipos de caixa
- Entre localizações
- Com um meliponário só, comparações entre grupos são exploratórias: mostrar o n de colônias de cada grupo

#### 5.2 Controle Genealógico
**Árvore Genealógica:**
- Visualização interativa
- Mostra colônia-mãe e filhas
- Indica sucesso/fracasso de divisões e calcula a taxa de sucesso por matriz. Depende de registrar a data e o motivo da mudança de status da colônia, que ainda não existem

**Análise de Linhagens:**
- Performance média de descendentes
- Ordenação de matrizes pela força das filhas, com aviso de incerteza (com poucas filhas, raramente é conclusiva)
- Diversidade de procedência (origens das colônias). Diversidade genética exige genotipagem e fica fora
- Sugestão de divisões

#### 5.3 Análise Comportamental
**Padrões de inspeção e sazonalidade:**
- Hora e dia da semana das inspeções, rotulados como "quando você abre a caixa". Não medem a atividade das abelhas: as inspeções se concentram em manhãs amenas
- Variação sazonal do score
- Clima antes da inspeção × score, sempre ajustado pela estação
- Atividade real por horário só com contagem de campeiras em horários fixos (campo ainda não existe)

**Velocidade de Postura (se você registrar):**
- Exige contagem de discos de cria e eventos de rainha (introdução ou troca, com a data em que foi percebida), campos que ainda não existem
- Com eles: postura estimada e idade **mínima** conhecida da rainha, sempre como aproximação
- Predição de declínio produtivo

#### 5.4 Machine Learning (Futuro)
**Predições:**
- Probabilidade de enxameação
- Detecção precoce de problemas
- Melhor momento para divisão
- Produtividade esperada

**Modelos:**
- Random Forest (classificação)
- Regressão linear (tendências)
- K-means (agrupamento)

---

### **MÓDULO 6: Produção e Colheitas**

#### 6.1 Registro de Colheitas
**Dados:**
- Data da colheita
- Colônia
- Volume de mel (ml ou litros)
- Tipo de produto (mel, pólen, própolis)
- Características (cor, aroma, sabor)
- Fotos do mel
- Observações

#### 6.2 Controle de Produção
**Relatórios:**
- Produção total por colônia
- Produção por espécie
- Produção ao longo do tempo
- Média de produção
- Melhor e pior produtora

---

### **MÓDULO 7: Calendário e Alertas**

#### 7.1 Calendário de Inspeções
**Funcionalidades:**
- Visualização mensal
- Inspeções realizadas
- Próximas inspeções sugeridas
- Lembretes personalizáveis

#### 7.2 Sistema de Alertas
**Tipos de alerta:**
- Colônia não inspecionada há X dias
- Colônia em status crítico
- Declínio rápido de score
- Infestação detectada
- Reservas baixas
- Rainha ausente

**Notificações:**
- In-app (badge, lista)
- E-mail (opcional)
- Push notification (PWA)

---

### **MÓDULO 8: Relatórios e Exportação**

#### 8.1 Relatórios Predefinidos
**Tipos:**
- Relatório geral do meliponário
- Relatório individual de colônia
- Relatório de produção
- Relatório científico (para pesquisa)

**Formatos:**
- PDF (para impressão)
- Excel/CSV (para análise externa)
- JSON (para desenvolvedores)

#### 8.2 Exportação de Dados
**Opções:**
- Exportar todas as colônias
- Exportar avaliações (período específico)
- Exportar fotos (zip): as imagens de todas as fotos da conta, uma pasta por colônia, com o índice `fotos.json` (14/12/2026; formato em `docs/exportacao.md`)
- Exportar backup completo
- Restaurar o backup completo numa conta sem colônias, avaliações nem colheitas (13/12/2026; regras em `docs/exportacao.md`)
- Restaurar as fotos a partir do zip numa conta sem fotos (14/12/2026): cada imagem volta ao registro pelos dados dele (código da colônia, data exata da avaliação ou colheita, nome do parâmetro, produto), nunca pelos ids antigos; as que não casam são listadas com o motivo (regras e limites em `docs/exportacao.md`)

---

### **MÓDULO 9: Funcionalidade Offline (PWA)**

> **Implementado (05–12/11/2026).** Funcionamento técnico em `docs/estrutura-pastas.md` (nota de `services/offline/`), tela 35 em `docs/telas.md` e roteiro de demonstração em `docs/demonstracao-offline.md`.

#### 9.1 Armazenamento Local
**IndexedDB:**
- Cópia local de colônias, avaliações (todas, não só as recentes), colheitas e parâmetros, mais o catálogo de espécies
- Fila de sincronização e fotos aguardando envio
- Um banco por usuário no mesmo aparelho

**Capacidade:**
- Meta original: mínimo 100 MB, otimizado até 500 MB. Não medida: a cota é do navegador, e a tela de Sincronização mostra o espaço usado e a cota estimada. Um meliponário pequeno ou médio cabe com folga.

**Persistência:**
- Mudanças pendentes só saem do aparelho depois de o servidor confirmar ou de o usuário decidir
- O app pede armazenamento persistente ao navegador; se for negado, avisa e recomenda instalar o app (nenhum app web consegue forçar a persistência, quem decide é o navegador)
- Logout com pendências: aviso com as opções sincronizar agora, cancelar ou sair descartando; sair apaga a fila e os dados locais. Token expirado não é logout: a fila sobe no próximo login do mesmo usuário

#### 9.2 Sincronização
**Estratégias (o objetivo é manter os dados sincronizados sem ação do usuário):**
- Automática: ao detectar internet, ao abrir o app e ao voltar para ele
- Manual: botão "Sincronizar agora"
- Background Sync (com o app fechado) como melhoria progressiva, onde o navegador oferece (Chrome/Android); nos demais, o resto funciona igual
- Exigem conexão (offline, mostram o último resultado ou um aviso): alertas, resumo e relatório de produção, templates, exportação e fotos que já estão no servidor

**Conflitos (o usuário só decide em último caso):**
- Detecção de edições simultâneas (`baseUpdatedAt`)
- Edições em campos diferentes são juntadas automaticamente; nunca há sobrescrita silenciosa
- Mesmo campo alterado nos dois lados: o usuário escolhe entre a versão do servidor, a local ou editar manualmente
- Falhas temporárias (rede, servidor) são retentadas sozinhas; mudança recusada pelo servidor vai para o usuário (editar manualmente ou descartar); a que para depois de 5 erros inesperados do servidor também pode ser tentada de novo (14/12/2026), uma a uma ou todas de uma vez (17/12/2026)

**Incongruências:**
- Antes de salvar, online ou offline, o app avisa e impede o que o servidor recusaria (genealogia, espécie já definida, janela de 7 dias), com a mesma mensagem do servidor

#### 9.3 Indicadores
**Interface:**
- Ícone de status (online/offline/sincronizando)
- Lista de pendências
- Barra de progresso na sincronização
- Últimas mudanças não sincronizadas

---

### **MÓDULO 10: Configurações e Perfil**

#### 10.1 Perfil do Usuário
**Dados:**
- Nome
- E-mail
- Localização (cidade, estado)
- Tipo de meliponicultor (hobby, comercial, pesquisador)
- Foto de perfil
- Bio

#### 10.2 Configurações Gerais
**Opções:**
- Idioma (PT-BR, EN, ES)
- Tema (claro, escuro, automático)
- Unidades (ml/litros, °C/°F)
- Formato de data
- Frequência de inspeção sugerida
- Notificações (ativar/desativar por tipo)

#### 10.3 Dados do Meliponário
**Informações:**
- Nome do meliponário
- Endereço completo
- Coordenadas GPS
- Bioma (Mata Atlântica, Pampa, etc)
- Área total
- Registro em órgãos (opcional)

---

## 🗂️ Estrutura do Banco de Dados

### **Tabelas Principais (11):**

1. **users** - Usuários do sistema (id UUID)
2. **meliponarios** - Dados do meliponário (1:1 com user)
3. **especies** - Catálogo fixo de espécies (seed-only, somente leitura)
4. **colonias** - Colônias de abelhas (referencia especie por FK)
5. **parametros** - Parâmetros personalizáveis por usuário
6. **parametros_especies** - Critérios de um parâmetro específicos por espécie (override dos genéricos)
7. **avaliacoes** - Registros de avaliações
8. **avaliacoes_parametros** - Valores de parâmetros por avaliação (N:N)
9. **fotos** - Fotos anexadas (opcionais)
10. **producoes** - Colheitas e produção
11. **sync_queue** - Registro no servidor das operações offline recebidas (idempotência)

Todos os IDs são **UUID** (`@default(uuid())`) — escolha adequada para sincronização offline, evitando colisão de IDs entre dispositivos. Detalhes do schema em `docs/prisma-setup.md`.

### **Relacionamentos:**
```
users (1) → (1) meliponarios
users (1) → (N) colonias
users (1) → (N) parametros
especies (1) → (N) colonias        (catálogo fixo)
colonias (1) → (N) colonias        (genealogia mãe/filha, recursivo)
colonias (1) → (N) colonias        (doadora de campeiras em divisões, opcional)
parametros (1) → (N) parametros_especies
especies (1) → (N) parametros_especies
colonias (1) → (N) avaliacoes
avaliacoes (1) → (N) avaliacoes_parametros
parametros (1) → (N) avaliacoes_parametros
colonias (1) → (N) fotos
avaliacoes (1) → (N) fotos
avaliacoes_parametros (1) → (N) fotos
producoes (1) → (N) fotos
colonias (1) → (N) producoes
```

---

## 🎨 Design e UX

### **Princípios de Design:**
1. **Mobile-first** - Interface otimizada para celular
2. **Simplicidade** - Fluxos intuitivos, sem complexidade desnecessária
3. **Acessibilidade** - Contraste adequado, textos legíveis, navegação por teclado
4. **Responsividade** - Adapta a desktop, tablet, celular
5. **Feedback visual** - Loading states, confirmações, erros claros

### **Paleta de Cores (decidida em 14/10/2026):**

As cores são tokens semânticos HSL em `app/frontend/src/index.css`, com modo claro e escuro. Os componentes nunca usam hex nem paleta fixa.

```
Fundo: creme · Texto: verde-escuro
Primária (botões comuns): verde floresta
Destaque (ação principal, item ativo, sublinhado de links): amarelo do logo #fff000, com borda preta
  (amarelo nunca é cor de texto sobre fundo claro)
Sidebar: verde-escuro (theme_color #203c2a)
Status do score: verde / lima / âmbar / vermelho (semânticas, não mudam com o tema)
```

### **Tipografia:**
- Títulos: Plus Jakarta Sans
- Corpo: Inter

### **Componentes Principais:**
- Cards de colônia
- Botões de ação rápida (Bom/Médio/Ruim)
- Gráficos de linha/barra/pizza
- Tabelas responsivas
- Modais para formulários
- Sidebar lateral recolhível (desktop)
- Bottom navigation (mobile), com folha "Mais" para o restante do menu

---

## 🔐 Segurança e Privacidade

### **Autenticação:**
- JWT (JSON Web Tokens)
- Senha com hash bcrypt
- Refresh tokens
- Sessões com timeout

### **Autorização:**
- Usuário só vê seus próprios dados
- Multiusuário futuro (compartilhamento)

### **Privacidade:**
- Dados armazenados localmente quando offline
- Fotos comprimidas antes de upload
- Opção de exportar/deletar todos os dados (LGPD)

### **Validação:**
- Input sanitization
- SQL injection prevention (Prisma ORM)
- XSS prevention (React)
- CSRF tokens

---

## 📊 Métricas de Sucesso

### **Métricas Técnicas:**
- Tempo de resposta API < 500ms
- Score Lighthouse > 90
- Cobertura de testes > 70%
- Uptime > 99% (futuro em produção)

### **Métricas de Uso:**
- Usuários ativos mensais
- Número de colônias cadastradas
- Número de avaliações registradas
- Taxa de retenção (usuários que voltam)

### **Métricas de Qualidade:**
- Issues abertas vs fechadas (GitHub)
- Tempo médio de resolução de bugs
- Contribuidores ativos
- Stars no GitHub

---

## 🚀 Fases de Desenvolvimento

> Situação em 12/11/2026. Legenda: ✅ feito · ◐ parcial · 📋 planejado. As fases indicam ordem e dependência, não cronograma.

### **Fase 1: MVP**
**Objetivo:** Versão funcional básica

**Entregas:**
- ✅ Cadastro de colônias (com genealogia mãe/filha e doadora de campeiras)
- ✅ Parâmetros personalizáveis
- ✅ Registro de avaliações
- ✅ Histórico e gráficos básicos
- ✅ Autenticação
- ✅ Offline (PWA): cópia local, escrita offline de colônias, avaliações, colheitas e fotos, sincronização automática (inclusive com o app fechado, onde o navegador oferece), conflitos e tela de Sincronização
- ✅ Docker setup completo
- ✅ Configurações: perfil (com troca de senha e exclusão da conta), meliponário, preferências, exportação e restauração do backup

**Tecnologias:**
- Frontend: React + TypeScript + Vite + PWA
- Backend: Node.js + Fastify + Prisma (em `app/backend`)
- Database: PostgreSQL (IDs em UUID)
- Deploy: Docker local

### **Fase 2: Análises**
**Objetivo:** Adicionar inteligência ao sistema

**Entregas:**
- 📋 Microsserviço Python
- 📋 Análises estatísticas (correlações, tendências)
- 📋 Controle genealógico (árvore). Os dados de genealogia já são coletados e validados
- 📋 Análise comportamental
- 📋 Relatórios em PDF

**Tecnologias:**
- Analytics: Python + FastAPI (em `app/analytics`)
- Análise: Pandas, NumPy, Scipy
- Visualização: Matplotlib, Seaborn

### **Fase 3: Produção e Recursos Avançados**
**Entregas:**
- ✅ Registro de colheitas (adiantado: entrou junto com o MVP)
- ✅ Calendário de inspeções (mês com inspeções, colheitas, divisões e sugestões; frequência por colônia; sem agendamentos)
- ✅ Sistema de alertas: central em `/app/alertas` (calculados das inspeções, resolver/reabrir, contador no menu); faltam avisos por e-mail/push
- ✅ Exportação de dados: API completa (CSV/JSON, backup e restauração do backup, fotos em zip e a restauração delas), tela de exportação e restauração nas Configurações e exportação filtrada nos históricos
- ◐ Melhorias de UX (contínuo)

### **Fase 4: Machine Learning**
**Entregas:**
- 📋 Predição de enxameação
- 📋 Detecção de anomalias
- 📋 Recomendações automáticas
- 📋 Jupyter Notebooks

**Tecnologias:**
- ML: Scikit-learn, TensorFlow (opcional)

### **Fase 5: Polimento e Comunidade**
**Entregas:**
- ◐ Documentação completa: técnica e de metodologia em `docs/`; falta a documentação de usuário
- 📋 Tutoriais em vídeo
- 📋 Templates de parâmetros
- 📋 Multiidioma
- 📋 Melhorias baseadas em feedback

---

## 🧪 Testes

### **Testes Unitários:**
- Backend Node.js: Vitest. Hoje são 138 testes, unitários e de integração via `app.inject`, contra um banco Postgres de teste separado e com CI no GitHub Actions
- Backend Python: pytest
- Frontend: Vitest + React Testing Library (jsdom e `fake-indexeddb`), com CI no GitHub Actions: typecheck, testes, build e teste de fumaça do Service Worker

**Cobertura mínima:** 70%

### **Testes de Integração:**
- API endpoints
- Comunicação Node ↔ Python
- Sincronização offline

### **Testes E2E:**
- Playwright ou Cypress
- Fluxos críticos (cadastro, avaliação, sincronização)

### **Testes de Performance:**
- Load testing (k6)
- Stress testing
- Análise de bundle size

---

## 📚 Documentação

### **Documentação Técnica:**
- README.md principal
- Setup e instalação
- Arquitetura do sistema
- API Reference (Swagger/OpenAPI)
- Guia de contribuição

### **Documentação de Usuário:**
- Manual do usuário (wiki)
- Vídeos tutoriais
- FAQ
- Glossário de termos (meliponicultura)

### **Documentação Científica:**
- Metodologia de cálculos
- Referências bibliográficas
- Protocolos de avaliação
- Validação científica

---

## 🤝 Colaboração e Open Source

### **Repositório:**
- GitHub (público)
- Issues para bugs e features
- Discussions para dúvidas
- Wiki para documentação

### **Como Contribuir:**
- Code of Conduct
- Contributing guidelines
- Pull request template
- Issue templates

### **Comunidade:**
- Discord ou Telegram (futuro)
- Reuniões mensais (online)
- Apresentações em eventos

---

## ⚖️ Licença

**Apache License 2.0**

**Permite:**
- ✅ Uso comercial
- ✅ Modificação
- ✅ Distribuição
- ✅ Uso privado
- ✅ Uso de patentes (cláusula expressa)

**Requer:**
- Inclusão da licença e do aviso de copyright
- Documentação de alterações significativas (NOTICE)

Escolhida por ser permissiva e incluir proteção de patentes — adequada a um projeto acadêmico que pode ser citado e estendido por terceiros.

---

## 🎯 Critérios de Aceitação

### **MVP é considerado completo quando:**

- [x] Usuário pode cadastrar 10+ colônias
- [x] Usuário pode definir parâmetros personalizados
- [x] Usuário pode avaliar colônias offline
- [x] Dados sincronizam ao voltar online (demonstração no navegador real pendente: `docs/demonstracao-offline.md`)
- [x] Histórico de avaliações é exibido graficamente
- [x] Sistema funciona em celular e desktop
- [x] Score de saúde é calculado automaticamente
- [x] Alertas básicos funcionam (central de alertas + destaque no dashboard)
- [x] Código está no GitHub
- [x] Documentação básica existe

### **Fase 2 completa quando:**
- [ ] Análises estatísticas funcionam
- [ ] Correlações são calculadas corretamente
- [ ] Árvore genealógica é exibida
- [ ] Relatórios PDF são gerados
- [ ] Python microsserviço está integrado

---

## 🔮 Roadmap Futuro (Pós-MVP)

### **Recursos Avançados:**
- Multiusuário (compartilhamento de meliponário)
- App mobile nativo (React Native)
- Integração com sensores IoT
- Reconhecimento de imagem (identificar espécies)
- Marketplace de produtos (mel, rainhas)
- Fórum/comunidade integrada
- Gamificação (badges, conquistas)

### **Integrações:**
- Estações meteorológicas (API)
- Google Maps (rotas de flora)
- iNaturalist (dados de biodiversidade)
- SISGEN (registro genético)

---

## ✅ Resumo Executivo

**O que é:** Sistema web de gestão e análise científica de meliponários

**Para quem:** Meliponicultores, pesquisadores, conservacionistas

**Diferencial:** 
- Gratuito e open-source (Apache 2.0)
- Foco científico: exportação de dados, metodologia reprodutível
- Funciona offline (PWA), compatível web + mobile
- Parâmetros 100% personalizáveis
- Análises científicas avançadas (Python)
- Controle genealógico
- Catálogo de espécies do RS com códigos padrão Kew

**Tecnologia:** Node.js + Python + React + PostgreSQL (UUID) + Docker

**Status:** Em desenvolvimento. O backend do MVP está completo e testado; o frontend tem as telas do MVP, incluindo configurações e o modo offline (PWA); faltam as análises (Fase 2)  
**Licença:** Apache 2.0

---