import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCliOptions, verifyPagesLive } from '../scripts/verifyPagesLive.mjs';

const rootHtml = '<title>Gacha Management</title><script>const template = "<base href=\"/${repo}/\">";</script><link rel="stylesheet" href="css/styles.css"><script type="module" src="js/index.js"></script><img src="img/brand-lotus.svg">';
const demoHtml = '<base href="/GachaManagement-cloud/demo/"><meta name="robots" content="noindex"><link rel="stylesheet" href="demo/demo.css"><script type="module" src="demo/bootstrap.js"></script><img src="img/demo-events/cover.png">';
const pages = new Map([
    ['/GachaManagement-cloud/', rootHtml],
    ['/GachaManagement-cloud/demo/', demoHtml]
]);
const assets = new Set([
    '/GachaManagement-cloud/css/styles.css', '/GachaManagement-cloud/js/index.js', '/GachaManagement-cloud/img/brand-lotus.svg',
    '/GachaManagement-cloud/demo/demo/demo.css', '/GachaManagement-cloud/demo/demo/bootstrap.js', '/GachaManagement-cloud/demo/img/demo-events/cover.png'
]);
const path = url => new URL(url).pathname;
const response = (body = '', init = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
const assetMime = pathname => {
    if (pathname.endsWith('.css')) return 'text/css';
    if (pathname.endsWith('.js') || pathname.endsWith('.mjs')) return 'text/javascript';
    if (pathname.endsWith('.json')) return 'application/json';
    return 'image/svg+xml';
};
const fetcher = (overrides = {}) => async url => {
    const pathname = path(url);
    if (overrides[pathname] instanceof Error) throw overrides[pathname];
    if (overrides[pathname]) return overrides[pathname];
    if (pages.has(pathname)) return response(pages.get(pathname));
    if (assets.has(pathname)) return response('', { headers: { 'content-type': assetMime(pathname) } });
    throw new Error(`Unexpected request: ${pathname}`);
};

test('fetches local assets referenced by both public routes and records deploy triage metadata', async () => {
    const calls = [];
    const report = await verifyPagesLive({ origin: 'https://pages.example.test', runId: '12345', sha: 'abc123', now: () => '2026-12-16T01:15:00.000Z', fetcher: async url => {
        calls.push(String(url)); return fetcher()(url);
    }});
    assert.equal(report.verifiedAt, '2026-12-16T01:15:00.000Z');
    assert.deepEqual(report.deployment, { runId: '12345', sha: 'abc123' });
    assert.equal(report.routes.length, 2);
    assert.deepEqual(report.routes.map(route => route.status), [200, 200]);
    assert.deepEqual(report.routes.map(route => route.assets.length), [3, 3]);
    assert.ok(calls.includes('https://pages.example.test/GachaManagement-cloud/css/styles.css'));
    assert.ok(calls.includes('https://pages.example.test/GachaManagement-cloud/demo/demo/bootstrap.js'));
    assert.deepEqual(report.failedRequests, []);
});

test('reports a 404 asset with URL, HTTP status and structured triage evidence', async () => {
    const missing = '/GachaManagement-cloud/demo/demo/demo.css';
    await assert.rejects(verifyPagesLive({ origin: 'https://pages.example.test', runId: 'run-9', sha: 'deadbeef', now: () => '2026-12-16T01:16:00.000Z', fetcher: fetcher({
        [missing]: response('', { status: 404, headers: { 'content-type': 'text/plain' } })
    }) }), error => {
        assert.equal(error.report.verifiedAt, '2026-12-16T01:16:00.000Z');
        assert.deepEqual(error.report.deployment, { runId: 'run-9', sha: 'deadbeef' });
        assert.deepEqual(error.report.failedRequests, [{ kind: 'asset', url: `https://pages.example.test${missing}`, status: 404, error: null }]);
        assert.match(error.message, /HTTP 404/);
        return true;
    });
});

test('reports an invalid asset MIME type as structured triage evidence', async () => {
    const script = '/GachaManagement-cloud/js/index.js';
    await assert.rejects(verifyPagesLive({ origin: 'https://pages.example.test', fetcher: fetcher({
        [script]: response('<html>unexpected</html>', { headers: { 'content-type': 'text/html' } })
    }) }), error => {
        assert.deepEqual(error.report.failedRequests, [{
            kind: 'asset', url: `https://pages.example.test${script}`, status: 200,
            error: 'asset Content-Type text/html is incompatible with JavaScript'
        }]);
        const asset = error.report.routes[0].assets.find(entry => entry.url.endsWith('/js/index.js'));
        assert.equal(asset.contentType, 'text/html');
        assert.match(asset.mimeError, /JavaScript/);
        return true;
    });
});

test('reports page network failures and keeps browser-only checks explicitly outside this layer', async () => {
    await assert.rejects(verifyPagesLive({ fetcher: async () => { throw new Error('offline test transport'); } }), error => {
        assert.equal(error.report.failedRequests.length, 2);
        assert.ok(error.report.failedRequests.every(request => request.error === 'offline test transport'));
        assert.match(error.report.scope.limitations.join(' '), /Chromium/);
        return true;
    });
});

test('parses optional deploy metadata flags for CI or manual execution', () => {
    assert.deepEqual(parseCliOptions(['--run-id', '17', '--sha', 'abc']), { runId: '17', sha: 'abc' });
    assert.throws(() => parseCliOptions(['--run-id']), /incomplete/);
});
