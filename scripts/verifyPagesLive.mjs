import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const PAGES_ORIGIN = 'https://cristianworth.github.io';
export const PAGES_ROUTES = [
    { path: '/GachaManagement-cloud/', markers: ['<title>Gacha Management</title>'] },
    { path: '/GachaManagement-cloud/demo/', markers: ['src="demo/bootstrap.js"', 'name="robots" content="noindex"'] }
];

// This deliberately verifies only the HTTP/static-HTML layer. Browser console/page errors and
// rendered isolation remain a Chromium follow-up after PR #17 supplies its browser coverage.
export const SCOPE_LIMITATIONS = [
    'Console errors, page errors and rendered layout require a Chromium check.',
    'Demo runtime isolation requires the browser-stage check after PR #17.'
];

class PagesVerificationError extends Error {
    constructor(report) {
        const failed = report.failedRequests.map(request => `${request.url} (${request.status === null ? request.error : `HTTP ${request.status}`})`).join('; ');
        super(`GitHub Pages verification failed: ${failed || 'HTML contract failure'}`);
        this.report = report;
    }
}

const contentType = response => response.headers?.get('content-type') ?? '';
const timestamp = now => new Date(now()).toISOString();
const expectedAssetMime = url => {
    const extension = new URL(url).pathname.match(/(\.[a-z0-9]+)$/i)?.[1]?.toLowerCase();
    if (['.js', '.mjs'].includes(extension)) return { label: 'JavaScript', pattern: /^(?:text|application)\/(?:javascript|ecmascript)(?:;|$)/i };
    if (extension === '.css') return { label: 'text/css', pattern: /^text\/css(?:;|$)/i };
    if (extension === '.json') return { label: 'application/json', pattern: /^application\/json(?:;|$)/i };
    if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico'].includes(extension)) return { label: 'image/*', pattern: /^image\//i };
    return null;
};
const invalidAssetMime = asset => {
    const expected = expectedAssetMime(asset.url);
    if (!expected || expected.pattern.test(asset.contentType)) return null;
    return `asset Content-Type ${asset.contentType || '(missing)'} is incompatible with ${expected.label}`;
};
const localAssetUrls = (html, pageUrl) => {
    const declaredBase = /<base\s[^>]*\bhref\s*=\s*(["'])(.*?)\1/i.exec(html)?.[2];
    // The normal app writes its Pages base dynamically as /${repo}/; use its checked URL instead.
    const base = declaredBase?.includes('${') ? null : declaredBase;
    const documentBase = new URL(base ?? pageUrl, pageUrl);
    const tags = html.match(/<(?:script|link|img|source)\b[^>]*>/gi) ?? [];
    const urls = tags.flatMap(tag => [...tag.matchAll(/\b(?:src|href)\s*=\s*(["'])(.*?)\1/gi)].map(match => match[2]));
    return [...new Set(urls.map(value => {
        try {
            const url = new URL(value, documentBase);
            return url.origin === pageUrl.origin ? url.href : null;
        } catch { return null; }
    }).filter(Boolean))];
};

async function request(fetcher, url, kind) {
    try {
        const response = await fetcher(url);
        return { kind, url, status: response.status, contentType: contentType(response), response };
    } catch (error) {
        return { kind, url, status: null, contentType: null, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function verifyPagesLive({
    fetcher = globalThis.fetch, origin = PAGES_ORIGIN, routes = PAGES_ROUTES,
    now = () => Date.now(), runId = process.env.GITHUB_RUN_ID ?? null, sha = process.env.GITHUB_SHA ?? null
} = {}) {
    if (typeof fetcher !== 'function') throw new TypeError('A fetch function is required.');
    const report = {
        verifiedAt: timestamp(now), deployment: { runId, sha },
        scope: { layer: 'HTTP, local assets and static HTML markers', limitations: SCOPE_LIMITATIONS },
        routes: [], failedRequests: []
    };
    for (const route of routes) {
        const url = new URL(route.path, origin).href;
        const page = await request(fetcher, url, 'page');
        const check = { url, status: page.status, contentType: page.response ? contentType(page.response) : null, assets: [], errors: [] };
        if (page.error) check.errors.push(`request failed: ${page.error}`);
        else {
            if (page.status !== 200) check.errors.push(`HTTP ${page.status}`);
            if (!/^text\/html(?:;|$)/i.test(check.contentType)) check.errors.push(`Content-Type ${check.contentType || '(missing)'}`);
            if (!check.errors.length) {
                const html = await page.response.text();
                for (const marker of route.markers ?? []) if (!html.includes(marker)) check.errors.push(`missing static marker ${marker}`);
                const assets = await Promise.all(localAssetUrls(html, new URL(url)).map(assetUrl => request(fetcher, assetUrl, 'asset')));
                check.assets = assets.map(({ response, ...asset }) => ({ ...asset, mimeError: asset.status === 200 ? invalidAssetMime(asset) : null }));
                for (const asset of check.assets) {
                    if (asset.error) check.errors.push(`asset request failed: ${asset.url}: ${asset.error}`);
                    else if (asset.status !== 200) check.errors.push(`asset HTTP ${asset.status}: ${asset.url}`);
                    else if (asset.mimeError) check.errors.push(`${asset.mimeError}: ${asset.url}`);
                }
            }
        }
        report.routes.push(check);
        for (const entry of [page, ...check.assets]) {
            if (entry.error || (entry.status ?? 0) >= 400 || entry.mimeError) {
                report.failedRequests.push({ kind: entry.kind, url: entry.url, status: entry.status, error: entry.error ?? entry.mimeError ?? null });
            }
        }
    }
    if (report.routes.some(route => route.errors.length)) throw new PagesVerificationError(report);
    return report;
}

export function parseCliOptions(args) {
    const options = {};
    for (let index = 0; index < args.length; index += 1) {
        const flag = args[index];
        if (!['--run-id', '--sha'].includes(flag) || !args[index + 1]) throw new Error(`Unsupported or incomplete option: ${flag}`);
        options[flag === '--run-id' ? 'runId' : 'sha'] = args[index + 1];
        index += 1;
    }
    return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        console.log(JSON.stringify(await verifyPagesLive(parseCliOptions(process.argv.slice(2))), null, 2));
    } catch (error) {
        if (error.report) console.error(JSON.stringify(error.report, null, 2));
        console.error(error.message);
        process.exitCode = 1;
    }
}
