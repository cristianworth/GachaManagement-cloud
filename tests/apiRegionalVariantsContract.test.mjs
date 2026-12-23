import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
    EVENT_GAME_CATALOG,
    EVENT_GAMES,
    getCatalogGame,
    getEventGame,
} from '../js/events/eventGames.js';
import { allGames } from '../js/data/Game.js';
import {
    BANNER_GAMES,
    validateBannerCatalogue,
    bannerPhasesFromData,
} from '../js/utils/bannerCatalogue.js';
import { getGameDailyCycleStart } from '../js/utils/gameDailyState.js';
import { normalizeStarRailAssistantActivities } from '../js/events/starRailAssistant.js';
import { resolveWuwaTimes } from '../js/events/wuwa.js';
import { resolveNteTimes } from '../js/events/nte.js';
import {
    isStrictHttpsUrl,
    normalizeLocale,
    buildActivityUrl,
    minutesPerUnitToStaminaPerMinute,
    staminaPerMinuteToMinutesPerUnit,
    normalizeStaminaCapability,
    normalizeCatalogVariant,
    isActiveCatalogVariant,
} from '../js/utils/regionalVariants.js';

const execFileAsync = promisify(execFile);

test('API catalog entries preserve unique identifiers, HTTPS endpoints and edition identity', () => {
    assert.ok(EVENT_GAME_CATALOG.length >= 5);
    assert.deepEqual(
        EVENT_GAMES,
        EVENT_GAME_CATALOG.filter(game => game.status === 'active'),
    );

    const keys = new Set();
    const abbreviations = new Set();
    const sources = new Set();
    const apiKeys = new Set();
    const urls = new Set();

    for (const game of EVENT_GAME_CATALOG) {
        assert.ok(game.key && typeof game.key === 'string');
        assert.ok(game.name && typeof game.name === 'string');
        assert.ok(game.abbreviation && typeof game.abbreviation === 'string');
        assert.ok(game.source && typeof game.source === 'string');
        assert.equal(game.identity, 'edition');
        assert.equal(game.cleanupExpired, true);

        const locale = normalizeLocale(game.locale);
        if (game.status === 'active') {
            assert.ok(game.apiKey && typeof game.apiKey === 'string');
            assert.ok(isStrictHttpsUrl(game.url), `${game.key}: url must be strict HTTPS`);
            assert.equal(game.url, buildActivityUrl(game.apiKey, locale));
            assert.equal(apiKeys.has(game.apiKey), false, `Duplicate apiKey: ${game.apiKey}`);
            assert.equal(urls.has(game.url), false, `Duplicate url: ${game.url}`);
            apiKeys.add(game.apiKey);
            urls.add(game.url);
        } else if (game.apiKey) {
            assert.equal(apiKeys.has(game.apiKey), false, `Duplicate apiKey: ${game.apiKey}`);
            apiKeys.add(game.apiKey);
        }

        assert.equal(keys.has(game.key), false, `Duplicate catalog key: ${game.key}`);
        assert.equal(abbreviations.has(game.abbreviation), false, `Duplicate abbreviation: ${game.abbreviation}`);
        assert.equal(sources.has(game.source), false, `Duplicate source: ${game.source}`);

        keys.add(game.key);
        abbreviations.add(game.abbreviation);
        sources.add(game.source);

        if (game.timePolicy) {
            assert.ok(isStrictHttpsUrl(game.referenceUrl), `${game.key}: timePolicy entries require a valid HTTPS referenceUrl`);
        }

        assert.equal(getCatalogGame(game.key), game);
        if (game.status === 'active') {
            assert.equal(getEventGame(game.key), game);
        } else {
            assert.throws(() => getEventGame(game.key), /Unsupported event game/);
        }
    }

    assert.throws(() => getCatalogGame('unknown-game'), /Unsupported catalog game/);
    assert.throws(() => getEventGame('unknown-game'), /Unsupported event game/);
});

test('active API games stay aligned with BANNER_GAMES and Game presets with valid stamina parameters', () => {
    const presetAbbreviations = new Set();
    for (const preset of allGames) {
        assert.ok(preset.abbreviation, 'Every preset game needs an abbreviation');
        assert.equal(presetAbbreviations.has(preset.abbreviation), false, `Duplicate preset abbreviation: ${preset.abbreviation}`);
        presetAbbreviations.add(preset.abbreviation);
        if (preset.capabilities?.stamina?.enabled === false) {
            assert.equal(preset.capStamina ?? null, null);
            assert.equal(preset.staminaPerMinute ?? null, null);
        } else {
            assert.ok(Number.isFinite(preset.capStamina) && preset.capStamina > 0, `${preset.abbreviation}: capStamina must be positive`);
            assert.ok(Number.isFinite(preset.staminaPerMinute) && preset.staminaPerMinute > 0, `${preset.abbreviation}: staminaPerMinute must be positive`);
        }
    }

    for (const apiGame of EVENT_GAMES) {
        const bannerGame = BANNER_GAMES.find(entry => entry.abbreviation === apiGame.abbreviation);
        assert.ok(bannerGame, `${apiGame.abbreviation} must be registered in BANNER_GAMES`);
        assert.equal(bannerGame.name, apiGame.name);

        const preset = allGames.find(entry => entry.abbreviation === apiGame.abbreviation);
        assert.ok(preset, `${apiGame.abbreviation} must have a preset in allGames`);
        assert.equal(preset.description, apiGame.name);
    }
});

