import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import type { SourceConfig } from '../../packages/config/sources.js';
import { readEventBody } from '../../packages/storage/encryption.js';
import type { StoredEvent } from '../../packages/storage/events.js';

const excludedHeaders = new Set([
  'host', 'content-length', 'connection', 'keep-alive', 'transfer-encoding',
  'te', 'trailer', 'upgrade', 'expect', 'authorization', 'cookie',
  'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'forwarded', 'via', 'x-hooklarder-event-id', 'x-hooklarder-delivery-id',
]);

function publicAddress(address: string): boolean {
  const normalized = ipaddr.process(address);
  return normalized.range() === 'unicast' && normalized.toString() !== '168.63.129.16';
}

async function lookupWithDeadline(host: string): Promise<{ address: string }[]> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Destination lookup timed out')), 5000);
        timeout.unref();
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveHost(host: string, allowPrivate: boolean): Promise<string> {
  const addresses = isIP(host) ? [{ address: host }] : await lookupWithDeadline(host);
  if (!addresses.length || (!allowPrivate && addresses.some(({ address }) => !publicAddress(address)))) {
    throw new Error('Destination address is blocked');
  }
  return addresses[0]!.address;
}

function deliveryHeaders(event: StoredEvent, id: string, target: URL, length: number): string[] {
  const excluded = new Set(excludedHeaders);
  for (let index = 0; index < event.rawHeaders.length; index += 2) {
    if (event.rawHeaders[index]?.toLowerCase() === 'connection') {
      for (const token of (event.rawHeaders[index + 1] ?? '').split(',')) excluded.add(token.trim().toLowerCase());
    }
  }
  const headers: string[] = [];
  for (let index = 0; index < event.rawHeaders.length; index += 2) {
    const name = event.rawHeaders[index]!;
    const lower = name.toLowerCase();
    if (!excluded.has(lower) && !lower.startsWith('x-forwarded-')) {
      headers.push(name, event.rawHeaders[index + 1]!);
    }
  }
  return headers.concat([
    'Host', target.host, 'Content-Length', String(length),
    'X-HookLarder-Event-ID', event._id, 'X-HookLarder-Delivery-ID', id,
  ]);
}

export async function sendWebhook(source: SourceConfig, event: StoredEvent, id: string, key?: Buffer): Promise<number> {
  if (!source.target) throw new Error('Destination is missing');
  const target = new URL(source.target);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash) {
    throw new Error('Invalid destination URL');
  }
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const address = await resolveHost(host, source.allowPrivate ?? false);
  const body = readEventBody(event, key);
  const request = target.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise<number>((resolve, reject) => {
    const outgoing = request({
      hostname: address,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      ...(isIP(host) ? {} : { servername: host }),
      path: target.pathname + target.search,
      method: 'POST',
      headers: deliveryHeaders(event, id, target, body.length),
      agent: false,
      signal: AbortSignal.timeout(10_000),
    }, (response) => {
      resolve(response.statusCode ?? 0);
      response.destroy();
    });
    outgoing.once('error', reject);
    outgoing.end(body);
  });
}
