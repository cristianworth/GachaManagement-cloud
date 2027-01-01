# ADR: Avaliação e especificação da busca por nome de tarefa (Issue #11)

- **Status:** Proposta / Especificação técnica (`Refs #11`)
- **Contexto:** Item opcional da Issue #11 ("Avaliar busca por nome de tarefa"), listado no Tier C (ordem 3) de [roadmap-priorities.md](roadmap-priorities.md).

## 1. Diagnóstico do código atual

Na branch `main`, a listagem de tarefas (`Tasks`) funciona da seguinte forma:

1. **Carregamento completo por perfil:** `fetchAllTasks()` em `js/database/taskDB.js` chama `profileRpc('list_profile_tasks')`, trazendo todas as tarefas do perfil ativo para a memória (`loadedTasks` em `js/ui/taskUI.js`).
2. **Filtros atuais:** `index.html` (`.task-filters`) e `js/utils/taskFilters.js` (`filterTasks`) oferecem três filtros combinados:
   - Jogo (`#taskGameFilter`)
   - Intervalo de repetição (`#taskRefreshTypeFilter`, derivado de `RefreshTypeEnum.presets`)
   - Ocultar concluídas (`#taskHideCompleted`)
3. **Ordenação e paginação visual:** `renderTaskList()` em `js/ui/taskUI.js` aplica `sortTasks(filterTasks(...))` (ordenadas por `isFavorite` descendente, `expirationDate` ascendente e `id` ascendente) e fatia em páginas de 20 (padrão) ou 10 itens (`#taskPageSize`).
4. **Exibição na tabela:** `createTaskRow()` exibe apenas `task.description` (com estrela de favorita, capa opcional e nota de início futuro) junto com jogo, intervalo, prazo e ações.

### Há tarefas difíceis de localizar hoje? Quando a busca se justifica?

- **Cenário típico atual:** Um perfil ativo com os lotes semanais/endgame padrão (14+ definições em `WEEKLY_BATCHES` e `endgame`) somado a eventos importados dos 5 jogos ativos (GI, HSR, ZZZ, WuWa, NTE) e tarefas manuais facilmente ultrapassa 20–35 itens ativos. Quando `taskHideCompleted` está desmarcado ou há vários eventos com o mesmo intervalo/sem prazo, um único jogo pode passar de uma página (10 ou 20 itens).
- **Lacuna específica dos filtros atuais:** Os filtros atuais recortam por **categoria** (jogo, intervalo, conclusão), mas não por **texto**. Se o usuário lembra parte do nome de um evento ou tarefa manual (ex.: `"Echo"`, `"Domínio"`, `"Baú"`), precisa percorrer páginas ou alternar filtros.
- **Quando se justifica:** A implementação na UI se justifica assim que o usuário sentir atrito recorrente ao localizar eventos/tarefas específicas entre 2+ páginas, ou quando a lista ultrapassar ~30 tarefas ativas recorrentes. Como o custo de implementação é baixo e puramente local (sem alteração SQL), o campo pode ser adicionado de forma enxuta em `.task-filters` sem adicionar dependências.

## 2. Contrato de normalização sem acentos

Para atender buscas em português e inglês com digitação rápida, a comparação deve usar normalização determinística sobre `task.description`:

1. Valores `null` ou `undefined` normalizam para `''`.
2. Conversão para string e decomposição Unicode `NFD` (`.normalize('NFD')`).
3. Remoção de marcas diacríticas combinantes (`/[\u0300-\u036f]/g`).
4. Conversão para minúsculas (`.toLowerCase()`).
5. Remoção de espaços nas extremidades (`.trim()`) e colapso de sequências internas de whitespace para um único espaço (`/\s+/g` -> `' '`).
6. Correspondência por substring (`normalizedDescription.includes(normalizedQuery)`). Query vazia ou só com espaços corresponde a todas as tarefas.

**Escopo do campo buscado:** Apenas `task.description` (nome da tarefa). Não incluir `gameDescription` nem rótulo de intervalo na busca textual para evitar falsos positivos quando `#taskGameFilter` e `#taskRefreshTypeFilter` já cumprem esse papel.

**Implementação de referência isolada:** [js/utils/taskNameSearch.js](../js/utils/taskNameSearch.js) (`normalizeTaskSearchText`, `matchesTaskName`, `filterTasksByName`), coberta em `npm run test:node` por [tests/taskNameSearch.test.mjs](../tests/taskNameSearch.test.mjs).

## 3. Debounce vs filtro local vs filtro remoto

