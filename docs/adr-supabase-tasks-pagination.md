# ADR: Avaliação de paginação da consulta de tarefas no Supabase (Issue #12)

- **Status:** Proposto (condicionado a volume ou lentidão medidos)
- **Referência:** [Issue #12](https://github.com/cristianworth/GachaManagement-cloud/issues/12) · [Roadmap (Tier C · 4)](roadmap-priorities.md) · [Paginação visual atual (1.14.0)](task-pagination-stamina.md)

## Contexto

Na versão `1.22.0`, todas as leituras de tarefas passam por `fetchAllTasks()` em [js/database/taskDB.js](../js/database/taskDB.js), que invoca a RPC pública `public.list_profile_tasks(p_profile_id text)` definida em [db/schema.sql](../db/schema.sql).

Essa RPC agrega em um único `jsonb` todas as tarefas ativas do perfil selecionado (não deletadas, de jogos habilitados em `profile_games`, não ignoradas em `profile_event_decisions` e visíveis ao perfil), já ordenadas por:

```sql
order by pt.is_favorite desc, pt.expiration_date nulls last, t.id
```

No frontend:

1. **Lista paginada (`taskListView = false`) em [js/ui/taskUI.js](../js/ui/taskUI.js):** filtra em memória com `filterTasks` (`gameId`, `interval`, `hideCompleted`) e ordena com `sortTasks` em [js/utils/taskFilters.js](../js/utils/taskFilters.js), aplicando o corte de página (`20` por padrão ou `10`) apenas com `Array.prototype.slice`. Navegar entre páginas ou alterar filtros não consulta o banco.
2. **Calendário mensal (`taskMonthView = true`, padrão desde `1.22.0`):** agrupa todas as tarefas filtradas do mês exibido e exibe as sem prazo na seção `taskUndated`.
3. **Outros consumidores de `fetchAllTasks()`:**
   - [js/ui/gameUI.js](../js/ui/gameUI.js) lista até três favoritas pendentes por jogo na tela de Games;
   - `fetchTaskById`, `fetchTasksByGame`, `hasAnyTask` e `fetchAllOverdueTasks` em [js/database/taskDB.js](../js/database/taskDB.js);
   - [demo/database.js](../demo/database.js) e [scripts/previewProfiles.js](../scripts/previewProfiles.js), que mantêm listas explícitas de RPCs permitidas e filtragem de visibilidade na demo pública.

Como o Gacha Management é uma aplicação de uso pessoal (um usuário frequente e poucos jogos), a paginação visual no cliente atende ao uso atual sem custo adicional de latência ou complexidade. Conforme o roadmap, a paginação SQL na consulta é **condicionada a volume ou lentidão medidos**.

## Decisão

1. **Manter a arquitetura atual** (leitura única via `list_profile_tasks` + filtragem e paginação no cliente) até que métricas reais de uso indiquem degradação (por exemplo, aumento perceptível no tempo de resposta da RPC ou payload elevado por perfil).
2. **Quando a mudança for justificada por evidência**, adotar **paginação por `LIMIT / OFFSET` em uma nova RPC dedicada por perfil** (ex.: `public.list_profile_tasks_page(...)`), preservando `public.list_profile_tasks(p_profile_id)` para os fluxos que precisam da lista completa ou agregação por mês/favoritas.

## Alternativas avaliadas: `OFFSET / LIMIT` vs. `Keyset / Cursor`

| Critério | Opção A: `LIMIT / OFFSET` + `total_count` | Opção B: `Keyset / Cursor` |
| --- | --- | --- |
| **Contagem total (`Z atividades`) e total de páginas** | Nativa na mesma query com `count(*) over()` (ou consulta dedicada com os mesmos filtros). | Não fornece total nem número de páginas sem executar um `COUNT(*)` separado com os mesmos filtros. |
| **Ordenação estável** | Simples: `ORDER BY pt.is_favorite DESC, pt.expiration_date ASC NULLS LAST, t.id ASC`. | Exige predicados compostos complexos para lidar com `is_favorite DESC` + `expiration_date ASC NULLS LAST` + `t.id ASC`. |
| **Recuo de página ao esvaziar a última página** | Direto: se `offset >= total_count`, o cliente ou a RPC recua para a última página válida. | Difícil de calcular sem conhecer a posição absoluta ou reconsultar desde o início. |
| **Estabilidade sob mutações concorrentes** | Pode ocorrer deslocamento (*drift*) se itens forem inseridos/removidos entre cliques de página. | Evita *drift* ao avançar/recuar a partir do último item visto. |
| **Custo em escala** | Degrada apenas com `OFFSET` muito alto (dezenas de milhares de linhas descartadas). | Constante $O(\log N)$ com índice adequado. |

**Justificativa da escolha (Opção A):**
O caso de uso é pessoal, com volume esperado na casa de dezenas a poucas centenas de tarefas ativas por perfil. Nesse patamar, o custo de `OFFSET` é irrelevante, enquanto a interface atual depende diretamente de:
- exibir `X–Y de Z atividades · Página P de N`;
- manter a página atual ou recuar automaticamente quando concluir/favoritar/excluir/ignorar esvazia a última página;
- combinar três filtros independentes (`gameId`, `interval`, `hideCompleted`).

## Impacto em filtros, ordenação e contrato

Se a paginação SQL for implementada no futuro, ela deve respeitar integralmente os contratos abaixo:

### 1. Filtros antes do limite e da contagem

Todos os filtros de visibilidade do perfil e os filtros da UI devem ser aplicados **antes** do `ORDER BY` e do `LIMIT/OFFSET`, e sobre o **mesmo conjunto** usado para calcular `total_count`:

- Visibilidade do perfil: `pt.profile_id = p_profile_id`, `not pt.deleted`, `pg.enabled`, `coalesce(d.status, '') <> 'ignored'` e `(t.owner_profile_id is null or t.owner_profile_id = p_profile_id)`.
- `p_game_id bigint default null`: filtra `t.game_id = p_game_id` quando informado.
- `p_hide_completed boolean default false`: filtra `not pt.is_done` quando verdadeiro.
- `p_interval integer default null`: **deve replicar exatamente `RefreshTypeEnum.getPresetId(task)`** de [js/enums/RefreshTypeEnum.js](../js/enums/RefreshTypeEnum.js), não apenas comparar `pt.refresh_type = p_interval`:
  - `0` → `pt.refresh_type = 0`
  - `9` ou `10` → `pt.refresh_type = p_interval` (recorrência fixa por dia do mês)
  - `1`, `2`, `6` → `pt.refresh_type not in (0, 9, 10)` e intervalo efetivo `coalesce(pt.repeat_days, legacy_days)` igual a `1`, `7` ou **`30`** (atenção: tarefas legadas com `refresh_type = 6` e `repeat_days = 31` ou `null` resolvem para `31` dias, pertencendo ao preset `8` *Custom*, não ao `6` *Monthly*).
  - `8` → `pt.refresh_type not in (0, 9, 10)` e intervalo efetivo diferente de `1, 7, 30`.

### 2. Ordenação estável

A ordenação SQL deve permanecer idêntica a `sortTasks` em [js/utils/taskFilters.js](../js/utils/taskFilters.js):

```sql
order by pt.is_favorite desc, pt.expiration_date asc nulls last, t.id asc
```

Como `t.id` é chave primária (`bigint`), não há empates possíveis; a ordem entre páginas é determinística.

### 3. Contagem total correspondente

- A RPC paginada deve retornar, em uma única chamada, os itens da página (`items`) e o total filtrado (`total_count`), por exemplo via `count(*) over()` na CTE/subconsulta filtrada (ou `0` quando não houver correspondências).
- Quando `p_offset >= total_count` e `total_count > 0`, a interface (ou a própria RPC) deve ajustar para a última página válida para manter o comportamento atual de recuo ao concluir, excluir ou ignorar o último item da página.

### 4. Impacto em outros módulos

- **Modo Mês (`taskMonthView`) e Favoritas em Games (`gameUI.js`):** continuam precisando das tarefas do mês ou das favoritas por jogo sem corte de página de lista; por isso `list_profile_tasks` deve ser preservada (ou complementada por consulta específica), evitando quebrar o calendário mensal ou o painel de favoritas.
- **Navegação e atualização silenciosa (`silentRefresh.js`):** a paginação remota torna a troca de página assíncrona. Será necessário descartar respostas obsoletas (controle por token/versão de leitura, como já existe em `gameUI.js`) e preservar a página selecionada durante `silentRefresh`.
- **Demo e prévia (`demo/database.js`, `scripts/previewProfiles.js`):** qualquer nova RPC pública precisa constar na lista de RPCs permitidas e respeitar a regra de visibilidade da demo (`isVisibleDemoTask`), caso seja usada nesses ambientes.

## Critérios de aceite (para futura implementação)

1. **Evidência prévia:** registro de medição de latência ou volume que justifique sair da paginação em memória.
2. **Contrato SQL e migração:** nova RPC pública por perfil em `db/schema.sql` e migração incremental em `db/migrations/` (registrada em `tests/helpers/testDatabase.mjs`), mantendo compatibilidade com `anon` e RLS.
3. **Paridade de filtros e ordem:** resultados e `total_count` da RPC paginada idênticos aos produzidos por `sortTasks(filterTasks(list_profile_tasks(...)))` em todos os filtros (`gameId`, `interval` incluindo legado de 31 dias, `hideCompleted`).
4. **Estabilidade de página:** navegação `Anterior`/`Próxima`, troca de tamanho `10`/`20`, reset para página 1 ao trocar filtro e recuo automático quando a última página fica vazia.
5. **Proteção contra respostas fora de ordem:** trocas rápidas de página ou perfil não podem sobrescrever a lista com resultados de requisições anteriores.
6. **Cobertura de testes:** testes PGlite (`anon` em banco novo e atualizado) validando filtros antes do `LIMIT/OFFSET`, ordenação estável e `total_count`, além de testes DOM simulando paginação assíncrona e descarte de respostas obsoletas.
