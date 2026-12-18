import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { ApiClient } from '../../packages/config/api-client.js';
import { replaySavedSet, replaySucceeded } from './replay-set.js';

try {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean' }, 'saved-set': { type: 'string' }, 'run-key': { type: 'string' },
    'timeout-seconds': { type: 'string' }, 'poll-seconds': { type: 'string' },
  } });
  if (values.help) {
    console.log('Usage: npm run replay:set -- --saved-set <id> [--run-key <key>] [--timeout-seconds 1800] [--poll-seconds 2]');
  } else {
    const savedSet = values['saved-set'];
    const runKey = values['run-key'] ?? randomUUID();
    const timeout = Number(values['timeout-seconds'] ?? 1800);
    const poll = Number(values['poll-seconds'] ?? 2);
    if (!savedSet || !/^[a-zA-Z0-9_-]{1,128}$/.test(runKey) || !Number.isInteger(timeout) || timeout < 1 || timeout > 3600 ||
        !Number.isInteger(poll) || poll < 1 || poll > 30) throw new Error('Invalid saved set, run key or timeout');
    const api = new ApiClient(process.env.HOOKLARDER_API_URL, process.env.HOOKLARDER_API_TOKEN);
    const result = await replaySavedSet(api, savedSet, runKey, timeout * 1000, poll * 1000,
      (run) => console.log('Replay run:', run.id, 'Events:', run.total));
    console.log('Delivered:', result.delivered, 'Dead:', result.dead, 'Skipped:', result.skipped, 'Handler errors:', result.handlerErrors);
    if (!replaySucceeded(result)) {
      console.error('Replay set failed');
      process.exitCode = 1;
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Replay set failed');
  process.exitCode = 1;
}
