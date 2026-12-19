import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { forwardEvents } from './forward.js';
import { replaySavedSet } from './replay-set.js';

vi.mock('./forward.js', () => ({ forwardEvents: vi.fn() }));
vi.mock('./replay-set.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./replay-set.js')>(), replaySavedSet: vi.fn(),
}));

const argv = process.argv;
const exitCode = process.exitCode;
const success = { status: 'completed' as const, total: 1, delivered: 1, dead: 0, pending: 0, skipped: 0,
  handlerErrors: 0, id: 'run', rate: 1, scheduled: 1, sample: ['fixture'] };

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv('HOOKLARDER_API_URL', 'https://example.test');
  vi.stubEnv('HOOKLARDER_API_TOKEN', 'a'.repeat(32));
  process.exitCode = undefined;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function forward(...args: string[]) {
  process.argv = [argv[0]!, 'forward', ...args];
  await import('./forward-main.js');
}

async function replay(...args: string[]) {
  process.argv = [argv[0]!, 'replay-set', ...args];
  await import('./replay-set-main.js');
}

it('prints forwarding help without starting a request', async () => {
  await forward('--help');
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Usage:'));
  expect(forwardEvents).not.toHaveBeenCalled();
});

it('passes explicit forwarding options and reports a resumable partial failure', async () => {
  vi.mocked(forwardEvents).mockImplementation(async (_client, _options, report) => {
    report({ id: 'one', statusCode: 204 });
    report({ id: 'two', error: 'failed' });
    return { delivered: 1, failed: 1, nextCursor: 'cursor' };
  });
  await forward('--port', '3000', '--path', '/hook', '--source', 'checkout', '--limit', '5');
  expect(forwardEvents).toHaveBeenCalledWith(expect.anything(), {
    port: 3000, path: '/hook', limit: 5, filters: new URLSearchParams({ source: 'checkout' }),
  }, expect.any(Function));
  expect(console.log).toHaveBeenCalledWith('Resume with --cursor', 'cursor');
  expect(console.log).toHaveBeenCalledWith('one', 204);
  expect(console.log).toHaveBeenCalledWith('two', 'failed');
  expect(process.exitCode).toBe(1);
});

it('uses default forwarding options for a single event', async () => {
  vi.mocked(forwardEvents).mockResolvedValue({ delivered: 1, failed: 0 });
  await forward('--port', '3000', '--event', 'fixture');
  expect(forwardEvents).toHaveBeenCalledWith(expect.anything(), {
    port: 3000, path: '/', limit: 100, eventId: 'fixture', filters: new URLSearchParams(),
  }, expect.any(Function));
  expect(process.exitCode).toBeUndefined();
});

it.each([['--event', 'fixture', '--source', 'checkout'], ['--limit', 'bad']])('rejects invalid forwarding arguments', async (...args) => {
  await forward(...args);
  expect(forwardEvents).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it('handles a non-Error forwarding rejection', async () => {
  vi.mocked(forwardEvents).mockRejectedValue('unexpected');
  await forward('--port', '3000');
  expect(console.error).toHaveBeenCalledWith('Forward command failed');
  expect(process.exitCode).toBe(1);
});

it('prints replay help without starting a run', async () => {
  await replay('--help');
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Usage:'));
  expect(replaySavedSet).not.toHaveBeenCalled();
});

it('uses defaults and a generated key for a successful replay', async () => {
  vi.mocked(replaySavedSet).mockResolvedValue(success);
  await replay('--saved-set', 'fixture');
  expect(replaySavedSet).toHaveBeenCalledWith(expect.anything(), 'fixture', expect.stringMatching(/^[\da-f-]{36}$/),
    1_800_000, 2000, expect.any(Function));
  expect(process.exitCode).toBeUndefined();
});

it('reports explicit replay configuration and unsuccessful outcomes', async () => {
  vi.mocked(replaySavedSet).mockImplementation(async (_client, _saved, _key, _timeout, _poll, report) => {
    report(success);
    return { ...success, delivered: 0, dead: 1 };
  });
  await replay('--saved-set', 'fixture', '--run-key', 'fixed', '--timeout-seconds', '10', '--poll-seconds', '3');
  expect(replaySavedSet).toHaveBeenCalledWith(expect.anything(), 'fixture', 'fixed', 10_000, 3000, expect.any(Function));
  expect(console.log).toHaveBeenCalledWith('Replay run:', 'run', 'Events:', 1);
  expect(console.error).toHaveBeenCalledWith('Replay set failed');
  expect(process.exitCode).toBe(1);
});

it.each([[], ['--saved-set', 'fixture', '--run-key', 'invalid key'],
  ['--saved-set', 'fixture', '--timeout-seconds', '0'], ['--saved-set', 'fixture', '--timeout-seconds', '3601'],
  ['--saved-set', 'fixture', '--poll-seconds', '0'], ['--saved-set', 'fixture', '--poll-seconds', '31'],
  ['--saved-set', 'fixture', '--poll-seconds', '1.5']])('rejects invalid replay arguments', async (...args) => {
  await replay(...args);
  expect(replaySavedSet).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it('reports an unexpected replay failure', async () => {
  vi.mocked(replaySavedSet).mockRejectedValue('unexpected');
  await replay('--saved-set', 'fixture');
  expect(console.error).toHaveBeenCalledWith('Replay set failed');
  expect(process.exitCode).toBe(1);
});
