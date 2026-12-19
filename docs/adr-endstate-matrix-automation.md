# ADR: Automação do Calendário de Endstate Matrix

- **Status:** Especificado (Issue #5 · Prioridade B.1)
- **Referências:** [Issue #5](https://github.com/cristianworth/GachaManagement-cloud/issues/5), [Roadmap](roadmap-priorities.md), [TODO 9.1](../TODO.md#91-evolu%C3%A7%C3%A3o-lote-%C3%BAnico-de-weeklies-e-desafios), [Expansão do lote](expanded-task-batch.md), [Inventário e plano do lote](task-batch-plan.md)

## 1. Contexto e Diagnóstico na `main`

Na `main`, o desafio **Endstate Matrix** (Wuthering Waves) integra o catálogo único de lotes (`public.task_batch_catalogue()` em `db/schema.sql`) com uma única fase estática catalogada manualmente:

- **Definição atual:** `('WuWa', 'endstate-matrix', 'Endstate Matrix', 'endgame', 0, null::integer, null::integer, '2026-11-10T20:00:00Z'::timestamptz, '3.7')`.
- **Identidade e semântica:** `refresh_type = 0` (sem repetição), `repeat_days = null`, `calendar_key = '3.7'` e `shared_key = 'endgame:WuWa:endstate-matrix:3.7'`. A âncora `2026-11-10T20:00:00Z` corresponde ao fim global da versão 3.7 (11/11/2026 às 04h UTC+8 / 10/11 às 17h de Brasília), derivado da API e aceito por Cristian para aquela fase.
- **Comportamento após vencimento (`anchor_at <= p_now`):**
  - `create_profile_extra_challenges()` e `apply_profile_task_batch()` não criam a tarefa nem gravam marcador em `profile_task_batch_items`; incrementam `deferred` e carregam normalmente os demais itens elegíveis do lote.
  - `list_profile_task_batch()` retorna `state = 'unavailable'` e `can_replace = false`.
  - `choose_profile_task_batch()` rejeita recriação de fase vencida (mensagem com `calendário`) e rejeita `calendar_key` não catalogado (ex.: `'3.8'`).
  - No frontend, `js/ui/taskBatchPicker.js` exibe o rótulo `Calendário da próxima fase pendente` com checkbox desabilitado, e `js/ui/taskUI.js` acrescenta `Endstate Matrix aguarda o calendário da próxima fase; nenhum prazo foi inventado.` sem abrir qualquer diálogo de data.
- **Lacuna observada:** `task_batch_catalogue()` não está conectado ao catálogo de banners (`js/data/banners/wuwa.json`) nem às fontes remotas (`scripts/syncEvents.js` / `starrailassistant.top/api/v1/activity/ww-en-US.json` / anúncios Kuro). Após `2026-11-10T20:00:00Z`, toda nova tentativa de carga cai no estado pendente até que uma nova fase seja confirmada e publicada centralmente.

## 2. Decisão Arquitetural

### 2.1. Fonte de dados verificável e registro de referência absoluta

1. **Fonte primária verificável (anúncios oficiais da Kuro Games):**
   - Páginas e JSONs de notícias oficiais do Wuthering Waves (`https://wutheringwaves.kurogames.com/en/main/news/detail/<id>` e `https://hw-media-cdn-mingchao.kurogame.com/akiwebsite/website2.0/json/G152/en/article/<id>.json`), que publicam as versões abrangidas pelo ciclo de Endstate Matrix / Adversity Vanguard e o horário de manutenção de fim de versão.
   - Conferência complementar via Game8 (`https://game8.co/games/Wuthering-Waves/archives/572518`) ou confirmação explícita de Cristian dentro do jogo quando o anúncio não detalhar o horário exato de encerramento da fase.
2. **Fonte auxiliar de descoberta (não suficiente isoladamente):**
   - O endpoint `https://starrailassistant.top/api/v1/activity/ww-en-US.json` expõe `version` e `endTime` na raiz do JSON (sem offset de fuso horário) e **não** lista Endstate Matrix em `activities[]`.
   - Esse endpoint pode sinalizar mudança de versão e data candidata de encerramento, mas nunca autoriza promover uma nova fase sem confirmação de fuso/manutenção em fonte oficial ou aceitação explícita registrada.
3. **Formato da referência absoluta:**
   - Cada fase confirmada deve registrar:
     - `calendar_key`: identificador estável da fase/versão (ex.: `'3.8'`).
     - `anchor_at`: instante absoluto em UTC (`timestamptz`, sufixo `Z`), convertido a partir da base verificada (global UTC+8 antes da manutenção ou servidor América UTC-5 fixo, sem usar horário de verão de Nova York nem fuso local da máquina).
     - `provenance`: URL da fonte verificada, base de fuso utilizada e data da conferência (seguindo o padrão de `js/data/banners/wuwa.json` e `tests/fixtures/wuwa-source-contract.json`).
4. **Proibição de extrapolação:**
   - Nunca presumir ciclo fixo de 42 dias (nem de 33 dias ou duração da versão anterior).
   - Nunca solicitar datas ou prazos ao usuário na interface de Tasks ou no modal do lote.

### 2.2. Frequência de atualização e verificação

- **Leitura no clique do usuário (zero chamadas remotas):** os botões **Carregar Lote** e **Escolher itens…** continuam consultando exclusivamente o catálogo central no banco (`task_batch_catalogue()`), preservando execução offline/determinística e resposta imediata.
- **Verificação fora da UI (pipeline/CI ou manutenção por versão):**
  1. **Gatilho principal (virada de versão):** verificar a próxima fase próximo ao vencimento da fase atual (`anchor_at`) ou na atualização de versão em `js/data/banners/wuwa.json`.
  2. **Checagem periódica diária (opcional no workflow de sincronização):** o job diário (`sync-genshin-events.yml`, às 10:30 UTC / 07:30 BRT) pode comparar a versão/término de `ww-en-US.json` com o `calendar_key` ativo e **apenas sinalizar** divergência ou fase vencida para revisão; não deve gravar automaticamente datas não verificadas em produção.

### 2.3. Comportamento de fallback (fase vencida ou sem confirmação)

Quando a fase catalogada estiver vencida (`anchor_at <= p_now`) ou não existir próxima fase confirmada:

1. **Não importar tarefa vencida:** `create_profile_extra_challenges()`, `apply_profile_task_batch()` e `choose_profile_task_batch()` não criam registro em `tasks`/`profile_tasks` nem marcador em `profile_task_batch_items` para o `calendar_key` vencido (`deferred += 1`).
2. **Informar calendário pendente:** `list_profile_task_batch()` expõe `state = 'unavailable'` e `can_replace = false`; a interface apresenta `Calendário da próxima fase pendente` no seletor e a mensagem `Endstate Matrix aguarda o calendário da próxima fase; nenhum prazo foi inventado.` no resumo da carga.
3. **Manter o lote automático:** todas as outras definições elegíveis (weeklies e endgames recorrentes) continuam sendo carregadas normalmente na mesma transação, sem bloquear o lote e sem abrir formulário de prazo.
4. **Preservar tarefas e decisões anteriores:** tarefas de fases já importadas anteriormente ou homônimos manuais `Endstate Matrix` mantêm seu prazo, conclusão, favorita e capa, e não têm `repeat_days` preenchido nem são removidos automaticamente.

### 2.4. Reconciliação de novas fases

Quando uma nova fase confirmada (ex.: `3.8`) for adicionada ao catálogo central com `anchor_at > p_now` e `refresh_type = 0`, `repeat_days = null`:

- O novo `shared_key` (`endgame:WuWa:endstate-matrix:<calendar_key>`) e a chave primária por `calendar_key` em `profile_task_batch_items` / `profile_task_batch_decisions` permitem ofertar a nova fase de forma independente.
- A reconciliação com perfis que já possuem tarefa ou exclusão de fase anterior deve respeitar homônimos manuais e exclusões intencionais, sem herdar conclusão de uma fase encerrada para a fase nova.

## 3. Estratégia de Validação

1. **Testes de contrato na `main` (`tests/endstateMatrixContract.test.mjs`):**
   - Executados com `node --test` e PGlite como `anon` (instalação nova e upgrade completo via `createTestDatabase`), além de DOM simulado (`domHarness.mjs`).
   - Protegem: entrada do catálogo sem recorrência (`refresh_type = 0`, `repeat_days = null`), criação antes de `anchor_at` com `shared_key` por fase, fallback automático após `anchor_at` (`unavailable`, `can_replace = false`, `deferred = 1` mantendo os outros 15 itens, rejeição de fase não catalogada), preservação de tarefas existentes e ausência de prompt de data na UI.
2. **Critérios para a futura implementação da automação:**
   - Adicionar fixture congelada da fonte verificada e testes unitários de conversão de fuso (UTC+8 global vs UTC-5 América, sem DST).
   - Validar instalação nova e migração incremental (`db/migrations/` + `db/schema.sql` + `tests/helpers/testDatabase.mjs`).
   - Executar validação UTF-8 estrita e suíte `npm test` completa no fechamento da entrega.
