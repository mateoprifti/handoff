import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createServerApp } from './server';

const api = new Hono().get('/me', (c) => c.json({ api: true }));
const mcp = new Hono().post('/mcp/:token', (c) => c.json({ mcp: c.req.param('token') }));

function webDist() {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-dist-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Handoff</title>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  return dir;
}

describe('createServerApp', () => {
  const app = createServerApp({ api, mcp, webDist: webDist() });

  it('serves the API under /api and the MCP endpoint at /mcp', async () => {
    expect(await (await app.request('/api/me')).json()).toEqual({ api: true });
    expect(await (await app.request('/mcp/tok', { method: 'POST' })).json()).toEqual({ mcp: 'tok' });
    expect((await app.request('/health')).status).toBe(200);
  });

  it('serves the web app at /, with long-lived caching for hashed assets only', async () => {
    const index = await app.request('/');
    expect(await index.text()).toContain('<title>Handoff</title>');
    expect(index.headers.get('cache-control')).toBeNull();
    const asset = await app.request('/assets/app-abc123.js');
    expect(await asset.text()).toBe('console.log(1)');
    expect(asset.headers.get('cache-control')).toMatch(/immutable/);
  });

  it('serves the app for deep links like /task/42', async () => {
    const res = await app.request('/task/42');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>Handoff</title>');
  });

  it('does not let a path climb out of the web folder', async () => {
    const res = await app.request('/..%2f..%2f..%2fetc%2fpasswd');
    expect(await res.text()).not.toMatch(/root:/);
  });

  it('without a built web app it serves only the API', async () => {
    const bare = createServerApp({ api, mcp, webDist: '/nonexistent/dist' });
    expect((await bare.request('/')).status).toBe(404);
    expect((await bare.request('/api/me')).status).toBe(200);
  });
});
