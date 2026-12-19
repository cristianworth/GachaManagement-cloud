import test from 'node:test';
import assert from 'node:assert/strict';
import { TARGET_RESIN_STATUS } from '../js/utils/targetResinCountdown.js';
import {
    MAX_TIMEOUT_DELAY_MS,
    buildTargetResinAlertFingerprint,
    clampTimerDelayMs,
    createInitialAlertState,
    createTargetResinAlertController,
    evaluateTargetResinAlert,
} from '../js/utils/targetResinAlertState.js';

const baseGame = (overrides = {}) => ({
    id: 1,
    capStamina: 240,
    staminaPerMinute: 6,
    currentStamina: 120,
    maxStaminaAt: 'Saved forecast',
    dateMaxStamina: new Date('2026-10-12T18:00:00Z'),
    staminaAlertTarget: 180,
    ...overrides,
});

function createFakeTimers(initialIso = '2026-10-12T11:00:00Z') {
    let currentMs = new Date(initialIso).getTime();
    let nextId = 0;
    const active = new Map();

    const setTimeout = (fn, delay) => {
        const id = ++nextId;
        active.set(id, { fn, delay, runAtMs: currentMs + delay });
        return id;
    };

    const clearTimeout = id => {
        active.delete(id);
    };

    const advanceBy = ms => {
        const targetMs = currentMs + ms;
        while (true) {
            let nextEntry = null;
            let nextTimerId = null;
            for (const [id, entry] of active.entries()) {
                if (entry.runAtMs <= targetMs && (!nextEntry || entry.runAtMs < nextEntry.runAtMs)) {
                    nextEntry = entry;
                    nextTimerId = id;
                }
            }
            if (!nextEntry) break;
            currentMs = nextEntry.runAtMs;
            active.delete(nextTimerId);
            nextEntry.fn();
        }
        currentMs = targetMs;
    };

    const getPendingCallbacks = () => [...active.values()].map(entry => entry.fn);

    return {
        now: () => new Date(currentMs),
        setTime: iso => { currentMs = new Date(iso).getTime(); },
        setTimeout,
        clearTimeout,
        advanceBy,
        getActiveCount: () => active.size,
        getPendingCallbacks,
    };
}

test('clampTimerDelayMs enforces finite, non-negative, and 32-bit safe bounds', () => {
    assert.equal(clampTimerDelayMs(0), 0);
    assert.equal(clampTimerDelayMs(-250), 0);
    assert.equal(clampTimerDelayMs(150.2), 151);
    assert.equal(clampTimerDelayMs(60_000), 60_000);
    assert.equal(clampTimerDelayMs(MAX_TIMEOUT_DELAY_MS), MAX_TIMEOUT_DELAY_MS);
    assert.equal(clampTimerDelayMs(MAX_TIMEOUT_DELAY_MS + 50_000), MAX_TIMEOUT_DELAY_MS);
    assert.equal(clampTimerDelayMs(10_000, 5_000), 5_000);
    assert.equal(clampTimerDelayMs(MAX_TIMEOUT_DELAY_MS + 5_000, -1), MAX_TIMEOUT_DELAY_MS);
    assert.equal(clampTimerDelayMs(MAX_TIMEOUT_DELAY_MS + 5_000, Infinity), MAX_TIMEOUT_DELAY_MS);

    for (const invalid of [NaN, Infinity, -Infinity, null, undefined, '1000', true, {}]) {
        assert.equal(clampTimerDelayMs(invalid), null);
    }
});

test('evaluateTargetResinAlert handles target reached and suppresses duplicate triggers', () => {
    const game = baseGame(); // target 180 reached at 2026-10-12T12:00:00Z

    const counting = evaluateTargetResinAlert(
        createInitialAlertState(),
        game,
        new Date('2026-10-12T11:30:00Z')
    );
    assert.equal(counting.countdown.status, TARGET_RESIN_STATUS.COUNTING);
    assert.equal(counting.shouldTrigger, false);
    assert.equal(counting.isReached, false);
    assert.equal(counting.duplicateSuppressed, false);
    assert.equal(counting.nextState.triggered, false);

    const exact = evaluateTargetResinAlert(
        counting.nextState,
        game,
        new Date('2026-10-12T12:00:00Z')
    );
    assert.equal(exact.countdown.status, TARGET_RESIN_STATUS.REACHED);
    assert.equal(exact.shouldTrigger, true);
    assert.equal(exact.isReached, true);
    assert.equal(exact.duplicateSuppressed, false);
    assert.equal(exact.nextState.triggered, true);
    assert.equal(exact.nextState.triggeredAt, '2026-10-12T12:00:00.000Z');

    const later = evaluateTargetResinAlert(
        exact.nextState,
        game,
        new Date('2026-10-12T12:15:00Z')
    );
    assert.equal(later.countdown.status, TARGET_RESIN_STATUS.REACHED);
    assert.equal(later.shouldTrigger, false);
    assert.equal(later.isReached, true);
    assert.equal(later.duplicateSuppressed, true);
    assert.equal(later.nextState.triggered, true);
    assert.equal(later.nextState.triggeredAt, '2026-10-12T12:00:00.000Z');
});