test('daily reset cycles use fixed UTC server offsets and personal fallback without DST drift', () => {
    // Fixed UTC instants during Northern Hemisphere DST (2026-07-15) and standard time (2026-12-15).
    for (const datePrefix of ['2026-07-15', '2026-12-15']) {
        for (const abbreviation of ['GI', 'HSR', 'ZZZ', 'WuWa', 'AE', 'CUSTOM']) {
            assert.equal(
                getGameDailyCycleStart(abbreviation, `${datePrefix}T08:59:59Z`),
                getGameDailyCycleStart(abbreviation, `${datePrefix}T09:00:00Z`) === `${datePrefix}T09:00:00.000Z`
                    ? new Date(Date.parse(`${datePrefix}T09:00:00Z`) - 86_400_000).toISOString()
                    : null,
            );
            assert.equal(getGameDailyCycleStart(abbreviation, `${datePrefix}T09:00:00Z`), `${datePrefix}T09:00:00.000Z`);
        }
        assert.equal(getGameDailyCycleStart('NTE', `${datePrefix}T10:00:00Z`), `${datePrefix}T10:00:00.000Z`);
    }
});

test('regional time policies keep unconfirmed editions in review while legacy feeds preserve fallback heuristics', () => {
    const unknownCalendar = {
        activities: [
            {
                name: 'Unverified Regional Event',
                startTime: '2026-11-01T04:00:00',
                endTime: '2026-11-15T03:59:59',
                cover: 'https://example.org/cover.png',
            },
            {
                name: 'Midday Asia Event',
                startTime: '2026-11-01T12:00:00',
                endTime: '2026-11-15T15:59:59',
                cover: 'https://example.org/cover2.png',
            },
        ],
    };
    const now = Date.parse('2026-11-02T00:00:00Z');

    for (const resolver of [resolveWuwaTimes, resolveNteTimes]) {
        const { events } = normalizeStarRailAssistantActivities(unknownCalendar, now, { resolveTimes: resolver });
        assert.equal(events.length, 2);
        for (const event of events) {
            assert.equal(event.proposedStartAt, null);
            assert.equal(event.proposedEndAt, null);
            assert.ok(event.reviewReason && event.reviewReason.length > 0);
        }
    }

    const legacy = normalizeStarRailAssistantActivities(unknownCalendar, now);
    assert.equal(legacy.events[0].proposedStartAt, '2026-11-01T09:00:00.000Z');
    assert.equal(legacy.events[0].proposedEndAt, '2026-11-15T08:59:59.000Z');
    assert.equal(legacy.events[0].reviewReason, null);
    assert.equal(legacy.events[1].proposedEndAt, '2026-11-15T07:59:59.000Z');
    assert.match(legacy.events[1].reviewReason, /Ásia/);
});

test('banner catalogue validation and validateBanners script enforce explicit offsets, HTTPS sources and non-overlapping phases', async () => {
    for (const game of BANNER_GAMES) {
        const raw = JSON.parse(await readFile(new URL(`../js/data/banners/${game.file}`, import.meta.url), 'utf8'));
        const phases = bannerPhasesFromData(raw, game);
        assert.ok(phases.length > 0, `${game.abbreviation}: banner catalogue must not be empty`);
        for (const phase of phases) {
            assert.match(phase.starts_at, /(?:Z|[+-]\d\d:\d\d)$/);
            assert.match(phase.ends_at, /(?:Z|[+-]\d\d:\d\d)$/);
            assert.ok(phase.sources.every(isStrictHttpsUrl));
        }
    }

    const basePhase = {
        id: 'gi-9.9-phase-1',
        version: '9.9',
        phase: 1,
        starts_at: '2026-11-01T09:00:00Z',
        ends_at: '2026-11-21T08:59:59Z',
        sources: ['https://example.org/banner'],
        characters: [{ name: 'Test Character' }],
    };

    assert.throws(() => validateBannerCatalogue([{ ...basePhase, starts_at: '2026-11-01T09:00:00' }], 'GI'));
    assert.throws(() => validateBannerCatalogue([{ ...basePhase, starts_at: '2026-02-30T09:00:00Z' }], 'GI'));
    assert.throws(() => validateBannerCatalogue([{ ...basePhase, sources: ['https://user:pass@example.org/banner'] }], 'GI'));
    assert.throws(() => validateBannerCatalogue([basePhase, structuredClone(basePhase)], 'GI'));
    assert.throws(
        () => validateBannerCatalogue([
            basePhase,
            { ...basePhase, id: 'gi-9.9-phase-2', phase: 2, starts_at: '2026-11-20T09:00:00Z', ends_at: '2026-12-10T08:59:59Z' },
        ], 'GI'),
        /sobrepõe/,
    );

    const { stdout } = await execFileAsync(process.execPath, ['scripts/validateBanners.js']);
    assert.match(stdout, /5 jogos e \d+ fases válidas\./);
    await assert.rejects(execFileAsync(process.execPath, ['scripts/validateBanners.js', 'UNKNOWN']));
});

