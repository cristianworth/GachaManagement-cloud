// Pure target-resin alert state transitions and safe timer scheduling helpers.

import { TARGET_RESIN_STATUS, calculateTargetResinCountdown } from './targetResinCountdown.js';

// Maximum signed 32-bit integer delay supported by standard setTimeout implementations (~24.85 days).
export const MAX_TIMEOUT_DELAY_MS = 2_147_483_647;

/**
 * Clamps a timer delay to a safe, non-negative, finite millisecond integer.
 * Returns `null` when the delay is not a finite number.
 */
export function clampTimerDelayMs(delayMs, maxDelayMs = MAX_TIMEOUT_DELAY_MS) {
    if (typeof delayMs !== 'number' || !Number.isFinite(delayMs)) {
        return null;
    }

    const effectiveMax = typeof maxDelayMs === 'number' && Number.isFinite(maxDelayMs) && maxDelayMs >= 0
        ? Math.min(MAX_TIMEOUT_DELAY_MS, Math.floor(maxDelayMs))
        : MAX_TIMEOUT_DELAY_MS;

    if (delayMs <= 0) {
        return 0;
    }

    return Math.min(effectiveMax, Math.ceil(delayMs));
}

/**
 * Creates a fresh, untriggered alert state entry.
 */
export function createInitialAlertState() {
    return {
        fingerprint: null,
        triggered: false,
        triggeredAt: null,
        lastStatus: TARGET_RESIN_STATUS.UNSET,
    };
}

/**
 * Builds a deterministic fingerprint for the active target/resin configuration.
 * Returns `null` when the countdown is unset or suspended.
 */
export function buildTargetResinAlertFingerprint(game, countdown) {
    if (!countdown) return null;
    if (
        countdown.status !== TARGET_RESIN_STATUS.COUNTING
        && countdown.status !== TARGET_RESIN_STATUS.REACHED
    ) {
        return null;
    }

    const targetAtMs = countdown.targetAt instanceof Date ? countdown.targetAt.getTime() : NaN;
    if (!Number.isFinite(targetAtMs)) {
        return null;
    }

    const rawCurrent = game?.currentStamina ?? game?.current_stamina;
    let currentStamina = 'none';
    if (rawCurrent !== null && rawCurrent !== undefined && rawCurrent !== '') {
        const numericCurrent = Number(rawCurrent);
        currentStamina = Number.isFinite(numericCurrent) ? numericCurrent : 'invalid';
    }

    const rawDateMaxMs = game?.dateMaxStamina ? new Date(game.dateMaxStamina).getTime() : NaN;
    const dateMaxMs = Number.isFinite(rawDateMaxMs) ? rawDateMaxMs : null;

    return JSON.stringify([
        countdown.target,
        countdown.cap,
        countdown.minutesPerUnit,
        targetAtMs,
        currentStamina,
        dateMaxMs,
    ]);
}

