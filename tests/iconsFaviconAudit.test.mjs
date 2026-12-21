import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { getAppBasePath } from '../js/utils/appPaths.js';
import {
    ACTION_ICONS,
    ACTION_ICON_ALIASES,
    getActionIconSvg,
    hasActionIcon,
    resolveActionIconKey
} from '../js/utils/actionIconsMap.js';
import { DEMO_BASE_PATH } from '../scripts/buildDemo.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const readProjectFile = path => readFile(resolve(root, path), 'utf8');

async function renderAppShellDocument() {
    const html = await readProjectFile('index.html');
    const dom = new JSDOM(html, { url: 'http://localhost/' });
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const previousMutationObserver = globalThis.MutationObserver;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.MutationObserver = dom.window.MutationObserver;
    try {
        const { initializeAppShell } = await import('../js/ui/appShell.js');
        initializeAppShell();
        return dom.window.document;
    } finally {
        globalThis.window = previousWindow;
        globalThis.document = previousDocument;
        globalThis.MutationObserver = previousMutationObserver;
    }
}

test('index.html uses relative favicon and local asset paths compatible with GitHub Pages base href', async () => {
    const html = await readProjectFile('index.html');
    const doc = new JSDOM(html).window.document;

    const iconLinks = [...doc.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')];
    assert.ok(iconLinks.length >= 1, 'index.html must declare at least one favicon link');

    const primaryIcon = doc.querySelector('link[rel="icon"]');
    assert.equal(primaryIcon?.getAttribute('type'), 'image/svg+xml');
    assert.equal(primaryIcon?.getAttribute('href'), 'img/brand-lotus.svg');

    const localRefs = [
        ...iconLinks.map(el => el.getAttribute('href')),
        ...[...doc.querySelectorAll('link[rel="stylesheet"]')].map(el => el.getAttribute('href')),
        ...[...doc.querySelectorAll('script[src]')].map(el => el.getAttribute('src')),
    ].filter(ref => ref && !/^https?:\/\//i.test(ref));

    assert.ok(localRefs.length > 0);
    for (const ref of localRefs) {
        assert.ok(!ref.startsWith('/'), `Local asset reference "${ref}" must be relative for GitHub Pages`);
        await access(resolve(root, ref));
    }

    assert.match(html, /window\.location\.hostname\.includes\('github\.io'\)/);
    assert.match(html, /<base href="\/\$\{repo\}\/" \/>/);
});

test('brand-lotus.svg is an accessible SVG asset referenced consistently in index.html and appShell', async () => {
    const svg = await readProjectFile('img/brand-lotus.svg');
    assert.match(svg, /^<svg\b[^>]*viewBox="0 0 64 64"/);
    assert.match(svg, /aria-label="[^"]+"/);

    const doc = await renderAppShellDocument();
    const brandLink = doc.querySelector('.app-brand');
    assert.ok(brandLink?.getAttribute('aria-label')?.trim());

    const brandMark = doc.querySelector('.app-brand-mark');
    assert.equal(brandMark?.getAttribute('src'), '/img/brand-lotus.svg');
    assert.equal(brandMark?.getAttribute('alt'), '');
    assert.equal(brandMark?.getAttribute('aria-hidden'), 'true');

    assert.equal(getAppBasePath({ hostname: 'cristianworth.github.io', pathname: '/GachaManagement-cloud/tasks' }), '/GachaManagement-cloud');
    assert.equal(getAppBasePath({ hostname: 'localhost', pathname: '/tasks' }), '');
});

test('Pages and demo builds preserve relative favicon paths under /GachaManagement-cloud/', async () => {
    assert.equal(DEMO_BASE_PATH, '/GachaManagement-cloud/demo');

    const buildDemoSource = await readProjectFile('scripts/buildDemo.js');
    assert.match(buildDemoSource, /for \(const folder of \['js', 'css', 'img', 'demo'\]\)/);
    assert.match(buildDemoSource, /<base href="\$\{basePath\}\/">/);
    assert.doesNotMatch(buildDemoSource, /href="\/img\//);

    const buildPagesSource = await readProjectFile('scripts/buildPages.js');
    assert.match(buildPagesSource, /for \(const directory of \['js','css','img'\]\)/);
    assert.match(buildPagesSource, /for \(const file of \['index\.html','404\.html'\]\)/);
});

test('navigation and action icon controls preserve accessible names and aria-hidden decorative icons', async () => {
    const doc = await renderAppShellDocument();

    for (const id of ['agendaPreviousMonth', 'agendaNextMonth', 'taskPreviousMonth', 'taskNextMonth', 'notificationsButton']) {
        const button = doc.getElementById(id);
        assert.ok(button, `Expected button #${id} in index.html`);
        const label = button.getAttribute('aria-label')?.trim();
        assert.ok(label, `Icon button #${id} must define a non-empty aria-label`);
    }

    const notificationsSvg = doc.querySelector('#notificationsButton svg');
    assert.equal(notificationsSvg?.getAttribute('aria-hidden'), 'true');

    const navSvgs = [...doc.querySelectorAll('.app-nav-symbol')];
    assert.equal(navSvgs.length, 3);
    for (const svg of navSvgs) {
        assert.equal(svg.getAttribute('aria-hidden'), 'true');
    }

    const settingsSummary = doc.querySelector('.app-settings > summary');
    assert.equal(settingsSummary?.getAttribute('aria-label'), 'Configurações');

    for (const file of ['js/ui/gameUI.js', 'js/ui/taskUI.js']) {
        const source = await readProjectFile(file);
        const iconSpans = source.match(/<span class="button-icon"[^>]*>/g) ?? [];
        assert.ok(iconSpans.length >= 2, `${file} must render action button icons`);
        for (const span of iconSpans) {
            assert.match(span, /aria-hidden="true"/);
        }
    }

    const eventReview = await readProjectFile('js/ui/eventReviewUI.js');
    assert.match(eventReview, /ignoreIcon\.className = 'button-icon';\s*ignoreIcon\.setAttribute\('aria-hidden', 'true'\);/);
});

test('actionIconsMap provides standardized inline SVGs for all canonical actions and aliases', () => {
    const expectedCanonical = ['save', 'edit', 'delete', 'ignore', 'refresh', 'back', 'prev', 'next'];
    assert.deepEqual(Object.keys(ACTION_ICONS), expectedCanonical);

    for (const key of expectedCanonical) {
        assert.equal(hasActionIcon(key), true);
        assert.equal(resolveActionIconKey(key), key);

        const markup = getActionIconSvg(key, { className: 'button-icon-svg', size: 16 });
        assert.ok(markup, `Expected SVG markup for "${key}"`);

        const svg = new JSDOM(markup).window.document.querySelector('svg');
        assert.ok(svg, `Expected valid <svg> element for "${key}"`);
        assert.equal(svg.getAttribute('viewBox'), '0 0 24 24');
        assert.equal(svg.getAttribute('fill'), 'none');
        assert.equal(svg.getAttribute('stroke'), 'currentColor');
        assert.equal(svg.getAttribute('stroke-width'), '1.8');
        assert.equal(svg.getAttribute('stroke-linecap'), 'round');
        assert.equal(svg.getAttribute('stroke-linejoin'), 'round');
        assert.equal(svg.getAttribute('aria-hidden'), 'true');
        assert.equal(svg.getAttribute('class'), 'button-icon-svg');
        assert.equal(svg.getAttribute('width'), '16');
        assert.equal(svg.getAttribute('height'), '16');
        assert.ok(svg.children.length >= 1, `Expected SVG shapes for "${key}"`);
    }

    for (const [alias, canonical] of Object.entries(ACTION_ICON_ALIASES)) {
        assert.equal(hasActionIcon(alias), true);
        assert.equal(resolveActionIconKey(alias), canonical);
        assert.equal(getActionIconSvg(alias), getActionIconSvg(canonical));
    }

    assert.equal(resolveActionIconKey('  SAVE  '), 'save');
    assert.equal(hasActionIcon('unknown-icon'), false);
    assert.equal(resolveActionIconKey(''), null);
    assert.equal(getActionIconSvg('unknown-icon'), null);

    // Non-string inputs and prototype keys
    for (const invalidName of [null, undefined, 123, 'toString', 'constructor', '__proto__']) {
        assert.equal(resolveActionIconKey(invalidName), null);
        assert.equal(hasActionIcon(invalidName), false);
        assert.equal(getActionIconSvg(invalidName), null);
    }

    // options = null safely falls back to defaults
    assert.equal(getActionIconSvg('save', null), getActionIconSvg('save'));

    // Double quotes in className are escaped and blank className is omitted
    const quotedClassMarkup = getActionIconSvg('save', { className: '  btn "primary"  ' });
    assert.ok(quotedClassMarkup?.includes('class="btn &quot;primary&quot;"'));
    const quotedClassSvg = new JSDOM(quotedClassMarkup).window.document.querySelector('svg');
    assert.equal(quotedClassSvg?.getAttribute('class'), 'btn "primary"');

    const blankClassSvg = new JSDOM(getActionIconSvg('save', { className: '   ' })).window.document.querySelector('svg');
    assert.equal(blankClassSvg?.hasAttribute('class'), false);

    // Invalid size values do not emit width/height attributes
    for (const invalidSize of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const svg = new JSDOM(getActionIconSvg('save', { size: invalidSize })).window.document.querySelector('svg');
        assert.equal(svg?.hasAttribute('width'), false);
        assert.equal(svg?.hasAttribute('height'), false);
    }
});
