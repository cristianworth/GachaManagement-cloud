# ADR: Avaliação e Contrato do Fallback EN/ZH nos Calendários de Eventos

**Issue:** `#7` (`cristianworth/GachaManagement-cloud`)  
**Status:** Avaliado e protegido por testes de contrato (sem alteração de comportamento em produção)

## Contexto

O sincronizador automático de eventos consome os calendários da API StarRailAssistant para cinco jogos ativos (`genshin`, `hsr`, `zzz`, `wuwa`, `nte`) definidos em `js/events/eventGames.js`. A issue `#7` pede a avaliação do fallback entre os calendários em inglês (`en-US`) e chinês (`zh-CN`), partindo de uma lacuna reproduzível em `en-US`, usando a fonte chinesa somente quando for possível confirmar que ela descreve a mesma edição, registrando a origem do prazo, preservando ajustes manuais e encaminhando horários ambíguos para revisão.

## Comportamento Atual Observado no Código

1. **Fonte exclusiva em `en-US` sem fallback automático para `zh-CN`:**
   - `EVENT_GAME_CATALOG` (`js/events/eventGames.js`) aponta exclusivamente para `https://starrailassistant.top/api/v1/activity/${game.apiKey}-en-US.json`.
   - `fetchCalendar` e `syncGameEvents` (`scripts/eventSync.js`) realizam uma única requisição para `game.url`. Se o endpoint `en-US` falhar (erro HTTP, JSON inválido, ausência de `activities`, lista vazia ou apenas eventos expirados), a sincronização lança erro e aborta antes de qualquer mutação no banco.

2. **Lacunas parciais dentro de uma resposta `en-US`:**
   - **Prazo final ausente ou inválido (`endTime`):** `normalizeStarRailAssistantActivities` (`js/events/starRailAssistant.js`) mantém `sourceEndAt: null`, `proposedEndAt: null` e `reviewReason: 'Data final ausente/inválida na fonte; informe o prazo manualmente.'`. No PostgreSQL (`sync_event_candidate` em `db/schema.sql`), `proposed_end_at IS NULL` encaminha o candidato para `status = 'pending'` e retorna `'review'`, sem importar tarefa automaticamente.
   - **Início ausente ou inválido (`startTime`) com `endTime` válido:** para GI/HSR/ZZZ, `validRange` fica falso e a conversão `-05:00` não é aplicada; o prazo proposto mantém `sourceEndAt` (`+08:00`), `external_id` usa `sourceEndAt` como fallback em `candidateFromActivity` (`js/events/eventCatalogue.js`), e `reviewReason` alerta sobre o início ausente. Para políticas explícitas (`wuwa-america`, `nte-america`), `validRange` exige `sourceStartAt` e `sourceEndAt` válidos, então início ausente resulta em `proposedStartAt: null`, `proposedEndAt: null` e revisão obrigatória.

3. **Identidade por edição e bloqueio de correspondência ambígua entre idiomas:**
   - A API não fornece ID por atividade; `candidateFromActivity` gera `external_id` como `${activityKey(name)}::${sourceStartAt ?? sourceEndAt ?? 'undated'}`.
   - `assignEditionKeys` (`js/events/eventCatalogue.js`) associa candidatos apenas dentro da mesma `source` e do mesmo `activityKey(name)`, aceitando sobreposição de períodos ou correspondência exata de `source_start_at`/`external_id`, e aborta com erro em qualquer ambiguidade.
   - Documentação histórica (`HANDOFF-events-auto-import.md`, `docs/wuwa-validation.md`, `TODO.md`) confirma que `en-US` e `zh-CN` usam fontes distintas no provedor, com nomes/capas diferentes e múltiplos eventos distintos compartilhando exatamente o mesmo intervalo (`startTime` e `endTime`). Portanto, correspondência por posição na lista ou apenas por datas é insegura.

4. **Origem do prazo e preservação de ajustes manuais:**
   - No schema atual (`db/schema.sql`), `event_candidates` registra `source` (ex.: `starrailassistant-genshin`), `source_start_at`, `source_end_at`, `proposed_start_at`, `proposed_end_at` e `review_reason`, enquanto `tasks` registra `event_deadline_manual`. Não há coluna dedicada para `locale`/`deadline_origin` (a origem `en-US` é implícita na `source`).
   - `reconcileCandidate` (`scripts/eventSync.js`) preserva `existing.status` (`approved`, `ignored`, `pending`), e o `PATCH` remove `status` do payload para não sobrescrever decisões concorrentes da interface.
   - `sync_event_candidate` (`db/schema.sql`) preserva `tasks.expiration_date` quando `tasks.event_deadline_manual = true` (retornando `'manual'`), atualizando apenas `start_at` e `cover_url` não vazia.

5. **Horários ambíguos ou não verificados encaminhados para revisão:**
   - Datas impossíveis (ex.: `2026-02-30T03:59:59`) são rejeitadas por `toUtc` (`null`) e mantidas em revisão.
   - Em GI/HSR/ZZZ, fins diferentes de `T03:59:59` mantêm o instante `+08:00` da Ásia com `reviewReason` explícito (`Prazo inicial usa o horário informado para Ásia; ajuste se o servidor América encerrar em outro horário.`).
   - Em WuWa (`js/events/wuwa.js`) e NTE (`js/events/nte.js`), edições desconhecidas ou alterações de horário não verificadas retornam `startOffset: null, endOffset: null` e `reviewReason` orientando conferência no Game8, impedindo importação automática com fuso presumido.

## Decisão e Guardrails para Implementação Futura

1. **Não habilitar fallback automático para `zh-CN` sem identidade explícita por edição:** nunca casar eventos `en-US` e `zh-CN` por índice de array nem exclusivamente por `startTime`/`endTime`. Qualquer associação entre idiomas exigirá mapeamento/alias explícito por jogo e edição, falhando fechado (revisão) quando ambígua.
2. **Manter `en-US` como fonte primária e explicitar a origem do prazo:** antes de ativar `zh-CN` em produção, registrar explicitamente se o prazo veio de `en-US`, `zh-CN` ou ajuste manual, preservando `review_reason` quando houver incerteza de fuso.
3. **Preservar decisões do usuário acima de qualquer fallback:** `tasks.event_deadline_manual = true` e `event_candidates.status = 'ignored'` nunca podem ser sobrescritos por dados vindos de `en-US` ou `zh-CN`.
4. **Encaminhar horários ambíguos para revisão:** manter `proposedEndAt = null` para edições não verificadas de WuWa/NTE e para datas ausentes/impossíveis/invertidas, e manter o aviso de revisão para horários não padronizados nos demais jogos.