test('regionalVariants helper normalizes locales, variants and stamina capability conversions', () => {
    assert.equal(isStrictHttpsUrl('https://starrailassistant.top/api/v1/activity/ys-en-US.json'), true);
    assert.equal(isStrictHttpsUrl('http://starrailassistant.top/api/v1/activity/ys-en-US.json'), false);
    assert.equal(isStrictHttpsUrl('https://starrailassistant.top/api/v1/activity/ys en-US.json'), false);
    assert.equal(isStrictHttpsUrl(' https://starrailassistant.top/api/v1/activity/ys-en-US.json'), false);
    assert.equal(isStrictHttpsUrl('https://user:pass@starrailassistant.top/api/v1/activity/ys-en-US.json'), false);
    assert.equal(isStrictHttpsUrl(''), false);
    assert.equal(isStrictHttpsUrl(null), false);
    assert.equal(isStrictHttpsUrl(undefined), false);
    assert.equal(isStrictHttpsUrl(123), false);

    assert.equal(normalizeLocale(undefined), 'en-US');
    assert.equal(normalizeLocale('  '), 'en-US');
    assert.equal(normalizeLocale(' zh-CN '), 'zh-CN');
    assert.equal(buildActivityUrl('ys'), 'https://starrailassistant.top/api/v1/activity/ys-en-US.json');
    assert.equal(buildActivityUrl('ys', 'zh-CN'), 'https://starrailassistant.top/api/v1/activity/ys-zh-CN.json');
    assert.equal(buildActivityUrl(null), null);
    assert.equal(buildActivityUrl(''), null);
    assert.equal(buildActivityUrl('ys/bad'), null);
    assert.equal(buildActivityUrl('ys bad'), null);
    assert.equal(buildActivityUrl('ys', 'en US'), null);
    assert.equal(buildActivityUrl('ys', 'en/US'), null);

    assert.equal(minutesPerUnitToStaminaPerMinute(6), 1 / 6);
    assert.equal(staminaPerMinuteToMinutesPerUnit(1 / 6), 6);
    assert.equal(minutesPerUnitToStaminaPerMinute(null), null);
    assert.equal(staminaPerMinuteToMinutesPerUnit(undefined), null);
    assert.throws(() => minutesPerUnitToStaminaPerMinute(0), RangeError);
    assert.throws(() => staminaPerMinuteToMinutesPerUnit(-1), RangeError);

    const legacyStamina = normalizeStaminaCapability(undefined, { capStamina: 240, staminaPerMinute: 1 / 6 });
    assert.deepEqual(legacyStamina, {
        enabled: true,
        cap: 240,
        minutesPerUnit: 6,
        staminaPerMinute: 1 / 6,
        label: 'Resina',
    });

    const explicitStamina = normalizeStaminaCapability({
        stamina: { enabled: true, cap: 240, minutesPerUnit: 6, label: 'Waveplates' },
    });
    assert.deepEqual(explicitStamina, {
        enabled: true,
        cap: 240,
        minutesPerUnit: 6,
        staminaPerMinute: 1 / 6,
        label: 'Waveplates',
    });

    const consistentRates = normalizeStaminaCapability({
        stamina: { enabled: true, cap: 240, minutesPerUnit: 6, staminaPerMinute: 1 / 6 },
    });
    assert.equal(consistentRates.minutesPerUnit, 6);
    assert.equal(consistentRates.staminaPerMinute, 1 / 6);

    const minutesPerUnitPrecedence = normalizeStaminaCapability(
        { stamina: { enabled: true, cap: 240, minutesPerUnit: 6 } },
        { capStamina: 160, staminaPerMinute: 1 / 8 },
    );
    assert.equal(minutesPerUnitPrecedence.cap, 240);
    assert.equal(minutesPerUnitPrecedence.minutesPerUnit, 6);
    assert.equal(minutesPerUnitPrecedence.staminaPerMinute, 1 / 6);

    assert.throws(
        () => normalizeStaminaCapability({ stamina: { enabled: true, cap: 240, minutesPerUnit: 6, staminaPerMinute: 1 / 8 } }),
        RangeError,
    );
    assert.throws(() => normalizeStaminaCapability({ stamina: { enabled: true } }), RangeError);
    assert.throws(() => normalizeStaminaCapability({ stamina: { enabled: true, cap: 240 } }), RangeError);
    assert.throws(() => normalizeStaminaCapability({ stamina: { enabled: true, minutesPerUnit: 6 } }), RangeError);
    assert.throws(() => normalizeStaminaCapability({ stamina: { cap: 240 } }), RangeError);
    assert.throws(() => normalizeStaminaCapability({ stamina: { minutesPerUnit: 6 } }), RangeError);
    assert.equal(normalizeStaminaCapability({ stamina: { cap: 240, minutesPerUnit: 6 } }).enabled, true);
    assert.equal(normalizeStaminaCapability(undefined).minutesPerUnit, null);
    assert.throws(() => normalizeStaminaCapability(undefined, {}, { requireComplete: true }), RangeError);

    for (const invalidNumber of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        assert.throws(() => normalizeStaminaCapability({ stamina: { enabled: true, cap: invalidNumber, minutesPerUnit: 6 } }), RangeError);
        assert.throws(() => normalizeStaminaCapability({ stamina: { enabled: true, cap: 240, minutesPerUnit: invalidNumber } }), RangeError);
        assert.throws(() => normalizeStaminaCapability({ stamina: { enabled: true, cap: 240, staminaPerMinute: invalidNumber } }), RangeError);
    }

    const disabledStamina = normalizeStaminaCapability(
        { stamina: { enabled: false, cap: 240, minutesPerUnit: 6 } },
        { capStamina: 240, staminaPerMinute: 1 / 6 },
    );
    assert.deepEqual(disabledStamina, {
        enabled: false,
        cap: null,
        minutesPerUnit: null,
        staminaPerMinute: null,
        label: 'Resina',
    });

    const plannedInput = {
        key: 'example',
        name: 'Example',
        abbreviation: 'EX',
        source: 'starrailassistant-example',
        apiKey: 'ex',
        locale: 'ja-JP',
        status: 'planned',
        capabilities: { stamina: { enabled: false } },
    };
    const plannedSnapshot = structuredClone(plannedInput);
    const planned = normalizeCatalogVariant(plannedInput);
    assert.deepEqual(plannedInput, plannedSnapshot);
    assert.notEqual(planned.capabilities, plannedInput.capabilities);
    assert.equal(planned.status, 'planned');
    assert.equal(planned.locale, 'ja-JP');
    assert.equal(planned.url, 'https://starrailassistant.top/api/v1/activity/ex-ja-JP.json');
    assert.equal(planned.cleanupExpired, true);
    assert.equal(planned.capabilities.stamina.enabled, false);
    assert.equal(isActiveCatalogVariant(planned), false);
    assert.equal(isActiveCatalogVariant({ key: 'disabled-game', status: 'disabled' }), false);
    assert.equal(isActiveCatalogVariant({ key: 'active-game', apiKey: 'ag' }), true);

    assert.equal(normalizeCatalogVariant({ key: 'planned-no-url', status: 'planned' }).url, null);
    for (const apiKey of ['bad/key', 'bad key', '']) {
        assert.throws(() => normalizeCatalogVariant({ status: 'planned', apiKey }), RangeError);
    }
    assert.throws(() => normalizeCatalogVariant(null), TypeError);
    assert.throws(() => normalizeCatalogVariant(undefined), TypeError);
    assert.throws(() => normalizeCatalogVariant('invalid'), TypeError);
    assert.throws(() => normalizeCatalogVariant([]), TypeError);
    assert.throws(() => normalizeCatalogVariant({ key: 'bad', status: 'archived' }), RangeError);
    assert.throws(() => normalizeCatalogVariant({ key: 'bad-url', apiKey: 'ag', url: '' }), RangeError);
    assert.throws(() => normalizeCatalogVariant({ key: 'bad-url', apiKey: 'ag', url: 'http://example.com/feed.json' }), RangeError);
    assert.throws(() => normalizeCatalogVariant({ key: 'active-no-url', status: 'active' }), RangeError);
    assert.throws(() => normalizeCatalogVariant({ key: 'bad-ref', apiKey: 'ag', referenceUrl: '' }), RangeError);
});
