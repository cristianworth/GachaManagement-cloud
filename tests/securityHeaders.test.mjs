import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');

test('production CSP restricts scripts, connections and other resources', () => {
    const policies = [...html.matchAll(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*>/gi)];
    assert.equal(policies.length, 1);
    const directives = Object.fromEntries(policies[0][1].split(';').map(part => {
        const [name, ...values] = part.trim().split(/\s+/);
        return [name, values];
    }));
    assert.deepEqual(directives['script-src'], ["'self'", 'https://cdn.jsdelivr.net']);
    assert.deepEqual(directives['connect-src'], ["'self'", 'https://zzcxhtblbmiakuvdakic.supabase.co']);
    assert.deepEqual(directives['img-src'], ["'self'", 'https:', 'data:']);
    assert.deepEqual(directives['style-src'], ["'self'", "'unsafe-inline'"]);
    for (const directive of ['object-src', 'base-uri', 'form-action']) {
        assert.deepEqual(directives[directive], [directive === 'object-src' ? "'none'" : "'self'"]);
    }
    assert.doesNotMatch(policies[0][1], /'unsafe-eval'/);
    for (const [, body] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
        assert.equal(body.trim(), '');
    }
});

test('external scripts use a pinned Supabase bundle with SRI and anonymous CORS', () => {
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="https:\/\/[^>]+><\/script>/gi)];
    assert.equal(scripts.length, 1);
    for (const [tag] of scripts) {
        assert.match(tag, /src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@\d+\.\d+\.\d+\/dist\/umd\/supabase\.js"/);
        assert.match(tag, /integrity="sha384-[A-Za-z0-9+/]{64}"/);
        assert.match(tag, /crossorigin="anonymous"/);
    }
});

test('new-window links protect the opener and referrer', () => {
    const links = [...html.matchAll(/<a\b[^>]*\btarget="_blank"[^>]*>/gi)];
    assert.ok(links.length > 0);
    for (const [tag] of links) {
        const rel = tag.match(/\brel="([^"]+)"/i)?.[1].split(/\s+/) ?? [];
        assert.ok(rel.includes('noopener') && rel.includes('noreferrer'));
    }
});
