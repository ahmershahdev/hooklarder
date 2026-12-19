import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthGateway } from './auth.js';
import type { Identity, LoginAttempt } from './oidc.js';
import { SessionCookies } from './session.js';
import { createWebServer } from './server.js';

const origin = 'https://hooklarder.example.test';
const viewer = randomBytes(32).toString('base64url');
const operator = randomBytes(32).toString('base64url');
const calls: (string | undefined)[] = [];
const attempt: LoginAttempt = {
  state: 's'.repeat(43), nonce: 'n'.repeat(43), verifier: 'v'.repeat(43), expiresAt: Date.now() + 300_000,
};
const finish = vi.fn();
let api: Server;
let web: Server;
let base: string;

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fixture listener');
  return 'http://127.0.0.1:' + address.port;
}

beforeEach(async () => {
  finish.mockReset();
  calls.length = 0;
  api = createServer((request, response) => {
    calls.push(request.headers.authorization);
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  });
  const gateway = new AuthGateway({
    begin: async () => ({ attempt, location: new URL('https://issuer.example.test/authorize') }), finish,
  }, new SessionCookies(randomBytes(32)), origin, { viewer, operator });
  web = createWebServer({ directory: tmpdir(), apiOrigin: await listen(api), publicOrigin: origin, auth: gateway });
  base = await listen(web);
});

afterEach(async () => {
  for (const server of [web, api]) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function login(role: Identity['role']) {
  finish.mockResolvedValueOnce({ subject: 'fixture-user', role, expiresAt: Date.now() + 600_000 });
  const begin = await fetch(base + '/auth/login', { redirect: 'manual' });
  expect(begin.status).toBe(302);
  const login = begin.headers.getSetCookie()[0]!.split(';')[0]!;
  const callback = await fetch(base + '/auth/callback?code=fixture&state=' + attempt.state, {
    redirect: 'manual', headers: { cookie: login },
  });
  expect(callback.status).toBe(303);
  expect(callback.headers.get('location')).toBe('/app/');
  const cookie = callback.headers.getSetCookie()[1]!.split(';')[0]!;
  const session = await (await fetch(base + '/auth/session', { headers: { cookie } })).json() as { role: string; csrfToken: string };
  expect(session.role).toBe(role);
  return { cookie, csrf: session.csrfToken };
}

it('enforces viewer access and ignores client-supplied upstream credentials', async () => {
  expect((await fetch(base + '/api/events')).status).toBe(401);
  const { cookie, csrf } = await login('viewer');
  expect((await fetch(base + '/api/events', { headers: { cookie, authorization: 'Bearer ' + operator } })).status).toBe(200);
  expect(calls).toEqual(['Bearer ' + viewer]);
  const mutation = await fetch(base + '/api/events/id/replay', { method: 'POST',
    headers: { cookie, origin, 'x-csrf-token': csrf } });
  expect(mutation.status).toBe(403);
  expect(calls).toHaveLength(1);
});

it('requires an operator session, a matching origin and CSRF token for mutations and logout', async () => {
  const { cookie, csrf } = await login('operator');
  const path = base + '/api/events/id/replay';
  expect((await fetch(path, { method: 'POST', headers: { cookie, origin } })).status).toBe(403);
  expect((await fetch(path, { method: 'POST', headers: { cookie, origin: 'https://evil.example.test', 'x-csrf-token': csrf } })).status).toBe(403);
  expect((await fetch(path, { method: 'POST', headers: { cookie, origin, 'x-csrf-token': csrf } })).status).toBe(200);
  expect(calls).toEqual(['Bearer ' + operator]);
  expect((await fetch(base + '/auth/logout', { method: 'POST', headers: { cookie, origin } })).status).toBe(403);
  const logout = await fetch(base + '/auth/logout', { method: 'POST', headers: { cookie, origin, 'x-csrf-token': csrf } });
  expect(logout.status).toBe(204);
  expect(logout.headers.getSetCookie().every((item) => item.includes('Max-Age=0'))).toBe(true);
});

it('rejects callbacks lacking the encrypted browser transaction', async () => {
  const response = await fetch(base + '/auth/callback?code=fixture', { redirect: 'manual' });
  expect(response.headers.get('location')).toBe('/app/?auth=failed');
  expect(finish).not.toHaveBeenCalled();
});

it('returns anonymous session state and rejects unknown authentication routes', async () => {
  const session = await fetch(base + '/auth/session');
  expect(await session.json()).toEqual({ mode: 'oidc', authenticated: false });
  expect((await fetch(base + '/auth/unknown')).status).toBe(404);
});

it('requires distinct, valid upstream credentials for OIDC', () => {
  const provider = { begin: vi.fn(), finish: vi.fn() };
  expect(() => new AuthGateway(provider, new SessionCookies(randomBytes(32)), origin, { viewer: operator, operator }))
    .toThrow('Distinct viewer and operator API tokens');
  expect(() => new AuthGateway(provider, new SessionCookies(randomBytes(32)), origin, { viewer: 'invalid', operator }))
    .toThrow('Distinct viewer and operator API tokens');
});
