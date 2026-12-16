import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGES_ROUTES, verifyPagesLive } from '../scripts/verifyPagesLive.mjs';

const html = {
    '/GachaManagement-cloud/': '<link rel="stylesheet" href="css/styles.css"><script type="module" src="js/index.js"></script>',
    '/GachaManagement-cloud/demo/': '<link rel="stylesheet" href="demo/demo.css"><script type="module" src="demo/bootstrap.js"></script>'
};
const urlPath = url => new URL(url).pathname;
const response = (body, init = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

test('verifies the public application and demo HTML routes with deterministic mocked fetches', async () => {
    const calls = [];
    const checks = await verifyPagesLive({ origin: 'https://pages.example.test', fetcher: async url => {
        calls.push(url);
        return response(html[urlPath(url)]);
    }});
    assert.deepEqual(calls, ['https://pages.example.test/GachaManagement-cloud/', 'https://pages.example.test/GachaManagement-cloud/demo/']);
    assert.deepEqual(checks.map(check => [check.status, check.errors]), [[200, []], [200, []]]);
});

test('reports the URL, HTTP status and expected HTML content type for an unavailable route', async () => {
    await assert.rejects(verifyPagesLive({ origin: 'https://pages.example.test', fetcher: async url => {
        if (urlPath(url).endsWith('/demo/')) return response('', { status: 404, headers: { 'content-type': 'text/plain' } });
        return response(html[urlPath(url)]);
    }}), error => {
        assert.match(error.message, /https:\/\/pages\.example\.test\/GachaManagement-cloud\/demo\//);
        assert.match(error.message, /HTTP 404/);
        assert.match(error.message, /Content-Type text\/plain/);
        return true;
    });
});

test('reports missing critical asset references as deploy triage evidence', async () => {
    await assert.rejects(verifyPagesLive({ origin: 'https://pages.example.test', fetcher: async url => {
        const path = urlPath(url);
        return response(path.endsWith('/demo/') ? '<script src="demo/bootstrap.js"></script>' : html[path]);
    }}), /missing critical asset reference href="demo\/demo\.css"/);
});

test('reports fetch failures without contacting a published Pages site', async () => {
    await assert.rejects(verifyPagesLive({ fetcher: async () => { throw new Error('offline test transport'); } }), error => {
        for (const route of PAGES_ROUTES) assert.match(error.message, new RegExp(route.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.match(error.message, /HTTP no response/);
        assert.match(error.message, /request failed: offline test transport/);
        return true;
    });
});
