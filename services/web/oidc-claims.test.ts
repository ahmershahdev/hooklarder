import * as client from 'openid-client';
import { afterEach, expect, it, vi } from 'vitest';
import { createOidcProvider } from './oidc.js';

vi.mock('openid-client', async (original) => ({
  ...await original<typeof import('openid-client')>(),
  discovery: vi.fn(), authorizationCodeGrant: vi.fn(), buildAuthorizationUrl: vi.fn(),
}));

const options = { issuer: 'https://issuer.example.test', publicOrigin: 'https://hooklarder.example.test',
  clientId: 'fixture-client', clientSecret: 'fixture-secret' };
const callback = new URL('/auth/callback?code=fixture', options.publicOrigin);
const validClaims = () => ({ sub: 'fixture-user', exp: Math.floor(Date.now() / 1000) + 600, roles: ['viewer'] });
const config = {} as client.Configuration;

afterEach(() => vi.resetAllMocks());

function result(claims: unknown) {
  vi.mocked(client.authorizationCodeGrant).mockResolvedValue({ claims: () => claims } as Awaited<ReturnType<typeof client.authorizationCodeGrant>>);
}

it.each([{ issuer: 'http://issuer.example.test' }, { issuer: 'https://user@issuer.example.test' },
  { publicOrigin: 'http://hooklarder.example.test' }, { publicOrigin: 'https://hooklarder.example.test/path' },
  { clientId: '' }, { clientSecret: '' }, { scope: 'profile' }, { roleClaim: '' }])('rejects invalid OIDC settings', (change) => {
  expect(() => createOidcProvider({ ...options, ...change })).toThrow('Invalid OIDC configuration');
});

it('retries failed discovery and caches the recovered configuration', async () => {
  vi.mocked(client.discovery).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(config);
  vi.mocked(client.buildAuthorizationUrl).mockReturnValue(new URL('/authorize', options.issuer));
  const provider = createOidcProvider({ ...options, clientAuthMethod: 'client_secret_post' });
  await expect(provider.begin()).rejects.toThrow('offline');
  const { attempt } = await provider.begin();
  await provider.begin();
  expect(client.discovery).toHaveBeenCalledTimes(2);
  result({ ...validClaims(), roles: ['operator', 'viewer'] });
  await expect(provider.finish(callback, attempt)).resolves.toMatchObject({ role: 'operator' });
  expect(client.discovery).toHaveBeenCalledTimes(2);
});

it('rejects incorrect callback origins, callback paths and expired attempts before token exchange', async () => {
  vi.mocked(client.buildAuthorizationUrl).mockReturnValue(new URL('/authorize', options.issuer));
  const provider = createOidcProvider(options, async () => config);
  const { attempt } = await provider.begin();
  await expect(provider.finish(new URL('https://other.example.test/auth/callback'), attempt)).rejects.toThrow('Invalid login callback');
  await expect(provider.finish(new URL('/other', options.publicOrigin), attempt)).rejects.toThrow('Invalid login callback');
  await expect(provider.finish(callback, { ...attempt, expiresAt: 0 })).rejects.toThrow('Invalid login callback');
  expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
});

it('validates identity claims and accepts explicitly authorized scalar roles', async () => {
  vi.mocked(client.buildAuthorizationUrl).mockReturnValue(new URL('/authorize', options.issuer));
  const provider = createOidcProvider(options, async () => config);
  const { attempt } = await provider.begin();
  for (const claims of [undefined, { ...validClaims(), sub: '' }, { ...validClaims(), sub: 12 },
    { ...validClaims(), sub: 'x'.repeat(257) }, { ...validClaims(), exp: 'invalid' },
    { ...validClaims(), exp: 0 }, { ...validClaims(), exp: NaN }]) {
    result(claims);
    await expect(provider.finish(callback, attempt)).rejects.toThrow('Invalid identity claims');
  }
  result({ sub: 'fixture-user', exp: validClaims().exp });
  await expect(provider.finish(callback, attempt)).rejects.toThrow('no authorized role');
  result({ ...validClaims(), roles: 'viewer' });
  await expect(provider.finish(callback, attempt)).resolves.toMatchObject({ role: 'viewer' });
});
