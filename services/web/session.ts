import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Identity, LoginAttempt } from './oidc.js';

export const loginCookie = '__Host-hooklarder-login';
export const sessionCookie = '__Host-hooklarder-session';
export interface Session extends Identity { csrf: string }

export function readSessionKey(value: string | undefined): Buffer {
  const key = Buffer.from(value ?? '', 'base64');
  if (key.length !== 32 || key.toString('base64') !== value) {
    throw new Error('HOOKLARDER_SESSION_KEY must be a base64-encoded 32-byte key');
  }
  return key;
}

function cookie(name: string, value: string, maxAge: number): string {
  return name + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + maxAge;
}

function readCookie(header: string | undefined, name: string): string | undefined {
  const matches = header?.split(';').map((item) => item.trim()).filter((item) => item.startsWith(name + '=')) ?? [];
  return matches.length === 1 ? matches[0]!.slice(name.length + 1) : undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function token(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value);
}

function active(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > Date.now();
}

export class SessionCookies {
  constructor(private readonly key: Buffer) {}

  private seal(name: string, value: object): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(name));
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  private open(name: string, header: string | undefined): unknown {
    const value = readCookie(header, name);
    if (!value || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
    try {
      const encoded = Buffer.from(value, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', this.key, encoded.subarray(0, 12), { authTagLength: 16 });
      decipher.setAAD(Buffer.from(name));
      decipher.setAuthTag(encoded.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(encoded.subarray(28)), decipher.final()]).toString('utf8'));
    } catch {
      return undefined;
    }
  }

  setLogin(attempt: LoginAttempt): string {
    return cookie(loginCookie, this.seal(loginCookie, attempt), 300);
  }

  readLogin(header: string | undefined): LoginAttempt | null {
    const value = this.open(loginCookie, header);
    if (!record(value) || !token(value.verifier) || !token(value.state) || !token(value.nonce) || !active(value.expiresAt)) return null;
    return { verifier: value.verifier, state: value.state, nonce: value.nonce, expiresAt: value.expiresAt };
  }

  createSession(identity: Identity): string {
    const expiresAt = Math.min(identity.expiresAt, Date.now() + 30 * 60_000);
    const session: Session = { ...identity, expiresAt, csrf: randomBytes(32).toString('base64url') };
    return cookie(sessionCookie, this.seal(sessionCookie, session), Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));
  }

  readSession(header: string | undefined): Session | null {
    const value = this.open(sessionCookie, header);
    if (!record(value) || typeof value.subject !== 'string' || !value.subject || !active(value.expiresAt) ||
        (value.role !== 'viewer' && value.role !== 'operator') || !token(value.csrf)) return null;
    return { subject: value.subject, expiresAt: value.expiresAt, role: value.role, csrf: value.csrf };
  }

  clearLogin(): string { return cookie(loginCookie, '', 0); }
  clearSession(): string { return cookie(sessionCookie, '', 0); }
}

export function validCsrf(session: Session, value: unknown): boolean {
  return typeof value === 'string' && value.length === session.csrf.length &&
    Buffer.byteLength(value) === Buffer.byteLength(session.csrf) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(session.csrf));
}
