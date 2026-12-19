import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => {
  const app = { listen: vi.fn().mockResolvedValue(undefined), enableShutdownHooks: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
  const client = { connect: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined),
    db: vi.fn((databaseName: string) => ({ databaseName })) };
  const connection = { close: vi.fn().mockResolvedValue(undefined) };
  return { app, client, connection, connect: vi.fn().mockResolvedValue(connection), initialize: vi.fn().mockResolvedValue(undefined),
    initializeDedup: vi.fn().mockResolvedValue(undefined), deadLetters: vi.fn().mockResolvedValue([]),
    createIntake: vi.fn().mockResolvedValue(app), createApi: vi.fn().mockResolvedValue(app),
    courier: vi.fn().mockResolvedValue(undefined), bulkScan: vi.fn().mockResolvedValue(undefined), schemaScan: vi.fn().mockResolvedValue(undefined),
    web: vi.fn().mockReturnValue(app), oidc: vi.fn().mockReturnValue({}), connectEvents: vi.fn() };
});

vi.mock('mongodb', async (original) => ({ ...await original<typeof import('mongodb')>(), MongoClient: class {
  connect = fixture.client.connect;
  close = fixture.client.close;
  db = fixture.client.db;
} }));
vi.mock('@nats-io/transport-node', () => ({ connect: fixture.connect }));
vi.mock('../packages/storage/events.js', () => ({ MongoEventStore: class {}, connectEvents: fixture.connectEvents }));
vi.mock('../packages/storage/deliveries.js', () => ({ DeliveryStore: class { deadLetters = fixture.deadLetters; } }));
vi.mock('../packages/storage/baselines.js', () => ({ BaselineStore: class { initialize = fixture.initialize; } }));
vi.mock('../packages/storage/bulk.js', () => ({ BulkStore: class { initialize = fixture.initialize; } }));
vi.mock('../packages/storage/alerts.js', () => ({ AlertStore: class { initialize = fixture.initialize; } }));
vi.mock('../packages/storage/search.js', () => ({ EventSearch: class {} }));
vi.mock('../packages/storage/retention.js', () => ({ RetentionStore: class {} }));
vi.mock('./intake/app.js', () => ({ createIntake: fixture.createIntake }));
vi.mock('./api/app.js', () => ({ createApi: fixture.createApi }));
vi.mock('./courier/queue.js', () => ({ runCourier: fixture.courier }));
vi.mock('./api/bulk-scan.js', () => ({ runBulkReplay: fixture.bulkScan }));
vi.mock('./api/schema-scan.js', () => ({ runSchemaScan: fixture.schemaScan }));
vi.mock('./web/server.js', () => ({ createWebServer: fixture.web }));
vi.mock('./web/oidc.js', () => ({ createOidcProvider: fixture.oidc }));

const signals = ['SIGINT', 'SIGTERM'] as const;
const listeners = new Map<string, NodeJS.SignalsListener[]>();
const key = Buffer.alloc(32, 7).toString('base64');
const env = {
  MONGODB_URI: 'mongodb://127.0.0.1:27017', MONGODB_DATABASE: undefined, NATS_URL: 'nats://127.0.0.1:4222',
  HOOKLARDER_ENCRYPTION_KEY: key, HOOKLARDER_SOURCES: '{"fixture":{"provider":"github","secret":"fixture"}}',
  HOOKLARDER_API_TOKEN: 'a'.repeat(32), HOOKLARDER_VIEWER_TOKEN: undefined,
  HOOKLARDER_INTAKE_REQUESTS_PER_MINUTE: undefined, HOOKLARDER_INTAKE_CONCURRENT: undefined,
  INTAKE_PORT: undefined, API_PORT: undefined, WEB_PORT: undefined,
  API_INTERNAL_URL: 'http://127.0.0.1:3002', HOOKLARDER_WEB_ORIGIN: 'https://example.test',
  HOOKLARDER_OIDC_ISSUER: undefined, HOOKLARDER_OIDC_CLIENT_ID: undefined, HOOKLARDER_OIDC_CLIENT_SECRET: undefined,
  HOOKLARDER_SESSION_KEY: undefined, HOOKLARDER_WEB_OPERATOR_TOKEN: undefined, HOOKLARDER_WEB_VIEWER_TOKEN: undefined,
  HOOKLARDER_OIDC_CLIENT_AUTH: undefined, HOOKLARDER_OIDC_SCOPE: undefined, HOOKLARDER_OIDC_ROLE_CLAIM: undefined,
};

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  fixture.connectEvents.mockResolvedValue({ initializeDedup: fixture.initializeDedup });
  for (const signal of signals) listeners.set(signal, process.listeners(signal));
});

