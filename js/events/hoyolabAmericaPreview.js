import { discoverEventCandidates } from './eventCatalogue.js';
import { getEventGame } from './eventGames.js';
import { activityKey } from './starRailAssistant.js';

const UNKNOWN = 'unknown';
const HOYOLAB_GAME_KEYS = { 2: 'genshin', 6: 'hsr', 8: 'zzz' };
const GET_POST_FULL = 'https://bbs-api-os.hoyolab.com/community/post/wapi/getPostFull';
const ENDPOINTS = ['start', 'end'];
const DISCOVERY_OFFSET = '+08:00';
const AMERICA_OFFSET = '-05:00';

function structuredText(raw) {
    let delta = raw;
    if (typeof raw === 'string') {
        try {
            delta = JSON.parse(raw);
        } catch {
            return '';
        }
    }
    const ops = Array.isArray(delta) ? delta : delta?.ops;
    if (!Array.isArray(ops)) return '';
    return ops.map(op => {
        const { insert, attributes } = op ?? {};
        if (typeof insert !== 'string') return '\n';
        return attributes?.header && !insert.endsWith('\n') ? insert + '\n' : insert;
    }).join('');
}

function postText(post) {
    const content = typeof post.content === 'string' ? post.content.trim() : '';
    if (content && content.toLowerCase() !== String(post.lang ?? '').trim().toLowerCase()) {
        const text = content
            .replace(/<!--[\s\S]*?-->|<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
            .replace(/<\/?(?:br|p|div|h[1-6]|li|section|figure|tr)\b[^>]*>/gi, '\n')
            .replace(/<[^>]*>/g, '')
            .replace(/&nbsp;|&#160;/gi, ' ')
            .replace(/&ndash;|&mdash;|&#821[12];/gi, '–')
            .trim();
        if (text) return { text, field: 'content' };
    }
    const text = structuredText(post.structured_content).trim();
    return { text, field: text ? 'structured_content' : UNKNOWN };
}

const HEADING = /^(?:〓\s*|▌\s*)?Event (?:Duration|Period)(?:\s*〓)?\s*:?\s*/i;
const WALL_TIME = String.raw`\d{4}[/\-]\d{2}[/\-]\d{2}[ \t]+\d{2}:\d{2}(?::\d{2})?`;
const TZ = String.raw`Server\s+Time|(?:UTC|GMT)\s*[+−-]\s*\d{1,2}(?::?\d{2})?`;
const ENDPOINT = String.raw`(${WALL_TIME})(?:\s*(?:\(([^()]+)\)|(${TZ})))?`;
const RANGE = new RegExp(String.raw`^${ENDPOINT}\s*(?:[–—~～-]|to)\s*${ENDPOINT}$`, 'i');

function endpoint(raw, token) {
    const wallTime = raw.replaceAll('/', '-').replace(/[ \t]+/, 'T');
    const hasSeconds = wallTime.length === 19;
    const isoWall = hasSeconds ? wallTime : wallTime + ':00';
    const date = new Date(isoWall + 'Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== isoWall) return null;

    if (/^server\s+time$/i.test(token ?? '')) {
        return { raw, wallTime, hasSeconds, tz: 'Server Time', offset: AMERICA_OFFSET };
    }
    const match = token?.match(/^(?:UTC|GMT)\s*([+−-])\s*(\d{1,2})(?::?(\d{2}))?$/i);
    if (match) {
        const sign = match[1] === '−' ? '-' : match[1];
        const hours = Number(match[2]);
        const minutes = match[3] ?? '00';
        if (hours <= 14 && Number(minutes) < 60 && (hours < 14 || minutes === '00')) {
            const offset = `${sign}${String(hours).padStart(2, '0')}:${minutes}`;
            return { raw, wallTime, hasSeconds, tz: `UTC${sign}${hours}${minutes === '00' ? '' : ':' + minutes}`, offset };
        }
    }
    return { raw, wallTime, hasSeconds, tz: UNKNOWN, offset: null };
}

function extractMainWindow(text) {
    const lines = text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
    // Only the line under the main heading (or on that heading) can supply the window.
    const windows = lines.flatMap((line, index) => {
        const heading = line.match(HEADING);
        if (!heading) return [];
        const inline = line.slice(heading[0].length);
        const next = lines[index + 1] ?? '';
        // A heading can precede a date line that repeats the same label.
        return !inline && HEADING.test(next) ? [] : [inline || next];
    });
    if (windows.length !== 1) return {};
    const match = windows[0].match(RANGE);
    if (!match) return {};
    const [, start, startInParens, startTz, end, endInParens, endTz] = match;
    return { start: endpoint(start, startInParens ?? startTz), end: endpoint(end, endInParens ?? endTz) };
}

function straightQuotes(title) {
    return title.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

function pairingTitle(title) {
    // Single and double quotation marks can delimit the same title fragment.
    // Keep in-word apostrophes and all other punctuation significant.
    return activityKey(straightQuotes(title).replace(/(?<![\p{L}\p{N}])'|'(?![\p{L}\p{N}])/gu, '"'));
}

function eventTitle(subject) {
    const text = straightQuotes(subject);
    const title = text.match(/^(["'])(.+?)\1\s+Event(?: Details$|\s*:)/i)?.[2]
        ?? text.match(/^(.+?)\s+Event(?: Details$|\s*:)/i)?.[1]
        ?? text;
    return pairingTitle(title);
}

// Transport status and requested identity can survive a failed getPostFull response.
// A fixture can supply the extracted post as the payload, or pass the public JSON envelope.
function inspectPost({ postId, gameId, subject, httpStatus = null, payload }) {
    const outer = payload?.data?.post;
    const post = outer?.post ?? outer ?? payload;
    const failed = httpStatus !== null && httpStatus !== 200
        || (payload?.retcode != null && payload.retcode !== 0);
    const id = String(postId ?? post?.post_id ?? '');
    const game = HOYOLAB_GAME_KEYS[gameId ?? post?.game_id] ?? UNKNOWN;
    const title = subject ?? post?.subject ?? '';
    const valid = !failed && !!post?.post_id && String(post.post_id) === id
        && HOYOLAB_GAME_KEYS[post.game_id] === game && game !== UNKNOWN
        && typeof post.subject === 'string' && eventTitle(post.subject) === eventTitle(title);
    const { text, field } = valid ? postText(post) : { text: '', field: UNKNOWN };
    const maintenance = /\bUpdate Details\b/i.test(title) || /Update maintenance begins/i.test(text);
    const window = maintenance ? {} : extractMainWindow(text);
    const status = failed ? 'unavailable' : !valid ? 'incomplete-response' : maintenance ? 'maintenance'
        : window.start && window.end ? 'window-found' : 'incomplete-window';
    return {
        game, title, window, status,
        provenance: {
            source: 'getPostFull',
            post_id: id || UNKNOWN,
            url: id ? `${GET_POST_FULL}?post_id=${encodeURIComponent(id)}` : UNKNOWN,
            http_status: httpStatus,
            retcode: payload?.retcode ?? null,
            text_field: field,
        },
    };
}

function sourceWallTime(instant) {
    return instant ? new Date(Date.parse(instant) + 8 * 3600000).toISOString().slice(0, 19) : '';
}

function matchesEndpoint(postEnd, discoveryWall) {
    return postEnd && discoveryWall.startsWith(postEnd.wallTime);
}

function overlaps(window, discovery) {
    // Compare local calendar dates here, before applying either source's offsets. A
    // differing but overlapping period can explain a conflict, never confirm a pair.
    return window.start && window.end && discovery.start && discovery.end
        && window.start.wallTime.slice(0, 10) <= discovery.end.slice(0, 10)
        && discovery.start.slice(0, 10) <= window.end.wallTime.slice(0, 10);
}

function pair(candidate, game, posts) {
    const wall = { start: sourceWallTime(candidate.source_start_at), end: sourceWallTime(candidate.source_end_at) };
    const title = pairingTitle(candidate.name);
    const related = posts.filter(post => post.game === game && post.status !== 'maintenance'
        && eventTitle(post.title) === title);
    const exact = related.filter(({ window }) => wall.start && wall.start < wall.end
        && ENDPOINTS.every(key => matchesEndpoint(window[key], wall[key])));

    if (exact.length === 1) return { status: 'paired', evidence: exact, wall };
    if (exact.length > 1) return { status: 'ambiguous', evidence: exact };
    const conflicting = related.filter(post => overlaps(post.window, wall));
    if (conflicting.length) return { status: 'window-conflict', evidence: conflicting };
    const incomplete = related.filter(post => post.status !== 'window-found');
    if (incomplete.length) return { status: 'unverified-edition', evidence: incomplete };
    return { status: related.length ? 'different-edition' : 'no-post', evidence: related };
}

function publicWindow({ start, end }) {
    return {
        main_window: { start: start?.raw ?? UNKNOWN, end: end?.raw ?? UNKNOWN },
        start_tz: start?.tz ?? UNKNOWN,
        end_tz: end?.tz ?? UNKNOWN,
    };
}

function summarizePost({ game, title, window, status, provenance }) {
    return { game, title, status, ...publicWindow(window), provenance };
}

const COLLISION_STATUSES = new Set(['paired', 'ambiguous', 'window-conflict']);

function compareCandidates(candidates, game, posts) {
    const pairings = candidates.map(candidate => pair(candidate, game, posts));
    const candidateCountsByPost = new Map();
    for (const pairing of pairings) {
        if (!COLLISION_STATUSES.has(pairing.status)) continue;
        const postIds = new Set(pairing.evidence.map(post => post.provenance.post_id));
        for (const id of postIds) candidateCountsByPost.set(id, (candidateCountsByPost.get(id) ?? 0) + 1);
    }
    return candidates.map((candidate, index) => {
        const pairing = pairings[index];
        // Overlapping editions can yield both an exact pairing and a window conflict
        // against the same post; neither edition has evidence sufficient to win.
        const sharedPost = COLLISION_STATUSES.has(pairing.status)
            && pairing.evidence.some(post => (candidateCountsByPost.get(post.provenance.post_id) ?? 0) > 1);
        return compareCandidate(candidate, sharedPost ? { ...pairing, status: 'ambiguous' } : pairing);
    });
}

function compareCandidate(current, pairing) {
    const post = pairing.status === 'paired' ? pairing.evidence[0] : null;
    const window = post?.window ?? {};
    // When the post gives minute precision, retain seconds from the matching feed
    // endpoint. The source wall time never supplies a missing timezone.
    const instants = Object.fromEntries(ENDPOINTS.map(key => [key, window[key]?.offset
        ? new Date(pairing.wall[key] + window[key].offset).toISOString()
        : UNKNOWN]));
    const bothKnown = ENDPOINTS.every(key => instants[key] !== UNKNOWN);
    const inverted = bothKnown && instants.start >= instants.end;
    const proposed = {
        ...publicWindow(window),
        source: post ? 'getPostFull' : UNKNOWN,
        provenance: post?.provenance ?? null,
        status: inverted ? 'timezone-conflict' : post && !bothKnown ? 'missing-timezone' : pairing.status,
        actionable: bothKnown && !inverted,
    };
    const diff = {};
    for (const key of ENDPOINTS) {
        const before = current[`proposed_${key}_at`];
        const after = inverted ? UNKNOWN : instants[key];
        proposed[`${key}_at`] = after;
        proposed[`${key}_precision`] = after === UNKNOWN ? UNKNOWN
            : window[key].hasSeconds ? 'getPostFull-second' : 'getPostFull-minute+StarRailAssistant-second';
        diff[key] = {
            current: before,
            proposed: after,
            delta_ms: before && after !== UNKNOWN ? Date.parse(after) - Date.parse(before) : null,
        };
    }
    return { current, proposed, diff, evidence: pairing.evidence.map(summarizePost) };
}

/**
 * Each snapshot supplies { game, label, referenceTime, calendar }. Each post input
 * supplies { payload, postId?, gameId?, subject?, httpStatus? }. Fetching is external
 * to this contract. The current candidate, including its source and cover, is the
 * exact pure discovery output used by eventSync before database reconciliation.
 */
export function buildHoyolabAmericaPreview({ snapshots, postResults }) {
    const posts = postResults.map(inspectPost);
    return {
        snapshots: snapshots.map(({ game, label, referenceTime, calendar }) => {
            if (!Object.values(HOYOLAB_GAME_KEYS).includes(game)) throw new Error(`Unsupported HoYoLAB game: ${game}`);
            const config = getEventGame(game);
            const { candidates, skipped } = discoverEventCandidates(calendar, config, Date.parse(referenceTime));
            return {
                game, label, referenceTime, discovery_url: config.url, skipped,
                current_source_offset: DISCOVERY_OFFSET,
                rows: compareCandidates(candidates, game, posts),
            };
        }),
        posts: posts.map(summarizePost),
    };
}
