import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createServer } from 'http-server';
import { chromium } from 'playwright';
import { buildDemo } from '../../scripts/buildDemo.js';
import { buildPages } from '../../scripts/buildPages.js';
import { DEMO_CLOCK, writeDemoCatalogueFixture } from '../helpers/demoCatalogue.mjs';

test('the Pages demo boots and displays a fixture task in Chromium', { timeout: 90_000 }, async t => {
    const demoDirectory = await buildDemo({
        name: 'browser-smoke-build',
        catalogueDirectory: await writeDemoCatalogueFixture('browser-smoke-fixture'),
    });
    const pages = await buildPages({ demoDirectory, name: 'browser-smoke-pages' });
    const fixtureTask = 'Missão de exploração (GI)';
    const catalogue = await readFile(join(pages, 'demo/demo/catalogue.json'), 'utf8');
    assert.ok(catalogue.includes(fixtureTask), 'The built catalogue preserves the UTF-8 task name');

    const prefix = '/GachaManagement-cloud';
    const { server } = createServer({
        root: pages,
        before: [(request, response) => {
            if (!request.url.startsWith(`${prefix}/`)) {
                response.statusCode = 404;
                response.end();
                return;
            }
            request.url = request.url.slice(prefix.length);
            response.emit('next');
        }],
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const demoUrl = `http://127.0.0.1:${server.address().port}${prefix}/demo/`;

    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(30_000);
        await page.clock.setFixedTime(new Date(DEMO_CLOCK));
        const response = await page.goto(demoUrl);
        assert.equal(response.status(), 200, `The static demo entry point serves ${demoUrl}`);
        assert.equal(page.url(), demoUrl);
        await page.locator('#demoStartup').waitFor({ state: 'detached' });
        await page.getByRole('link', { name: 'Tasks', exact: true }).click();
        assert.equal(page.url(), `${demoUrl}tasks`);
        await page.getByRole('heading', { name: 'Task List', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Lista', exact: true }).click();
        await page.locator('#gameScheduleBody').getByText(fixtureTask, { exact: true }).waitFor();
        t.diagnostic(`Chromium ${browser.version()} rendered "${fixtureTask}" at ${page.url()}`);
    } finally {
        await browser.close();
    }
});
