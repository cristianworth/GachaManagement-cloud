# ADR: Catálogo da API, Variantes Regionais e Capacidade de Resina (Issue #6)

- **Status:** Proposta aprovada para especificação de contrato (somente documentação e testes de contrato; sem alteração de código de produção nesta entrega)
- **Referência:** [Issue #6](https://github.com/cristianworth/GachaManagement-cloud/issues/6) · [Roadmap (Tier B · Ordem 2)](roadmap-priorities.md)
- **Módulos relacionados:** `js/events/eventGames.js`, `js/events/eventCatalogue.js`, `js/events/starRailAssistant.js`, `js/data/Game.js`, `js/utils/gameDailyState.js`, `js/utils/bannerCatalogue.js`, `scripts/validateBanners.js`, `db/schema.sql`

---

## 1. Contexto e Problema

O Gacha Management atende ao uso pessoal de Cristian, priorizando poucos jogos acompanhados ativamente e ajustes simples na stack JavaScript/HTML/CSS + PostgreSQL (Supabase). Hoje o catálogo de jogos e integrações está distribuído em quatro pontos principais:

1. **`EVENT_GAME_CATALOG` / `EVENT_GAMES` (`js/events/eventGames.js`):** registra `genshin`, `hsr`, `zzz`, `wuwa` e `nte`, derivando o endpoint `https://starrailassistant.top/api/v1/activity/${apiKey}-en-US.json`, `identity: 'edition'`, `cleanupExpired: true` e políticas de horário explícitas (`wuwa-america`, `nte-america`).
2. **`BANNER_GAMES` (`js/utils/bannerCatalogue.js`) e `scripts/validateBanners.js`:** listam os cinco jogos com calendário publicado em `js/data/banners/*.json` (`GI`, `HSR`, `ZZZ`, `WuWa`, `NTE`).
3. **`allGames` (`js/data/Game.js`):** semeia presets de jogos (`GI`, `HSR`, `WuWa`, `ZZZ`, `NTE`, `AE`), assumindo `capStamina` e `staminaPerMinute` para todos.
4. **`RESET_HOURS_UTC` (`js/utils/gameDailyState.js`) e `db/schema.sql`:** definem o reset diário em UTC fixo (`09:00 UTC` para GI/HSR/ZZZ/WuWa/padrão e `10:00 UTC` para NTE) e validam o vínculo entre `source` e `abbreviation` nas RPCs de eventos.

Ao ampliar o catálogo para novos jogos que Cristian passar a acompanhar (sem necessidade de cadastrar um catálogo exaustivo), surgem quatro requisitos:

- Confirmar e registrar **chave da API, variante regional/servidor, horários e metadados** por jogo, **reutilizando o registro existente**.
- Tratar **resina/stamina como uma capacidade configurável** de cada jogo, sem exigir parâmetros de regeneração quando um jogo não utilizar esse controle.
- Garantir **compatibilidade retroativa e migração segura de bases já instaladas** (tabelas `games`, `tasks`, `event_candidates` e `profile_games.overrides`).
- Alinhar **regras de validação e fallback** ao padrão rigoroso já adotado em `scripts/validateBanners.js` e `js/events/starRailAssistant.js`.

---

## 2. Decisões Arquiteturais

### 2.1. Modelo de Dados para Variantes Regionais e Servidores

Reutilizar `EVENT_GAME_CATALOG` em `js/events/eventGames.js` como fonte única de metadados de integração da API, estendendo cada entrada de forma aditiva e retrocompatível, sem introduzir frameworks ou camadas genéricas de provedores.

Cada entrada do catálogo passa a suportar o seguinte contrato:

| Campo | Tipo | Obrigatório | Descrição e invariantes |
| --- | --- | --- | --- |
| `key` | `string` | Sim | Identificador único em minúsculas para rotas (`/events/:key`) e CLI (`--game=:key`). |
| `name` | `string` | Sim | Nome de exibição do jogo. |
| `abbreviation` | `string` | Sim | Sigla única usada em `games.abbreviation`, `BANNER_GAMES` e `RESET_HOURS_UTC`. |
| `source` | `string` | Sim | Identificador único da fonte persistido em `event_candidates.source` (ex.: `starrailassistant-wuwa`). |
| `apiKey` | `string` | Sim (se integrado à API) | Chave do endpoint no provedor (ex.: `ys`, `sr`, `zzz`, `ww`, `nte`). |
| `locale` | `string` | Não (padrão `'en-US'`) | Idioma/variante do JSON no provedor. Idioma inglês no endpoint **não** comprova servidor América. |
| `url` | `string` | Derivável | URL HTTPS do calendário (`https://starrailassistant.top/api/v1/activity/${apiKey}-${locale}.json`). |
| `status` | `'active' \| 'planned' \| 'disabled'` | Não (padrão `'active'`) | Apenas entradas `'active'` participam de `EVENT_GAMES`, rotas `/events/:key` e sincronização REST. |
| `identity` | `'edition'` | Sim | Identidade por edição (`activityKey(name)::sourceStartAt`), preservando chaves existentes. |
| `cleanupExpired` | `boolean` | Não (padrão `true`) | Controla limpeza de importados vencidos conforme política do jogo. |
| `region` | `string` | Recomendado | Variante regional/servidor acompanhada (ex.: `'america'`, `'global'`, `'asia'`, `'eu'`). |
| `serverOffset` | `string` | Recomendado | Offset fixo do servidor em ISO (`'-05:00'`, `'+08:00'`), **sem** horário de verão (DST) nem fuso do navegador. |
| `dailyReset` | `{ hour: number, minute: number, offset: string }` | Recomendado | Horário oficial do reset diário do servidor (ex.: `{ hour: 4, minute: 0, offset: '-05:00' }` → `09:00 UTC`; NTE `{ hour: 5, minute: 0, offset: '-05:00' }` → `10:00 UTC`). |
| `timePolicy` | `string` | Condicional | Política explícita de resolução de horários (ex.: `'wuwa-america'`, `'nte-america'`). Obrigatória para novas integrações. |
| `referenceUrl` | `string (https)` | Condicional | Referência verificada (Game8 ou anúncio oficial) que comprova servidor e horários. Obrigatória ao ativar novas integrações. |
| `capabilities` | `object` | Não | Mapa de capacidades do jogo (seção 2.2). |

**Regras de ativação e unicidade:**
- `key`, `abbreviation`, `source` e `apiKey` (quando presente) devem ser únicos em `EVENT_GAME_CATALOG`.
- Entradas novas sem confirmação completa de `apiKey`, `region`, `serverOffset`/`dailyReset`, `referenceUrl` e suporte SQL devem permanecer com `status: 'planned'`.

---

### 2.2. Resina / Stamina como Capacidade Configurável por Jogo

Em `js/data/Game.js` e `db/schema.sql`, `cap_stamina` e `stamina_per_minute` já são opcionais no banco (`numeric` anulável), mas a interface (`js/ui/gameUI.js`) e os presets assumem que todo jogo possui resina regenerativa.

A capacidade passa a ser declarada explicitamente por jogo em `capabilities.stamina`:

```js
capabilities: {
    stamina: {
        enabled: true,        // padrão true quando omitido (compatibilidade retroativa)
        cap: 240,             // positivo e finito quando enabled === true; null quando false
        minutesPerUnit: 6,    // positivo e finito quando enabled === true; null quando false
        label: 'Waveplates',  // opcional; fallback para 'Resina' na UI quando omitido
    },
}
```

**Comportamento por estado da capacidade:**
- **`enabled: true` (ou `capabilities.stamina` omitido):** preserva integralmente o comportamento atual (`capStamina > 0`, `staminaPerMinute > 0`, estimativa por minuto em `Games`, previsão de lotação e ordenação por `dateMaxStamina`).
- **`enabled: false`:**
  - `gameToRow` / `gameFromRow` (`js/database/mappers/gameMapper.js`) persistem `cap_stamina: null` e `stamina_per_minute: null` sem erro de validação.
  - A tela `Games` oculta ou desabilita o campo numérico de stamina e a previsão de lotação para aquele jogo, mantendo **Estado diário** (`Pendente` / `Voltar depois` / `Feito por hoje`), **Favoritas**, **Anotações** e o botão **Save** (para gravar anotações e concluir a diária via `completeDaily`).
  - Na ordenação (`sortGamesByDailyState`), jogos com `stamina.enabled === false` usam `deadline = Infinity` dentro de seu grupo de estado diário, comportamento já suportado quando `dateMaxStamina` é nulo.

---

### 2.3. Compatibilidade Retroativa e Migração de Bases Já Instaladas

Para não exigir recriação de banco (`db:reset:build`) nem perder dados pessoais já salvos em bases instaladas:

1. **Preservação de chaves e siglas existentes:** `GI`, `HSR`, `ZZZ`, `WuWa` e `NTE` mantêm exatamente suas `abbreviation` e `source` atuais (`starrailassistant-genshin`, `starrailassistant-hsr`, `starrailassistant-zzz`, `starrailassistant-wuwa`, `starrailassistant-nte`). Isso preserva `event_candidates.external_id`, `tasks`, `profile_games.overrides` (`daily_state`, `banner_phase_read_*`, `game_notice_preferences`) e recibos de leitura.
2. **Defaults seguros na ausência de metadados novos:** consumidores que leiam entradas antigas sem `region`, `serverOffset` ou `capabilities` devem assumir `capabilities.stamina.enabled = true` (quando houver `capStamina` e `staminaPerMinute` válidos) e manter o comportamento legado de `RESET_HOURS_UTC` (`09:00 UTC` padrão para siglas sem regra específica).
3. **Migração incremental no PostgreSQL:**
   - Novos jogos integrados exigem atualização conjunta de `db/schema.sql` (instalação nova) e nova migração idempotente em `db/migrations/` (upgrade), registrada em `tests/helpers/testDatabase.mjs`.
   - O seed de novos jogos deve permanecer idempotente por `abbreviation` (padrão de `db/seed.sql`: `where v.abbreviation not in (select abbreviation from public.games)`), nunca sobrescrevendo `current_stamina`, `pending_tasks` ou preferências já editadas pelo usuário.
   - RPCs públicas (`list_profile_candidates`, `import_event_candidates` e demais funções que validam `source` ↔ `abbreviation`) devem ser atualizadas de forma aditiva preservando `security invoker` e grants da role `anon`.

---

### 2.4. Regras de Validação e Comportamento de Fallback

As regras de validação do catálogo da API e das variantes regionais seguem os mesmos princípios de `js/utils/bannerCatalogue.js` e `scripts/validateBanners.js`:

1. **URLs e fontes (`https`):**
   - `url` e `referenceUrl` (e `sources` / `image_url` em banners) devem usar protocolo `https:` com `hostname` não vazio, sem `username`/`password` embutidos e sem espaços em branco.
2. **Datas, instantes e fusos horários:**
   - Todo instante publicado em catálogos locais (como banners) deve possuir offset explícito (`Z` ou `[+-]HH:MM`) e corresponder a uma data real de calendário (rejeitando datas impossíveis como `2026-02-30` ou `24:00:00`).
   - Em respostas da API StarRailAssistant (que chegam sem offset), a conversão utiliza exclusivamente o offset fixo configurado pela política do jogo/variante (`+08:00` ou `-05:00`), nunca o fuso horário do sistema operacional ou horário de verão (DST).
3. **Consistência de fases e identidades:**
   - IDs de fase de banner mantêm o padrão `<sigla minúscula>-<versão>-phase-[12]`, sem duplicação de `id` ou `version:phase`, com `ends_at > starts_at` e sem sobreposição da fase 1 sobre a fase 2 (`scripts/validateBanners.js`).
   - Eventos descobertos pela API com datas ausentes, inválidas ou nomes repetidos em períodos sobrepostos bloqueiam a escrita antes de qualquer mutação no banco (`assignEditionKeys`).
4. **Política de fallback:**
   - **Novas integrações e jogos com `timePolicy` explícita (`wuwa-america`, `nte-america`, etc.):** campo ou edição sem base confirmada **não** recebe prazo presumido; retorna `proposedStartAt: null` / `proposedEndAt: null` e preenche `reviewReason` para revisão manual.
   - **Legado (`GI`, `HSR`, `ZZZ` sem `timePolicy`):** conserva a heurística atual em `normalizeStarRailAssistantActivities` (fronteiras `T04:00:00` / `T03:59:59` propostas em `-05:00`; demais casos mantêm o instante `+08:00` com `reviewReason` orientando conferência e janela de expiração `MAX_SERVER_DIFFERENCE_MS = 13h`).
   - **Falha parcial de rede ou validação:** erro ao carregar ou validar um arquivo de banner ou uma fonte da API não substitui o catálogo em memória por um catálogo parcial e não interrompe a sincronização dos demais jogos ativos.
   - **Reset diário desconhecido:** siglas personalizadas ou ainda sem entrada explícita em `RESET_HOURS_UTC` usam o padrão pessoal de `06:00` de Brasília (`09:00 UTC`), conforme decisão registrada em `docs/game-daily-state.md`.

---

## 3. Consequências e Próximos Passos (Fora do Escopo desta Entrega)

- Esta ADR não altera código de produção, `package.json`, `CHANGELOG.md` nem o schema SQL.
- Os testes de contrato em `tests/apiRegionalVariantsContract.test.mjs` protegem as invariantes atuais do catálogo da API, políticas regionais, reset diário, parâmetros de stamina e validação de banners (`scripts/validateBanners.js`) contra regressões antes da implementação futura.
- Quando um novo jogo acompanhado for adicionado em entregas futuras da Issue #6, a implementação deverá: (1) registrar `apiKey`, `region`, `serverOffset`, `dailyReset`, `referenceUrl` e `capabilities.stamina` em `EVENT_GAME_CATALOG`; (2) adicionar a política de horários e fixtures congeladas; e (3) incluir a migração SQL incremental mantendo compatibilidade com bases já instaladas.
