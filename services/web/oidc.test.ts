import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import * as client from 'openid-client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createOidcProvider, type LoginAttempt } from './oidc.js';

let server: Server;
let issuer: string;
let attempt: LoginAttempt;
let roles: string[];
let tamper: boolean;
let tokenNonce: string | undefined;
let verifier: string | null;
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicOrigin = 'https://hooklarder.example.test';

function idToken() {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: issuer, aud: 'fixture-client', sub: 'fixture-user', iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 600, nonce: tokenNonce ?? attempt.nonce, roles,
  })).toString('base64url');
  const message = header + '.' + payload;
  const signature = sign('RSA-SHA256', Buffer.from(message), keys.privateKey);
  if (tamper) signature[0] = signature[0]! ^ 1;
  return message + '.' + signature.toString('base64url');
}

beforeEach(async () => {
  roles = ['viewer'];
  tamper = false;
  tokenNonce = undefined;
  verifier = null;
  server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/jwks') {
      response.end(JSON.stringify({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' }] }));
    } else if (request.url === '/token') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      verifier = new URLSearchParams(Buffer.concat(chunks).toString('utf8')).get('code_verifier');
      response.end(JSON.stringify({ token_type: 'Bearer', access_token: 'fixture-access', id_token: idToken() }));
    } else response.writeHead(404).end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fixture server');
  issuer = 'http://127.0.0.1:' + address.port;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function provider() {
  const config = new client.Configuration({
    issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks',
    response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
    id_token_signing_alg_values_supported: ['RS256'],
  }, 'fixture-client', 'fixture-secret', client.ClientSecretBasic('fixture-secret'));
  client.allowInsecureRequests(config);
  client.enableNonRepudiationChecks(config);
  return createOidcProvider({
    issuer: 'https://issuer.example.test', publicOrigin, clientId: 'fixture-client', clientSecret: 'fixture-secret',
  }, async () => config);
}

it('verifies signed ID tokens, PKCE and explicit role claims against a local issuer', async () => {
  const oidc = provider();
  const login = await oidc.begin();
  attempt = login.attempt;
  expect(login.location.searchParams.get('code_challenge_method')).toBe('S256');
  expect(login.location.searchParams.get('state')).toBe(attempt.state);
  expect(login.location.searchParams.get('nonce')).toBe(attempt.nonce);
  const callback = new URL('/auth/callback?code=fixture&state=' + attempt.state, publicOrigin);
  expect(await oidc.finish(callback, attempt)).toMatchObject({ subject: 'fixture-user', role: 'viewer' });
  expect(verifier).toBe(attempt.verifier);
});

it('rejects mismatched state and nonce, tampered signatures, and identities with no role', async () => {
  const oidc = provider();
  attempt = (await oidc.begin()).attempt;
  const callback = new URL('/auth/callback?code=fixture&state=' + attempt.state, publicOrigin);
  await expect(oidc.finish(new URL('/auth/callback?code=fixture&state=wrong', publicOrigin), attempt)).rejects.toThrow();
  tokenNonce = 'wrong';
  await expect(oidc.finish(callback, attempt)).rejects.toThrow();
  tokenNonce = undefined;
  tamper = true;
  await expect(oidc.finish(callback, attempt)).rejects.toThrow();
  tamper = false;
  roles = [];
  await expect(oidc.finish(callback, attempt)).rejects.toThrow('no authorized role');
});
