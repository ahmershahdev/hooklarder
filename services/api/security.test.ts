import { afterEach, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { apiSecurity, assertNoBody } from './security.js';

const token = 'a'.repeat(32);
const viewer = 'b'.repeat(32);

afterEach(() => vi.useRealTimers());

function requestFixture(address?: string, method = 'GET', authorization = `Bearer ${token}`) {
  const request = { socket: { remoteAddress: address }, method, get: () => authorization } as unknown as Request;
  const response = { set: vi.fn(), setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  return { request, response, next };
}

it('rejects invalid operator and duplicate or invalid viewer credentials', () => {
  expect(() => apiSecurity('short')).toThrow('HOOKLARDER_API_TOKEN');
  expect(() => apiSecurity(token, 120, token)).toThrow('distinct');
  expect(() => apiSecurity(token, 120, 'short')).toThrow('distinct');
});

it('enforces rate limits for unknown addresses and resets the window', () => {
  vi.useFakeTimers();
  const middleware = apiSecurity(token, 1);
  const first = requestFixture();
  middleware(first.request, first.response as unknown as Response, first.next);
  expect(first.next).toHaveBeenCalledOnce();
  const second = requestFixture();
  middleware(second.request, second.response as unknown as Response, second.next);
  expect(second.response.status).toHaveBeenCalledWith(429);
  expect(second.next).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  const third = requestFixture();
  middleware(third.request, third.response as unknown as Response, third.next);
  expect(third.next).toHaveBeenCalledOnce();
});

it('permits viewer HEAD requests without granting mutation access', () => {
  const middleware = apiSecurity(token, 120, viewer);
  const head = requestFixture('127.0.0.1', 'HEAD', `Bearer ${viewer}`);
  middleware(head.request, head.response as unknown as Response, head.next);
  expect(head.response.setHeader).toHaveBeenCalledWith('X-HookLarder-Role', 'viewer');
  const post = requestFixture('127.0.0.1', 'POST', `Bearer ${viewer}`);
  middleware(post.request, post.response as unknown as Response, post.next);
  expect(post.response.status).toHaveBeenCalledWith(403);
});

it.each([{ 'content-length': '1' }, { 'transfer-encoding': 'chunked' }])('rejects unexpected request bodies', (headers) => {
  expect(() => assertNoBody({ headers } as unknown as Request)).toThrow('does not accept a body');
});

it('accepts a request with no body headers', () => {
  expect(() => assertNoBody({ headers: {} } as Request)).not.toThrow();
});
