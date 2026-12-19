import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { env, platform } from 'node:process';

const docker = (platform === 'win32'
  ? ['C:/Program Files/Docker/Docker/resources/bin/docker.exe',
    ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs/DockerDesktop/resources/bin/docker.exe')] : [])]
  : ['/usr/bin/docker', '/usr/local/bin/docker', '/opt/homebrew/bin/docker'])
  .find((location) => isAbsolute(location) && existsSync(location));
if (!docker) throw new Error('Docker CLI not found in a standard installation directory');

const project = 'hooklarder-test-' + randomBytes(6).toString('hex');
const image = 'hooklarder-test:' + project;
export const secret = randomBytes(32).toString('hex');
export const token = randomBytes(32).toString('hex');
const viewerToken = randomBytes(32).toString('hex');
const environment = {
  ...env,
  HOOKLARDER_IMAGE: image,
  MONGO_ADMIN_PASSWORD: randomBytes(32).toString('hex'),
  MONGO_APP_PASSWORD: randomBytes(32).toString('hex'),
  NATS_PASSWORD: randomBytes(32).toString('hex'),
  HOOKLARDER_API_TOKEN: token,
  HOOKLARDER_VIEWER_TOKEN: viewerToken,
  HOOKLARDER_TEST_SECRET: secret,
  HOOKLARDER_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  HOOKLARDER_SOURCES: JSON.stringify({
    test: { provider: 'generic', secret, target: 'http://handler:3000/webhook', allowPrivate: true },
  }),
  INTAKE_HOST_PORT: '0',
  API_HOST_PORT: '0',
  WEB_HOST_PORT: '0',
};

function createProject(name) {
  function execute(args, input, encoding) {
    return execFileSync(docker, ['compose', '-p', name, '-f', 'compose.yaml', '-f', 'tests/compose.yaml', ...args],
      { env: environment, encoding, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
        timeout: 360_000, maxBuffer: 64 * 1024 * 1024 });
  }
  const compose = (...args) => execute(args, undefined, 'utf8').trim();
  const archive = (args, input) => execute(args, input, null);
  const address = (service, port) => {
    const binding = /^127\.0\.0\.1:(\d+)$/.exec(compose('port', service, port));
    if (!binding) throw new Error('Expected a loopback-bound test port');
    return 'http://127.0.0.1:' + binding[1];
  };
  return { compose, archive, address, down: () => compose('--profile', 'actors', 'down', '--volumes', '--remove-orphans') };
}

const primary = createProject(project);
export const { compose, archive, address } = primary;
export const restoreProject = () => createProject(project + '-restore');

export async function waitFor(check, description, timeout = 100_000, interval = 1000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch {
      // The service may still be restarting.
    }
    await delay(interval);
  }
  throw new Error('Timed out waiting for ' + description);
}

export function dockerInfo() {
  return execFileSync(docker, ['info', '--format', '{{json .NCPU}} {{json .MemTotal}} {{json .ServerVersion}}'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 30_000 }).trim();
}

export function cleanup() {
  primary.down();
  try {
    execFileSync(docker, ['image', 'rm', image], { stdio: 'ignore' });
  } catch {
    // The build may have failed before creating an image.
  }
}