afterEach(() => {
  for (const signal of signals) {
    for (const listener of process.listeners(signal)) {
      if (!listeners.get(signal)?.includes(listener)) process.removeListener(signal, listener);
    }
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function shutdown(signal: typeof signals[number]) {
  const listener = process.listeners(signal).find((item) => !listeners.get(signal)?.includes(item));
  expect(listener).toBeTypeOf('function');
  return listener!(signal);
}

it('validates and starts intake with default limits and database', async () => {
  await import('./intake/main.js');
  expect(fixture.connectEvents).toHaveBeenCalledWith(env.MONGODB_URI, 'hooklarder', Buffer.from(key, 'base64'));
  expect(fixture.initializeDedup).toHaveBeenCalledOnce();
  expect(fixture.createIntake).toHaveBeenCalledWith(expect.anything(), expect.any(Map), { requestsPerMinute: 6000, concurrent: 128 });
  expect(fixture.app.enableShutdownHooks).toHaveBeenCalledOnce();
  expect(fixture.app.listen).toHaveBeenCalledWith(3001, '0.0.0.0');
});

it('uses explicit intake settings', async () => {
  vi.stubEnv('MONGODB_DATABASE', 'custom');
  vi.stubEnv('HOOKLARDER_INTAKE_REQUESTS_PER_MINUTE', '50');
  vi.stubEnv('HOOKLARDER_INTAKE_CONCURRENT', '4');
  vi.stubEnv('INTAKE_PORT', '8081');
  await import('./intake/main.js');
  expect(fixture.connectEvents).toHaveBeenCalledWith(env.MONGODB_URI, 'custom', expect.any(Buffer));
  expect(fixture.createIntake).toHaveBeenCalledWith(expect.anything(), expect.any(Map), { requestsPerMinute: 50, concurrent: 4 });
  expect(fixture.app.listen).toHaveBeenCalledWith(8081, '0.0.0.0');
});

it('rejects missing intake storage configuration', async () => {
  vi.stubEnv('MONGODB_URI', undefined);
  await expect(import('./intake/main.js')).rejects.toThrow('MONGODB_URI is required');
  expect(fixture.connectEvents).not.toHaveBeenCalled();
});

it('initializes API stores and stops both scanners on shutdown', async () => {
  await import('./api/main.js');
  expect(fixture.initialize).toHaveBeenCalledTimes(3);
  expect(fixture.client.db).toHaveBeenCalledWith('hooklarder');
  expect(fixture.app.listen).toHaveBeenCalledWith(3002, '0.0.0.0');
  const signal = fixture.schemaScan.mock.calls[0]?.[2] as AbortSignal;
  expect(signal.aborted).toBe(false);
  await shutdown('SIGTERM');
  expect(signal.aborted).toBe(true);
  expect(fixture.app.close).toHaveBeenCalledOnce();
  expect(fixture.client.close).toHaveBeenCalledOnce();
});

it('closes the API database when initialization fails', async () => {
  fixture.initialize.mockRejectedValueOnce(new Error('initialization failed'));
  vi.stubEnv('MONGODB_DATABASE', 'other');
  await expect(import('./api/main.js')).rejects.toThrow('initialization failed');
  expect(fixture.client.close).toHaveBeenCalledOnce();
});

it('rejects an API without its token', async () => {
  vi.stubEnv('HOOKLARDER_API_TOKEN', undefined);
  await expect(import('./api/main.js')).rejects.toThrow('HOOKLARDER_API_TOKEN');
  expect(fixture.client.connect).not.toHaveBeenCalled();
});

it('starts courier and closes both connections after completion', async () => {
  await import('./courier/main.js');
  expect(fixture.client.db).toHaveBeenCalledWith('hooklarder');
  expect(fixture.connect).toHaveBeenCalledOnce();
  const signal = fixture.courier.mock.calls[0]?.[3] as AbortSignal;
  await shutdown('SIGINT');
  expect(signal.aborted).toBe(true);
  expect(fixture.connection.close).toHaveBeenCalledOnce();
  expect(fixture.client.close).toHaveBeenCalledOnce();
});

it('closes courier connections on a delivery failure', async () => {
  vi.stubEnv('MONGODB_DATABASE', 'custom');
  fixture.courier.mockRejectedValueOnce(new Error('delivery failure'));
  await expect(import('./courier/main.js')).rejects.toThrow('delivery failure');
  await shutdown('SIGTERM');
  expect(fixture.connection.close).toHaveBeenCalledOnce();
  expect(fixture.client.close).toHaveBeenCalledOnce();
});

it('rejects missing broker configuration', async () => {
  vi.stubEnv('NATS_URL', undefined);
  await expect(import('./courier/main.js')).rejects.toThrow('NATS_URL');
  expect(fixture.connect).not.toHaveBeenCalled();
});

it('prints dead letters and closes the database', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.stubEnv('MONGODB_DATABASE', 'custom');
  fixture.deadLetters.mockResolvedValueOnce([{ id: 'fixture' }]);
  await import('./courier/dead-letters.js');
  expect(log).toHaveBeenCalledWith(JSON.stringify([{ id: 'fixture' }], null, 2));
  expect(fixture.client.close).toHaveBeenCalledOnce();
});

it('rejects dead-letter startup without a database', async () => {
  vi.stubEnv('MONGODB_URI', undefined);
  await expect(import('./courier/dead-letters.js')).rejects.toThrow('MONGODB_URI');
});

it('closes the default dead-letter database when querying fails', async () => {
  fixture.deadLetters.mockRejectedValueOnce(new Error('query failure'));
  await expect(import('./courier/dead-letters.js')).rejects.toThrow('query failure');
  expect(fixture.client.db).toHaveBeenCalledWith('hooklarder');
  expect(fixture.client.close).toHaveBeenCalledOnce();
});

it('starts token-only web access and closes on signal', async () => {
  await import('./web/main.js');
  expect(fixture.web).toHaveBeenCalledWith(expect.objectContaining({ apiOrigin: env.API_INTERNAL_URL, publicOrigin: env.HOOKLARDER_WEB_ORIGIN }));
  expect(fixture.oidc).not.toHaveBeenCalled();
  expect(fixture.app.listen).toHaveBeenCalledWith(3000, '0.0.0.0');
  await shutdown('SIGINT');
  expect(fixture.app.close).toHaveBeenCalledOnce();
});

it('rejects missing web origin and incomplete OIDC configuration', async () => {
  vi.stubEnv('HOOKLARDER_WEB_ORIGIN', undefined);
  await expect(import('./web/main.js')).rejects.toThrow('HOOKLARDER_WEB_ORIGIN');
  vi.resetModules();
  vi.stubEnv('HOOKLARDER_WEB_ORIGIN', env.HOOKLARDER_WEB_ORIGIN);
  vi.stubEnv('HOOKLARDER_OIDC_ISSUER', 'https://issuer.test');
  await expect(import('./web/main.js')).rejects.toThrow('Incomplete OIDC configuration');
});

it.each([false, true])('starts configured OIDC web access with custom options %s', async (custom) => {
  vi.stubEnv('HOOKLARDER_OIDC_ISSUER', 'https://issuer.test');
  vi.stubEnv('HOOKLARDER_OIDC_CLIENT_ID', 'client');
  vi.stubEnv('HOOKLARDER_OIDC_CLIENT_SECRET', 'fixture');
  vi.stubEnv('HOOKLARDER_SESSION_KEY', key);
  vi.stubEnv('HOOKLARDER_WEB_OPERATOR_TOKEN', 'a'.repeat(32));
  vi.stubEnv('HOOKLARDER_WEB_VIEWER_TOKEN', 'b'.repeat(32));
  if (custom) {
    vi.stubEnv('HOOKLARDER_OIDC_CLIENT_AUTH', 'client_secret_post');
    vi.stubEnv('HOOKLARDER_OIDC_SCOPE', 'openid profile');
    vi.stubEnv('HOOKLARDER_OIDC_ROLE_CLAIM', 'groups');
  }
  await import('./web/main.js');
  expect(fixture.oidc).toHaveBeenCalledWith(expect.objectContaining({ clientAuthMethod: custom ? 'client_secret_post' : 'client_secret_basic',
    scope: custom ? 'openid profile' : 'openid', roleClaim: custom ? 'groups' : 'roles' }));
  expect(fixture.web).toHaveBeenCalledWith(expect.objectContaining({ auth: expect.anything() }));
});
