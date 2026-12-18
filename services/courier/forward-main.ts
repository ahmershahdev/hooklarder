import { parseArgs } from 'node:util';
import { ApiClient } from '../../packages/config/api-client.js';
import { parsePort } from '../../packages/config/port.js';
import { forwardEvents } from './forward.js';

const keys = ['source', 'type', 'status', 'from', 'to', 'field', 'value', 'cursor'] as const;
try {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' }, port: { type: 'string' }, path: { type: 'string' },
      event: { type: 'string' }, limit: { type: 'string' },
      source: { type: 'string' }, type: { type: 'string' }, status: { type: 'string' },
      from: { type: 'string' }, to: { type: 'string' }, field: { type: 'string' },
      value: { type: 'string' }, cursor: { type: 'string' },
    },
  });
  if (values.help) {
    console.log('Usage: npm run forward -- --port <1-65535> [--path /hook] [--event <id> | --source <name>] [--limit <1-500>]\n' +
      'Filters: --source --type --status --from --to --field --value --cursor\n' +
      'Environment: HOOKLARDER_API_URL and HOOKLARDER_API_TOKEN');
  } else {
    const filters = new URLSearchParams();
    for (const key of keys) {
      const value = values[key];
      if (value !== undefined) filters.set(key, value);
    }
    if (values.event && filters.size) throw new Error('Choose an event ID or search filters');
    if (values.limit !== undefined && !/^\d+$/.test(values.limit)) throw new Error('Limit must be an integer');
    const client = new ApiClient(process.env.HOOKLARDER_API_URL, process.env.HOOKLARDER_API_TOKEN);
    const summary = await forwardEvents(client, {
      port: parsePort(values.port, 0), path: values.path ?? '/', limit: Number(values.limit ?? 100),
      ...(values.event ? { eventId: values.event } : {}), filters,
    }, (result) => console.log(result.id, result.statusCode ?? result.error));
    console.log('Delivered:', summary.delivered, 'Failed:', summary.failed);
    if (summary.nextCursor) console.log('Resume with --cursor', summary.nextCursor);
    if (summary.failed) process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Forward command failed');
  process.exitCode = 1;
}
