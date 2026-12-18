import type { IncomingMessage, ServerResponse } from 'node:http';
import type { OidcProvider, Role } from './oidc.js';
import { SessionCookies, validCsrf } from './session.js';

type Access = { authorization: string } | { status: 401 | 403; message: string };

function json(response: ServerResponse, status: number, value: object) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

export class AuthGateway {
  constructor(
    private readonly provider: OidcProvider,
    private readonly cookies: SessionCookies,
    private readonly publicOrigin: string,
    private readonly tokens: Record<Role, string>,
  ) {
    if (!Object.values(tokens).every((token) => /^[a-zA-Z0-9_-]{32,256}$/.test(token)) ||
        tokens.viewer === tokens.operator) throw new Error('Distinct viewer and operator API tokens are required for OIDC');
  }

  authorize(request: IncomingMessage): Access {
    const session = this.cookies.readSession(request.headers.cookie);
    if (!session) return { status: 401, message: 'Sign-in required' };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      if (session.role !== 'operator') return { status: 403, message: 'Operator role required' };
      if (request.headers.origin !== this.publicOrigin || !validCsrf(session, request.headers['x-csrf-token'])) {
        return { status: 403, message: 'Invalid CSRF challenge' };
      }
    }
    return { authorization: 'Bearer ' + this.tokens[session.role] };
  }

  async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    if (request.method === 'GET' && url.pathname === '/auth/session') {
      const session = this.cookies.readSession(request.headers.cookie);
      json(response, 200, session
        ? { mode: 'oidc', authenticated: true, role: session.role, csrfToken: session.csrf }
        : { mode: 'oidc', authenticated: false });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/auth/login') {
      const { location, attempt } = await this.provider.begin();
      response.writeHead(302, { Location: location.href, 'Set-Cookie': this.cookies.setLogin(attempt) }).end();
      return;
    }
    if (request.method === 'GET' && url.pathname === '/auth/callback') {
      const attempt = this.cookies.readLogin(request.headers.cookie);
      const cleared = this.cookies.clearLogin();
      try {
        if (!attempt) throw new Error('Missing login transaction');
        const identity = await this.provider.finish(url, attempt);
        response.writeHead(303, { Location: '/app/', 'Set-Cookie': [cleared, this.cookies.createSession(identity)] }).end();
      } catch {
        response.writeHead(303, { Location: '/app/?auth=failed', 'Set-Cookie': cleared }).end();
      }
      return;
    }
    if (request.method === 'POST' && url.pathname === '/auth/logout') {
      const session = this.cookies.readSession(request.headers.cookie);
      if (request.headers.origin !== this.publicOrigin || (session && !validCsrf(session, request.headers['x-csrf-token']))) {
        json(response, 403, { message: 'Invalid CSRF challenge' });
        return;
      }
      response.writeHead(204, { 'Set-Cookie': [this.cookies.clearSession(), this.cookies.clearLogin()] }).end();
      return;
    }
    json(response, 404, { message: 'Authentication endpoint not found' });
  }
}