| Abordagem | Trade-offs | Decisão |
| --- | --- | --- |
| **Filtro local síncrono / debounce curto** | Zero chamadas ao Supabase; latência < 1 ms para dezenas/centenas de tarefas em `loadedTasks`; funciona offline e na demo PGlite. Sem debounce (ou debounce curto de ~150 ms apenas para evitar re-render a cada tecla), mantém resposta imediata. | **Recomendado: filtro local em `loadedTasks`**, com atualização direta no evento `input` (ou debounce opcional de 120–150 ms se o DOM crescer muito), sem consultas de rede. |
| **Filtro remoto (RPC / ILIKE no Supabase)** | Exigiria alteração de contrato SQL, extensão `unaccent` no Postgres para igualar `NFD`, tratamento de race conditions e perda da instantaneidade em listas pequenas. | **Rejeitado neste estágio.** Só deve ser considerado em conjunto com a frente `#12` (paginação real no Supabase) caso o volume por perfil passe de centenas de linhas. |

## 4. Combinação com filtros ativos existentes antes de paginar

A busca por nome deve compor em **AND lógico** com `#taskGameFilter`, `#taskRefreshTypeFilter` e `#taskHideCompleted`, **sempre antes** de `sortTasks()` e do corte de paginação (`slice(offset, offset + taskPageSize)`):

1. `filterTasks(loadedTasks, { gameId, interval, hideCompleted, query })` (ou composição direta com `filterTasksByName`) reduz a lista completa do perfil.
2. `sortTasks(...)` ordena favoritas → prazo → ID sobre o conjunto já filtrado.
3. Alterar o texto da busca deve resetar `taskPage = 1` (mesmo comportamento dos demais filtros em `updateTaskList()`), evitando páginas vazias ou índices inválidos.
4. `silentRefresh` e ações de tarefa (concluir, favoritar, editar, excluir/ignorar) devem preservar o termo digitado no input e recalcular a página válida (`Math.max(1, Math.min(taskPage, pageCount))`).

## 5. Acessibilidade e teclado

Quando o campo for integrado à barra `.task-filters` em `index.html` e `js/ui/taskUI.js`:

- **Label explícita e semântica:** `<label for="taskNameSearch">` visível (ou `aria-label` claro) associada a `<input id="taskNameSearch" type="search" autocomplete="off" ...>`.
- **Tecla `Escape`:** Pressionar `Escape` com o campo focado e não vazio deve limpar o texto, resetar `taskPage = 1`, re-renderizar a lista e manter o foco no próprio `#taskNameSearch` (evitando fechar modais por engano se nenhum dialog estiver aberto).
- **Atalho opcional:** Não sequestrar teclas simples; se houver atalho futuro (ex.: `/` fora de inputs), manter opcional e documentado.
- **Anúncio de resultados:** Reaproveitar `#taskListStatus` (`role="status" aria-live="polite"`) e `#taskPageStatus` (`role="status" aria-live="polite"`), que já anunciam a contagem filtrada (`"${tasks.length} activities"` ou `"No activities match the selected filters."`) e o intervalo paginado. Evitar anúncios redundantes por tecla quando em debounce.
- **Foco em tela estreita:** Seguir o padrão do tema (`css/sangonomiya.css`), com `min-height: 40px` e `focus-visible` preservado.

## 6. Critérios de aceite verificáveis

1. **Normalização sem acentos:** Buscar `"missao"` encontra `"Missão Diária"`, `"BAU"` encontra `"Baú Luxuoso"` e espaços extras nas bordas ou no meio são ignorados.
2. **Combinação antes da paginação:** Com 45 tarefas em 3 páginas, buscar um termo que corresponda a 3 itens na página 3 exibe os 3 itens na página 1 (`1–3 de 3 atividades · Página 1 de 1`), combinando com `#taskGameFilter`, `#taskRefreshTypeFilter` e `#taskHideCompleted`.
3. **Reset e preservação de página:** Digitar ou limpar a busca volta `taskPage` para `1`; favoritar, concluir ou executar `silentRefresh` mantém o texto digitado e uma página válida.
4. **Zero consultas extras:** Digitar, limpar ou paginar resultados filtrados não dispara novas chamadas a `profileRpc('list_profile_tasks')`.
5. **Acessibilidade e teclado:** O input possui `<label>` associada, limpa ao pressionar `Escape` mantendo o foco, e `#taskListStatus` / `#taskPageStatus` refletem o total filtrado sem perda de foco durante a digitação.
6. **Compatibilidade com frentes paralelas:** Nenhum arquivo de paginação remota (`#12`) ou fallback EN/ZH (`#7`) precisa ser alterado para adotar este contrato.