test('evaluateTargetResinAlert resets trigger state when resin or target changes', () => {
    const initialGame = baseGame(); // target 180 reached at 12:00Z
    const triggered = evaluateTargetResinAlert(
        createInitialAlertState(),
        initialGame,
        new Date('2026-10-12T12:05:00Z')
    );
    assert.equal(triggered.shouldTrigger, true);

    // Changing resin reading shifts forecast and resets alert state.
    const updatedResinGame = baseGame({
        currentStamina: 100,
        dateMaxStamina: new Date('2026-10-12T20:00:00Z'), // target 180 now at 14:00Z
    });
    const afterResinChange = evaluateTargetResinAlert(
        triggered.nextState,
        updatedResinGame,
        new Date('2026-10-12T12:06:00Z')
    );
    assert.equal(afterResinChange.wasReset, true);
    assert.equal(afterResinChange.shouldTrigger, false);
    assert.equal(afterResinChange.countdown.status, TARGET_RESIN_STATUS.COUNTING);
    assert.equal(afterResinChange.nextState.triggered, false);

    // Reaching the updated resin target triggers once again.
    const reTriggered = evaluateTargetResinAlert(
        afterResinChange.nextState,
        updatedResinGame,
        new Date('2026-10-12T14:00:00Z')
    );
    assert.equal(reTriggered.shouldTrigger, true);

    // Changing target to another already-reached value resets and triggers for the new target.
    const loweredTargetGame = baseGame({
        currentStamina: 100,
        dateMaxStamina: new Date('2026-10-12T20:00:00Z'),
        staminaAlertTarget: 160, // reached at 12:00Z
    });
    const afterTargetChange = evaluateTargetResinAlert(
        reTriggered.nextState,
        loweredTargetGame,
        new Date('2026-10-12T14:01:00Z')
    );
    assert.equal(afterTargetChange.wasReset, true);
    assert.equal(afterTargetChange.shouldTrigger, true);
    assert.equal(afterTargetChange.duplicateSuppressed, false);

    // Clearing target or suspending forecast resets fingerprint.
    const cleared = evaluateTargetResinAlert(
        afterTargetChange.nextState,
        baseGame({ staminaAlertTarget: null }),
        new Date('2026-10-12T14:02:00Z')
    );
    assert.equal(cleared.wasReset, true);
    assert.equal(cleared.shouldTrigger, false);
    assert.equal(cleared.nextState.fingerprint, null);
    assert.equal(cleared.nextState.triggered, false);
});

test('buildTargetResinAlertFingerprint returns null for unset or suspended games', () => {
    const unset = evaluateTargetResinAlert(null, baseGame({ staminaAlertTarget: '' }), new Date('2026-10-12T11:00:00Z'));
    assert.equal(buildTargetResinAlertFingerprint(baseGame({ staminaAlertTarget: '' }), unset.countdown), null);

    const suspended = evaluateTargetResinAlert(null, baseGame({ maxStaminaAt: '' }), new Date('2026-10-12T11:00:00Z'));
    assert.equal(buildTargetResinAlertFingerprint(baseGame({ maxStaminaAt: '' }), suspended.countdown), null);
});

test('controller schedules safe timers, fires once on reach, and resets on resin/target changes', () => {
    const timers = createFakeTimers('2026-10-12T11:00:00Z');
    const triggers = [];
    const stateChanges = [];

    const controller = createTargetResinAlertController({
        now: timers.now,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        onTrigger: payload => triggers.push(payload),
        onStateChange: payload => stateChanges.push(payload),
    });

    const game = baseGame(); // target 180 at 12:00:00Z (60 minutes away)
    const initial = controller.syncGame(1, game);
    assert.equal(initial.scheduledDelayMs, 60 * 60_000);
    assert.equal(controller.hasActiveTimer(1), true);
    assert.equal(controller.getActiveTimerCount(), 1);
    assert.equal(triggers.length, 0);

    // Re-syncing the same game replaces the timer without creating duplicates.
    timers.setTime('2026-10-12T11:30:00Z');
    const resynced = controller.syncGame(1, game);
    assert.equal(resynced.scheduledDelayMs, 30 * 60_000);
    assert.equal(controller.getActiveTimerCount(), 1);

    // Advancing to target triggers once and leaves no active timer.
    timers.advanceBy(30 * 60_000);
    assert.equal(triggers.length, 1);
    assert.equal(triggers[0].key, 1);
    assert.equal(controller.hasActiveTimer(1), false);
    assert.equal(controller.getActiveTimerCount(), 0);

    // Subsequent sync while still reached suppresses duplicate trigger.
    timers.advanceBy(5 * 60_000);
    const duplicate = controller.syncGame(1, game);
    assert.equal(duplicate.shouldTrigger, false);
    assert.equal(duplicate.duplicateSuppressed, true);
    assert.equal(triggers.length, 1);

    // Saving new resin schedules a fresh countdown and triggers again when reached.
    const updatedGame = baseGame({
        currentStamina: 150,
        dateMaxStamina: new Date('2026-10-12T19:00:00Z'), // target 180 at 13:00Z
    });
    const rescheduled = controller.syncGame(1, updatedGame);
    assert.equal(rescheduled.wasReset, true);
    assert.equal(controller.hasActiveTimer(1), true);
    timers.advanceBy(55 * 60_000);
    assert.equal(triggers.length, 2);
    assert.equal(stateChanges.at(-1).isReached, true);

    controller.dispose();
});

