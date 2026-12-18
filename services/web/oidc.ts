import * as client from 'openid-client';

export type Role = 'viewer' | 'operator';
export interface Identity { subject: string; role: Role; expiresAt: number }
export interface LoginAttempt { verifier: string; state: string; nonce: string; expiresAt: number }

export interface OidcProvider {
  begin(): Promise<{ attempt: LoginAttempt; location: URL }>;
  finish(callback: URL, attempt: LoginAttempt): Promise<Identity>;
}

interface OidcOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  publicOrigin: string;
  scope?: string;
  roleClaim?: string;
  clientAuthMethod?: 'client_secret_basic' | 'client_secret_post';
}

export function createOidcProvider(options: OidcOptions, discover?: () => Promise<client.Configuration>): OidcProvider {
  const issuer = new URL(options.issuer);
  const origin = new URL(options.publicOrigin);
  const scope = options.scope ?? 'openid';
  const roleClaim = options.roleClaim ?? 'roles';
  if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash ||
      origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' ||
      origin.search || origin.hash || !options.clientId || !options.clientSecret || !scope.split(' ').includes('openid') ||
      !roleClaim || roleClaim.length > 256) throw new Error('Invalid OIDC configuration');

  const redirect = new URL('/auth/callback', origin);
  const authentication = options.clientAuthMethod === 'client_secret_post'
    ? client.ClientSecretPost(options.clientSecret) : client.ClientSecretBasic(options.clientSecret);
  const load = discover ?? (() => client.discovery(issuer, options.clientId, options.clientSecret, authentication,
    { timeout: 10, execute: [client.enableNonRepudiationChecks] }));
  let configuration: Promise<client.Configuration> | undefined;
  function config() {
    configuration ??= load().catch((error: unknown) => {
      configuration = undefined;
      throw error;
    });
    return configuration;
  }

  return {
    async begin() {
      const attempt: LoginAttempt = {
        verifier: client.randomPKCECodeVerifier(), state: client.randomState(), nonce: client.randomNonce(),
        expiresAt: Date.now() + 5 * 60_000,
      };
      const location = client.buildAuthorizationUrl(await config(), {
        redirect_uri: redirect.href, scope, state: attempt.state, nonce: attempt.nonce,
        code_challenge: await client.calculatePKCECodeChallenge(attempt.verifier),
        code_challenge_method: 'S256',
      });
      return { attempt, location };
    },
    async finish(callback, attempt) {
      if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname || attempt.expiresAt <= Date.now()) {
        throw new Error('Invalid login callback');
      }
      const result = await client.authorizationCodeGrant(await config(), callback, {
        pkceCodeVerifier: attempt.verifier, expectedState: attempt.state, expectedNonce: attempt.nonce,
        idTokenExpected: true,
      });
      const claims = result.claims();
      if (!claims || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 256 ||
          typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) {
        throw new Error('Invalid identity claims');
      }
      const value = Object.hasOwn(claims, roleClaim) ? claims[roleClaim] : undefined;
      const roles: unknown[] = Array.isArray(value) ? value : [value];
      const role = roles.includes('operator') ? 'operator' : roles.includes('viewer') ? 'viewer' : undefined;
      if (!role) throw new Error('Identity has no authorized role');
      return { subject: claims.sub, role, expiresAt: claims.exp * 1000 };
    },
  };
}
