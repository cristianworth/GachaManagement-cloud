# ADR: Identificação de eventos recém-adicionados em Tasks (Issue #10)

- **Status:** Proposta / Especificação técnica
- **Issue relacionada:** [#10 — Identificar eventos recém-adicionados em Tasks](https://github.com/cristianworth/GachaManagement-cloud/issues/10)
- **Escopo deste documento:** Especificar o critério temporal, a conservação da data original de primeira importação da edição, a persistência do estado visto/lido e as diferenças entre modo local/produção e modo demo, com base no estado real da branch `main`.

## 1. Contexto e estado atual na `main`

Atualmente, eventos importados da API (StarRailAssistant) passam por descoberta, reconciliação de edição, importação transacional e materialização por perfil antes de serem exibidos em Tasks:

1. **Descoberta e identidade por edição (`scripts/eventSync.js`, `js/events/eventCatalogue.js`):**
   - `syncGameEvents` busca o calendário da fonte e chama `discoverEventCandidates(calendar, game, now)`.
   - `candidateFromActivity` gera `external_id` por edição quando `game.identity === 'edition'` (`${activityKey(activity.name)}::${activity.sourceStartAt ?? activity.sourceEndAt ?? 'undated'}`) ou por chave de atividade.
   - `assignEditionKeys(candidates, existing)` reaproveita `matches[0].external_id` quando um candidato existente em `public.event_candidates` corresponde por `external_id`, `source_start_at`, `source_end_at` ou período sobreposto.
   - `reconcileCandidate` atualiza `public.event_candidates` gravando `last_seen_at = seenAt` em toda sincronização, mas **não existe** hoje campo de primeira descoberta ou primeira importação (`first_imported_at`).

2. **Importação e atualização de tarefas (`db/schema.sql`):**
   - `import_event_candidates(p_source)` itera candidatos ativos não ignorados e chama `sync_event_candidate(v_id)`.
   - `sync_event_candidate` chama `approve_event_candidate(c.id, c.proposed_end_at)` para criar (`INSERT INTO public.tasks`) ou atualizar (`UPDATE public.tasks`) a tarefa compartilhada (`owner_profile_id = null`, `refresh_type = 0`). Quando `t.event_deadline_manual` é `true` e `p_force_api` é `false`, atualiza apenas `start_at` e `cover_url` sem sobrescrever `expiration_date`.
   - Para eventos que exigem revisão manual, `approve_profile_candidate(p_profile_id, p_candidate_id, p_deadline, p_existing_task_id)` cria ou vincula a tarefa e registra `profile_event_decisions`.
   - `materialize_profile_tasks(p_profile_id)` cria a linha pessoal em `public.profile_tasks` (`on conflict (profile_id, task_id) do nothing`) quando o perfil habilita o jogo em `public.profile_games`.

3. **Leitura, mapeamento e exibição em Tasks (`js/database/taskDB.js`, `js/database/mappers/taskMapper.js`, `js/ui/taskUI.js`):**
   - `displayAllTasks` executa `cleanupExpiredImportedEvents()` (exceto em `silent`), busca `fetchAllTasks()` (`profileRpc('list_profile_tasks')`) e `fetchAllGames()`, e renderiza via `updateTaskList` -> `renderTaskList` -> `renderTaskMonth` / `renderTaskRows` -> `createTaskRow(task)`.
   - `list_profile_tasks` retorna campos de `public.tasks` (`t`), `public.profile_tasks` (`pt`), `game`, `event_candidates` (`id`, `source`) e `weekly_batch_items`.
   - `taskFromRow` mapeia `eventCandidateId: row.event_candidates?.[0]?.id ?? null`, mas hoje **não** recebe nenhum timestamp de primeira importação nem estado de visto/lido.
   - `createTaskRow` renderiza `.task-summary` com botão de favorito (`#favorite-task-${task.id}`), capa (`createEventCover(task.coverUrl, 'task-cover')`), descrição e `<small class="task-start">` quando `task.startAt > new Date()`.
   - `startSilentRefresh('taskList', ...)` reexecuta `displayAllTasks({ silent: true, canApply })` periodicamente em segundo plano.

4. **Armazenamento local existente (`js/services/profileSession.js`):**
   - O único uso atual de `localStorage` no frontend é `STORAGE_KEY = 'gacha-profile'` para identificar o perfil selecionado (`'cran'`, `'demo'`, `'guest'`).
   - Recibos de leitura em outras áreas (como `markGameNotificationsRead` em `js/database/gameDB.js` e `js/ui/gameNotifications.js`) são persistidos por perfil no banco via RPC parcial (`save_profile_game`).

## 2. Decisões de especificação

### 2.1. Critério temporal e elegibilidade para "recém-adicionado"

Uma tarefa é elegível ao indicador discreto (ex.: selo `Novo`) **somente se** todas as condições abaixo forem verdadeiras no instante `now`:

1. **Origem de evento importado:** `task.eventCandidateId != null` (exclui tarefas manuais, batches semanais, endgame e lembretes de calendário).
2. **Âncora válida de primeira importação:** `firstImportedAt` é um instante finito válido (`Number.isFinite(firstImportedAtMs)`).
3. **Janela de visibilidade ativa:** `0 <= (nowMs - firstImportedAtMs) < VISIBILITY_WINDOW_MS`.
   - **Janela recomendada:** **72 horas (`72 * 60 * 60 * 1000` ms = 3 dias)**.
   - Justificativa: cobre o ciclo diário de sincronização do GitHub Actions (07h30 Brasília / 10h30 UTC) mesmo que Cristian não abra o app no mesmo dia da importação, mantendo o indicador discreto e evitando que eventos antigos permaneçam marcados por semanas.
   - Fronteira exata: ao atingir `nowMs - firstImportedAtMs === VISIBILITY_WINDOW_MS`, o indicador expira imediatamente (`isNew === false`). Se `nowMs < firstImportedAtMs` (skew de relógio), o indicador não é exibido.
4. **Não visto/lido pelo perfil ativo:** `seenAt == null` (ou não há recibo de leitura registrado para o par `(profileId, editionKey/taskId)`).
5. **Tarefa visível/ativa no perfil:** tarefas concluídas (`isDone === true`) ou já removidas/expiradas podem ocultar o selo `Novo` para reduzir ruído visual, embora a persistência de `firstImportedAt` e `seenAt` permaneça íntegra.

### 2.2. Conservação da data original de primeira importação

A âncora `first_imported_at` pertence à **primeira importação da edição** em `public.tasks` (e opcionalmente espelhada em `public.event_candidates.first_imported_at` caso seja útil para auditoria):

- **Criação da edição (`INSERT INTO public.tasks`):**
  - Em `approve_event_candidate`, `sync_event_candidate` (primeira importação) e `approve_profile_candidate` (quando cria nova tarefa vinculada), gravar `first_imported_at = now()`.
- **Sincronizações repetidas (`syncGameEvents` -> `import_event_candidates` -> `sync_event_candidate`):**
  - Quando `c.task_id IS NOT NULL`, `approve_event_candidate` e `sync_event_candidate` executam `UPDATE public.tasks` **sem incluir `first_imported_at` no `SET`** (ou preservando via `coalesce(tasks.first_imported_at, now())`).
  - Atualizações de `expiration_date` (correção de prazo pela API ou edição manual), `start_at`, `cover_url` ou `description` **jamais** alteram `first_imported_at`.
  - Mesmo que `event_candidates.last_seen_at` avance a cada sincronização, `tasks.first_imported_at` permanece congelado na primeira importação da edição.
- **Nova edição do mesmo evento:**
  - Como `assignEditionKeys` gera um novo `external_id` para períodos disjuntos (ex.: `evento-x::2026-11-01T09:00:00Z`), uma nova edição cria um novo registro em `public.tasks` e recebe um novo `first_imported_at = now()`.
- **Materialização tardia em outro perfil:**
  - Se um perfil habilita o jogo dias depois de a edição já ter sido importada globalmente, `tasks.first_imported_at` já terá ultrapassado a janela de 72h, evitando marcar eventos antigos como recém-adicionados.

### 2.3. Persistência de visto/lido (`seen`)

Para evitar reaparecimento em recargas, `silentRefresh` ou troca de dispositivo:

- **Modelo recomendado:** Persistir `event_seen_at timestamptz` por perfil e tarefa em `public.profile_tasks` (ou chave equivalente vinculada a `(profile_id, task_id)`), retornado por `list_profile_tasks` e mapeado em `taskFromRow` como `eventSeenAt`.
- **Gatilho de marcação como visto:**
  - **Não** marcar como visto automaticamente durante `displayAllTasks({ silent: true })` nem no simples carregamento inicial da lista, para não apagar o indicador antes de Cristian notar o evento.
  - Marcar como visto (`event_seen_at = now()`) quando o usuário interagir explicitamente com o evento (ex.: clicar no selo/botão discreto de dispensar, concluir a tarefa, favoritar ou abrir edição) ou por ação explícita "Marcar novos como vistos".
- **Isolamento por perfil:**
  - Como `profile_tasks` é indexada por `(profile_id, task_id)`, marcar um evento como visto no perfil `cran` não oculta o indicador nos perfis `demo` ou `guest`.
- **Idempotência em atualizações de prazo/capa:**
  - Atualizar `expiration_date`, `cover_url` ou `start_at` da mesma edição **não** limpa `event_seen_at`. Uma vez visto naquela edição, continua visto.

### 2.4. Modo local/produção vs. modo demo

| Aspecto | Modo Local / Produção (Supabase) | Modo Demo (`demo/` + PGliteWorker) |
| --- | --- | --- |
| **Fonte de eventos** | `scripts/eventSync.js` consulta StarRailAssistant e grava `event_candidates` + chama `import_event_candidates`. | `demo/client.js` (`synchronizeDemoEvents`) lê `demo/catalogue.json` e chama `applyDemoCatalogue` (`demo/events.js`) -> `import_event_candidates`. |
| **Âncora `first_imported_at`** | `now()` do Postgres no momento da primeira importação da edição (`sync_event_candidate` / `approve_event_candidate`). | `now()` do PGlite no navegador no momento em que o visitante importa o evento pela primeira vez no `applyDemoCatalogue` (e **não** `entry.capturedAt`, que pode ser mais antigo que a janela de 72h). |
| **Sincronizações repetidas** | `syncGameEvents` atualiza `last_seen_at`; `first_imported_at` da tarefa permanece inalterado. | `synchronizeDemoEvents` ignora revisões iguais ou atualiza mudanças; `first_imported_at` permanece inalterado no IndexedDB (`idb://gacha-public-demo-v1-...`). |
| **Exemplos iniciais (`demo/seed.js`)** | Não existem exemplos sintéticos da demo. | Tarefas de exemplo criadas por `seedDemo` sem `event_candidates` (`eventCandidateId === null`) **não** recebem o indicador `Novo`. |
| **Filtragem de exibição** | `list_profile_tasks` retorna todas as tarefas ativas do perfil. | `createDemoClient` (`demo/database.js`) filtra `list_profile_tasks` por `isVisibleDemoTask(task, instant)` e `coverAvailable(row.cover_url)`. |
| **Reset / Restauração** | `reset_application_data()` limpa dados dos perfis; nova sincronização recria edições. | `restoreDemoExamples` recria o schema PGlite, reexecuta `installDemo` e `synchronizeDemoEvents({ force: true })`, zerando `event_seen_at` e reimportando os eventos do catálogo como novos. |

## 3. Contrato de integração sugerido para implementação futura

1. **Banco (`db/schema.sql` + migração incremental em `db/migrations/`):**
   - `tasks.first_imported_at timestamptz` (preenchido apenas na inserção de evento importado; preservado em `UPDATE`).
   - `profile_tasks.event_seen_at timestamptz` (opcionalmente atualizado via RPC `mark_profile_event_seen(p_profile_id, p_task_id)`).
   - `list_profile_tasks(p_profile_id)` já projeta `to_jsonb(t) || (to_jsonb(pt) ...)`, expondo ambos os campos sem quebrar contratos existentes.
2. **Frontend (`js/database/mappers/taskMapper.js` e `js/ui/taskUI.js`):**
   - `taskFromRow` mapeia `firstImportedAt` e `eventSeenAt`.
   - Função pura de avaliação (`isTaskNewEvent(task, now)`) usada por `createTaskRow` para renderizar uma indicação discreta (ex.: `<span class="task-new-badge">Novo</span>` dentro de `.task-summary`), preservando `task-favorite`, `task-cover` e `task-start`.
3. **Invariantes protegidos por teste:**
   - Cobertos inicialmente em `tests/tasksNewEventsIndicator.test.mjs` com relógio fixo, garantindo determinismo antes da alteração de schema/UI.