test('controller clamps long countdowns and chains intermediate wakeups safely', () => {
    const timers = createFakeTimers('2026-10-12T11:00:00Z');
    const triggers = [];

    const controller = createTargetResinAlertController({
        now: timers.now,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        maxDelayMs: 20 * 60_000,
        onTrigger: payload => triggers.push(payload),
    });

    const game = baseGame(); // 60 minutes until 12:00:00Z
    const first = controller.syncGame(1, game);
    assert.equal(first.scheduledDelayMs, 20 * 60_000);

    timers.advanceBy(20 * 60_000);
    assert.equal(triggers.length, 0);
    assert.equal(controller.hasActiveTimer(1), true);

    timers.advanceBy(20 * 60_000);
    assert.equal(triggers.length, 0);
    assert.equal(controller.hasActiveTimer(1), true);

    timers.advanceBy(20 * 60_000);
    assert.equal(triggers.length, 1);
    assert.equal(controller.hasActiveTimer(1), false);

    controller.dispose();
});

test('controller enforces cancellation, stale-callback, syncGames cleanup, and disposal safety', () => {
    const timers = createFakeTimers('2026-10-12T11:00:00Z');
    const triggers = [];

    const controller = createTargetResinAlertController({
        now: timers.now,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        onTrigger: payload => triggers.push(payload),
    });

    const game1 = baseGame({ id: 1 });
    const game2 = baseGame({ id: 2, dateMaxStamina: new Date('2026-10-12T19:00:00Z') });

    controller.syncGames([game1, game2]);
    assert.equal(controller.getActiveTimerCount(), 2);

    // Grab an in-flight callback reference before cancelling to verify generation guard.
    const [staleCallback] = timers.getPendingCallbacks();
    assert.equal(controller.cancel(1), true);
    assert.equal(controller.cancel(1), false);
    assert.equal(controller.hasActiveTimer(1), false);

    // Even if a stale timer callback fires after cancel, it must be ignored.
    timers.setTime('2026-10-12T12:00:00Z');
    staleCallback();
    assert.equal(triggers.length, 0);

    // syncGames removes keys no longer present (e.g., hidden game or switched profile).
    controller.syncGames([{ key: 'profile:2', game: game2 }]);
    assert.equal(controller.getState(1), null);
    assert.equal(controller.getState(2), null);
    assert.equal(controller.getActiveTimerCount(), 1);

    // Dispose clears all timers and makes subsequent operations safe no-ops.
    const [beforeDisposeCallback] = timers.getPendingCallbacks();
    controller.dispose();
    controller.dispose();
    assert.equal(controller.isDisposed(), true);
    assert.equal(controller.getActiveTimerCount(), 0);
    assert.equal(timers.getActiveCount(), 0);

    timers.setTime('2026-10-12T15:00:00Z');
    beforeDisposeCallback();
    assert.equal(triggers.length, 0);

    const afterDispose = controller.syncGame('profile:2', game2);
    assert.equal(afterDispose.disposed, true);
    assert.equal(controller.syncGames([game1]).length, 0);

    assert.throws(() => controller.syncGame('', game1), TypeError);
    assert.throws(() => controller.syncGame(null, game1), TypeError);
});

test('controller handles re-entrant dispose inside onTrigger without rescheduling or throwing', () => {
    const timers = createFakeTimers('2026-10-12T12:00:00Z');
    let triggerCount = 0;

    const controller = createTargetResinAlertController({
        now: timers.now,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        onTrigger: () => {
            triggerCount += 1;
            controller.dispose();
        },
    });

    const result = controller.syncGame(1, baseGame());
    assert.equal(triggerCount, 1);
    assert.equal(result.shouldTrigger, true);
    assert.equal(controller.isDisposed(), true);
    assert.equal(timers.getActiveCount(), 0);
});
