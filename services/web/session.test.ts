import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { loginCookie, readSessionKey, SessionCookies, sessionCookie, validCsrf } from './session.js';

afterEach(() => vi.useRealTimers());

it.each([undefined, 'invalid', Buffer.alloc(31).toString('base64'), Buffer.alloc(32).toString('base64').replace(/=$/, '')])(
  'rejects missing and noncanonical session keys', (key) => {
    expect(() => readSessionKey(key)).toThrow('HOOKLARDER_SESSION_KEY');
  },
);

it('binds a session to its encrypted cookie purpose, expiry and CSRF challenge', () => {
  vi.useFakeTimers();
  const key = randomBytes(32);
  const cookies = new SessionCookies(readSessionKey(key.toString('base64')));
  const header = cookies.createSession({ subject: 'fixture', role: 'viewer', expiresAt: Date.now() + 60 * 60_000 });
  expect(header).toContain('HttpOnly; Secure; SameSite=Lax');
  expect(header).not.toContain('fixture');
  const session = cookies.readSession(header)!;
  expect(session.role).toBe('viewer');
  expect(validCsrf(session, session.csrf)).toBe(true);
  expect(validCsrf(session, 'invalid')).toBe(false);
  expect(cookies.readSession(header.replace(sessionCookie, loginCookie))).toBeNull();
  expect(cookies.readSession(header.replace(/=(.)/, (_, first: string) => '=' + (first === 'A' ? 'B' : 'A')))).toBeNull();
  expect(new SessionCookies(randomBytes(32)).readSession(header)).toBeNull();
  expect(cookies.clearSession()).toContain('Max-Age=0');
  vi.advanceTimersByTime(30 * 60_000 + 1);
  expect(cookies.readSession(header)).toBeNull();
});

it('keeps login transactions short-lived and rejects duplicate cookies', () => {
  vi.useFakeTimers();
  const cookies = new SessionCookies(randomBytes(32));
  const attempt = { verifier: 'v'.repeat(43), nonce: 'n'.repeat(43), state: 's'.repeat(43), expiresAt: Date.now() + 300_000 };
  const header = cookies.setLogin(attempt);
  expect(cookies.readLogin(header)).toEqual(attempt);
  expect(cookies.readLogin(header + '; ' + header)).toBeNull();
  vi.advanceTimersByTime(300_001);
  expect(cookies.readLogin(header)).toBeNull();
});
