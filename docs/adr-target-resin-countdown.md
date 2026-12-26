# ADR: Alerta de resina alvo com contagem regressiva (Issue #4)

**Status:** Especificado e com módulo puro validado (sem alteração de UI/SQL nesta entrega)  
**Referências:** Issue #4, [roadmap-priorities.md](roadmap-priorities.md), [resin-alerts-plan.md](resin-alerts-plan.md)

## 1. Contexto

O Gacha Management já calcula a previsão de resina cheia (`dateMaxStamina` e `maxStaminaAt`) ao salvar a resina atual em `Games` (`js/ui/gameUI.js` e `js/utils/dateUtils.js`) e recalcula a estimativa local a cada minuto enquanto a tela `Games` está visível (`estimateCurrentStamina`), pausando em segundo plano e atualizando ao retornar à aba.

A issue #4 pede um alerta de resina alvo dentro do site, por jogo e perfil em `Games`, permitindo definir ou remover uma meta, exibindo a hora prevista e o tempo restante (ou `"Alvo atingido"`), persistindo entre dispositivos, acompanhando novas leituras de resina e suspendendo a previsão quando faltarem dados válidos.

## 2. Decisões arquiteturais

### 2.1 Modelo de dados por jogo e perfil

- **Persistência em `profile_games.overrides`:** usar a chave `stamina_alert_target` dentro do `jsonb` `profile_games.overrides`, associada ao par `(profile_id, game_id)`. Isso evita criar tabela separada para um único inteiro e mantém o catálogo compartilhado `public.games` intocado.
- **Domínio e mapper:** `js/database/mappers/gameMapper.js` deverá expor `staminaAlertTarget: row.stamina_alert_target ?? null` em `gameFromRow(row)` (sem alterar a estrutura compartilhada dos jogos).
- **Regras de valor:**
  - Meta removida/ausente: `null` (ou chave ausente em `overrides`).
  - Meta ativa: inteiro positivo (`1 <= target <= capStamina`).

### 2.2 Persistência entre dispositivos e isolamento de escrita

- **RPC dedicada:** criar uma RPC pública (ex.: `save_profile_game_stamina_target(p_profile_id text, p_game_id bigint, p_target integer default null)`) com `security invoker`, `set search_path = public` e `grant execute ... to anon`.
- **Validações no banco:**
  - `perform public.require_profile_game(p_profile_id, p_game_id);` para garantir perfil válido e jogo selecionado.
  - Resolver `cap_stamina` efetivo (`coalesce((pg.overrides->>'cap_stamina')::numeric, g.cap_stamina)`).
  - Se `p_target is null`: remover a chave com `overrides = overrides - 'stamina_alert_target'`.
  - Se `p_target is not null`: exigir `p_target >= 1` e `p_target <= cap_stamina`, gravando `overrides = overrides || jsonb_build_object('stamina_alert_target', p_target)`.
- **Por que RPC dedicada em vez de `save_profile_game` completo:** evita que a edição da meta em um dispositivo sobrescreva `current_stamina`, `date_max_stamina`, `pending_tasks` ou `daily_state` gravados recentemente em outro dispositivo, seguindo o mesmo padrão de atualização parcial já usado em `saveGameDailyState`.
- **Leitura entre dispositivos:** `list_profile_games` já retorna `to_jsonb(g) || pg.overrides`. Assim, a carga inicial e a leitura periódica silenciosa (`silentRefresh`) recebem automaticamente a meta salva em outro dispositivo.
- **Ocultar e reexibir jogo:** desmarcar o jogo em `Selecionar jogos` marca `enabled = false` em `profile_games` sem apagar `overrides`, preservando a meta caso o jogo seja selecionado novamente.
- **Migração e testes SQL:** por convenção do repositório (`docs/project-conventions.md`), a implementação futura da RPC exigirá atualização de `db/schema.sql`, nova migração incremental em `db/migrations/` e inclusão na ordem explícita de `tests/helpers/testDatabase.mjs`.

### 2.3 Acompanhamento de novas leituras de resina

- A previsão da meta **não** é salva como timestamp separado no banco; ela é derivada em tempo real a partir de:
  - `dateMaxStamina` (instante absoluto em que a resina atinge `capStamina`),
  - `capStamina` (limite máximo de resina do jogo),
  - `staminaPerMinute` (campo legado que armazena **minutos por unidade regenerada**, conforme `js/utils/dateUtils.js`),
  - `staminaAlertTarget` (meta do perfil).
- Fórmula:
  $$\text{targetAt} = \text{dateMaxStamina} - (\text{capStamina} - \text{target}) \times \text{minutesPerUnit} \times 60\,000\text{ ms}$$
- Sempre que o usuário salvar uma nova leitura de resina (localmente em `Games`) ou receber uma nova leitura via `silentRefresh` de outro dispositivo, `dateMaxStamina` é atualizado e a mesma meta passa imediatamente a refletir a nova hora prevista e o novo tempo restante, sem regravar `stamina_alert_target`.
- A fórmula é matematicamente consistente com `estimateCurrentStamina(game, now)`: exatamente no instante `targetAt`, a resina estimada atinge `target` (inclusive para taxas fracionárias como `7.2` min/unidade de Arknights: Endfield).

