// The screens are served by the same app: built files, and every other address opens the app (the API keeps its 404s).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

describe('serving the screens', () => {
  it('serves the built app, its files, and the app for any other address', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ledger-web-'));
    mkdirSync(path.join(dir, 'assets'));
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>Integrata Ledger</title><div id="root"></div>');
    writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1)');
    process.env.WEB_DIST = dir;
    const { createApp } = await import('../src/app.js');
    const app = createApp();
    const home = await request(app).get('/reports/trial-balance');
    expect(home.status).toBe(200);
    expect(home.text).toContain('<div id="root">');
    const js = await request(app).get('/assets/app.js');
    expect(js.headers['cache-control']).toMatch(/immutable/);
    expect((await request(app).get('/api/nothing')).status).toBe(404);
    expect((await request(app).get('/api/health')).status).toBe(200);
    delete process.env.WEB_DIST;
  });
});