function normalizeIsoTimestamp(now) {
    const date = new Date(now);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/**
 * Evaluates a pure alert state transition for a single game at `now`.
 * Resets trigger history when resin or target configuration changes and suppresses duplicate triggers.
 */
export function evaluateTargetResinAlert(previousState, game, now = new Date()) {
    const prior = previousState ?? createInitialAlertState();
    const countdown = calculateTargetResinCountdown(game, now);
    const fingerprint = buildTargetResinAlertFingerprint(game, countdown);
    const priorFingerprint = prior.fingerprint ?? null;
    const configChanged = priorFingerprint !== fingerprint;
    const wasReset = configChanged && priorFingerprint !== null;

    if (fingerprint === null) {
        return {
            nextState: {
                fingerprint: null,
                triggered: false,
                triggeredAt: null,
                lastStatus: countdown.status,
            },
            countdown,
            shouldTrigger: false,
            isReached: false,
            wasReset,
            duplicateSuppressed: false,
        };
    }

    const alreadyTriggered = !configChanged && Boolean(prior.triggered);

    if (countdown.status === TARGET_RESIN_STATUS.REACHED) {
        if (!alreadyTriggered) {
            return {
                nextState: {
                    fingerprint,
                    triggered: true,
                    triggeredAt: normalizeIsoTimestamp(now),
                    lastStatus: TARGET_RESIN_STATUS.REACHED,
                },
                countdown,
                shouldTrigger: true,
                isReached: true,
                wasReset,
                duplicateSuppressed: false,
            };
        }

        return {
            nextState: {
                fingerprint,
                triggered: true,
                triggeredAt: prior.triggeredAt ?? null,
                lastStatus: TARGET_RESIN_STATUS.REACHED,
            },
            countdown,
            shouldTrigger: false,
            isReached: true,
            wasReset: false,
            duplicateSuppressed: true,
        };
    }

    return {
        nextState: {
            fingerprint,
            triggered: false,
            triggeredAt: null,
            lastStatus: countdown.status,
        },
        countdown,
        shouldTrigger: false,
        isReached: false,
        wasReset,
        duplicateSuppressed: false,
    };
}

function assertValidKey(key) {
    if (key === null || key === undefined || key === '') {
        throw new TypeError('Target resin alert key must be a non-empty value.');
    }
}

/**
 * Creates a stateful alert controller with duplicate suppression, config-change resets,
 * clamped timer scheduling, and cancellation/disposal safety.
 */
export function createTargetResinAlertController(options = {}) {
    const getNow = typeof options.now === 'function' ? options.now : () => new Date();
    const scheduleTimeout = typeof options.setTimeout === 'function'
        ? options.setTimeout
        : (fn, delay) => globalThis.setTimeout(fn, delay);
    const cancelTimeout = typeof options.clearTimeout === 'function'
        ? options.clearTimeout
        : id => globalThis.clearTimeout(id);
    const maxDelayMs = options.maxDelayMs ?? MAX_TIMEOUT_DELAY_MS;
    const onTrigger = typeof options.onTrigger === 'function' ? options.onTrigger : null;
    const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null;

    const entries = new Map();
    let disposed = false;

    function clearEntryTimer(entry) {
        if (!entry) return;
        entry.generation += 1;
        if (entry.timerId !== null) {
            const timerId = entry.timerId;
            entry.timerId = null;
            cancelTimeout(timerId);
        }
    }

    function syncGame(key, game) {
        assertValidKey(key);
        if (disposed) {
            return {
                key,
                disposed: true,
                countdown: null,
                state: null,
                shouldTrigger: false,
                isReached: false,
                wasReset: false,
                duplicateSuppressed: false,
                scheduledDelayMs: null,
            };
        }

        let entry = entries.get(key);
        if (!entry) {
            entry = {
                state: createInitialAlertState(),
                timerId: null,
                generation: 0,
                game: null,
            };
            entries.set(key, entry);
        }

        clearEntryTimer(entry);
        entry.game = game;

        const evaluation = evaluateTargetResinAlert(entry.state, game, getNow());
        entry.state = evaluation.nextState;

        let scheduledDelayMs = null;

        if (evaluation.shouldTrigger && onTrigger) {
            onTrigger({
                key,
                game,
                countdown: evaluation.countdown,
                state: { ...entry.state },
            });
        }

        // Re-check disposed and entry presence in case onTrigger disposed or removed this key.
        if (!disposed && entries.get(key) === entry && evaluation.countdown.status === TARGET_RESIN_STATUS.COUNTING) {
            const delayMs = clampTimerDelayMs(evaluation.countdown.remainingMs, maxDelayMs);
            if (delayMs !== null) {
                const expectedGeneration = entry.generation;
                scheduledDelayMs = delayMs;
                entry.timerId = scheduleTimeout(() => {
                    if (disposed) return;
                    const currentEntry = entries.get(key);
                    if (!currentEntry || currentEntry !== entry || currentEntry.generation !== expectedGeneration) {
                        return;
                    }
                    currentEntry.timerId = null;
                    syncGame(key, currentEntry.game);
                }, delayMs);
            }
        }

        const result = {
            key,
            disposed: false,
            countdown: evaluation.countdown,
            state: { ...entry.state },
            shouldTrigger: evaluation.shouldTrigger,
            isReached: evaluation.isReached,
            wasReset: evaluation.wasReset,
            duplicateSuppressed: evaluation.duplicateSuppressed,
            scheduledDelayMs,
        };

        if (!disposed && onStateChange) {
            onStateChange(result);
        }

        return result;
    }

    function syncGames(items = []) {
        if (disposed) return [];

        const normalized = [];
        const nextKeys = new Set();

        for (const item of items) {
            const hasExplicitKey = item !== null && typeof item === 'object' && Object.hasOwn(item, 'key');
            const key = hasExplicitKey ? item.key : item?.id;
            const game = hasExplicitKey ? item.game : item;
            assertValidKey(key);
            nextKeys.add(key);
            normalized.push({ key, game });
        }

        for (const existingKey of [...entries.keys()]) {
            if (!nextKeys.has(existingKey)) {
                remove(existingKey);
            }
        }

        return normalized.map(({ key, game }) => syncGame(key, game));
    }

    function cancel(key) {
        assertValidKey(key);
        const entry = entries.get(key);
        if (!entry) return false;
        const hadTimer = entry.timerId !== null;
        clearEntryTimer(entry);
        return hadTimer;
    }

    function remove(key) {
        assertValidKey(key);
        const entry = entries.get(key);
        if (!entry) return false;
        clearEntryTimer(entry);
        entries.delete(key);
        return true;
    }

    function cancelAll() {
        for (const entry of entries.values()) {
            clearEntryTimer(entry);
        }
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        cancelAll();
        entries.clear();
    }

    function getState(key) {
        assertValidKey(key);
        const entry = entries.get(key);
        return entry ? { ...entry.state } : null;
    }

    function hasActiveTimer(key) {
        assertValidKey(key);
        const entry = entries.get(key);
        return Boolean(entry && entry.timerId !== null);
    }

    function getActiveTimerCount() {
        let count = 0;
        for (const entry of entries.values()) {
            if (entry.timerId !== null) count += 1;
        }
        return count;
    }

    return {
        syncGame,
        syncGames,
        cancel,
        remove,
        cancelAll,
        dispose,
        getState,
        hasActiveTimer,
        getActiveTimerCount,
        isDisposed: () => disposed,
    };
}