### 2.4 Suspensão por dados inválidos ou ausentes

Quando houver uma meta definida (`staminaAlertTarget` não vazio), a previsão deve ser suspensa (`status: 'suspended'`) sem inventar horário, sem contagem negativa e sem apagar a meta salva no banco nos seguintes casos:

- `capStamina` ausente, não finito ou `<= 0` (`invalid_cap`);
- `staminaPerMinute` ausente, não finito ou `<= 0` (`invalid_rate`);
- meta não inteira ou `< 1` (`invalid_target`);
- meta maior que `capStamina`, por exemplo após redução do limite configurado (`target_exceeds_cap`);
- previsão base ausente (`!game.maxStaminaAt || !game.dateMaxStamina`) (`missing_forecast`) — preservando a regra de `estimateCurrentStamina` de que `maxStaminaAt` vazio indica jogo sem previsão salva mesmo que exista data padrão;
- `dateMaxStamina` inválido (`invalid_forecast`);
- relógio `now` inválido (`invalid_clock`).

Se não houver meta definida (`null`, `undefined` ou `''`), o estado é `unset` (nenhum alerta exibido).

## 3. Contrato do módulo puro (`js/utils/targetResinCountdown.js`)

O módulo é puro (sem DOM, sem rede, sem efeitos colaterais) e recebe o relógio `now` de forma injetável para cálculo determinístico.

### Constantes exportadas

- `TARGET_RESIN_STATUS`: `'unset' | 'suspended' | 'counting' | 'reached'`
- `TARGET_RESIN_SUSPEND_REASONS`: `'invalid_cap' | 'invalid_rate' | 'invalid_target' | 'target_exceeds_cap' | 'missing_forecast' | 'invalid_forecast' | 'invalid_clock'`

### Funções exportadas

1. `validateTargetResinValue(target, capStamina)`
   - Retorna `{ valid, target, reason }`.
   - Aceita `null`, `undefined` e `''` como remoção (`{ valid: true, target: null, reason: null }`).
   - Aceita inteiro seguro `>= 1` e `<= capStamina` (inclusive string numérica aparada).
2. `getGameRegenerationMinutesPerUnit(game)`
   - Lê `game?.staminaPerMinute` (minutos por unidade) e retorna número finito `> 0` ou `null`.
3. `calculateTargetResinCountdown(game, targetOrNow = new Date())`
   - Aceita `(game, now)` (lendo `game.staminaAlertTarget` / `game.stamina_alert_target`) ou `(game, { target, now })`.
   - Retorna `{ status, target, cap, minutesPerUnit, targetAt, remainingMs, remainingMinutes, isReached, reason }`.
   - Quando `targetMs <= nowMs`, retorna `status: 'reached'`, `isReached: true`, `remainingMs: 0`, `remainingMinutes: 0` (sem contagem negativa).
   - Quando `targetMs > nowMs`, retorna `status: 'counting'`, `remainingMs`, `remainingMinutes: Math.ceil(remainingMs / 60_000)`.
4. `formatTargetResinRemaining(remainingMs)`
   - `<= 0` -> `'Alvo atingido'`
   - `> 0` -> arredonda para cima em minutos (`1min`, `45min`, `2h 05min`, `1d 1h 05min`), evitando exibir `0min` antes de o alvo ser atingido.
5. `formatTargetResinAt(targetAt, now = new Date())`
   - Usa o fuso local do navegador apenas na apresentação: `HH:mm` no mesmo dia local de `now`, ou `DD/MM HH:mm` em outro dia.
6. `formatTargetResinCountdown(countdown, now = new Date())`
   - Retorna `{ statusText, predictedAtText, remainingText, displayText }`:
     - `unset` -> strings vazias;
     - `suspended` -> `'Previsão suspensa. Confira a resina e os parâmetros do jogo.'`;
     - `reached` -> `'Alvo atingido'`;
     - `counting` -> `Faltam <tempo> (<hora prevista>)`.

## 4. Integração futura com a UI de Games (fora do escopo atual)

- **Timer único:** reaproveitar o intervalo de 60s já gerenciado por `startStaminaEstimateTimer` / `stopStaminaEstimateTimer` em `js/ui/gameUI.js` (pausado quando `document.hidden` e recalculado em `visibilitychange`, encerrado ao sair da rota `/`). Não criar um segundo `setInterval`.
- **Preservação de rascunhos:** atualizações periódicas de exibição devem atualizar apenas os nós de leitura do countdown, preservando foco, seleção e valores digitados em `currentStamina` e `pendingTask` (assim como `updateStaminaEstimate` já faz).
- **Controles por linha:** campo/ação simples para definir, editar ou remover a meta do jogo no perfil ativo, validando com `validateTargetResinValue` antes de chamar a RPC. Em falha de gravação, manter o valor anterior exibido e informar via `setFeedback('gameListMessage', ..., 'error')`.
- **Limites do MVP:** o alerta opera com o site aberto; notificações push, som, múltiplos alvos por jogo e sincronização direta com contas dos jogos continuam fora deste escopo.
