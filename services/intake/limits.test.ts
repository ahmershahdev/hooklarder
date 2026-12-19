import { afterEach, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { IntakeGate } from './limits.js';

afterEach(() => vi.useRealTimers());

function fixture(address?: string) {
  const request = { socket: { remoteAddress: address } } as unknown as Request;
  const response = { set: vi.fn().mockReturnThis(), once: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  return { request, response, next };
}

it.each([{ requestsPerMinute: 0, concurrent: 1 }, { requestsPerMinute: 1_000_001, concurrent: 1 },
  { requestsPerMinute: 1, concurrent: 0 }, { requestsPerMinute: 1, concurrent: 1001 },
  { requestsPerMinute: 1.5, concurrent: 1 }, { requestsPerMinute: 1, concurrent: NaN }])('rejects invalid intake settings', (limits) => {
  expect(() => new IntakeGate(limits)).toThrow('Invalid intake limits');
});

it('resets the anonymous peer limit and releases a claimed admission once', () => {
  vi.useFakeTimers();
  const gate = new IntakeGate({ requestsPerMinute: 1, concurrent: 1 });
  const first = fixture();
  gate.admit(first.request, first.response as unknown as Response, first.next);
  expect(first.next).toHaveBeenCalledOnce();
  const release = gate.claim(first.request);
  expect(release).toBeTypeOf('function');
  release?.();
  expect(gate.claim(first.request)).toBeUndefined();
  const second = fixture();
  gate.admit(second.request, second.response as unknown as Response, second.next);
  expect(second.response.status).toHaveBeenCalledWith(429);
  vi.advanceTimersByTime(60_000);
  const third = fixture();
  gate.admit(third.request, third.response as unknown as Response, third.next);
  expect(third.next).toHaveBeenCalledOnce();
});

it('bounds the aggregate rate across all peers', () => {
  const gate = new IntakeGate({ requestsPerMinute: 1, concurrent: 5 });
  for (let index = 0; index < 4; index++) {
    const peer = fixture(`192.0.2.${index}`);
    gate.admit(peer.request, peer.response as unknown as Response, peer.next);
    expect(peer.next).toHaveBeenCalledOnce();
  }
  const rejected = fixture('192.0.2.4');
  gate.admit(rejected.request, rejected.response as unknown as Response, rejected.next);
  expect(rejected.response.status).toHaveBeenCalledWith(429);
});
