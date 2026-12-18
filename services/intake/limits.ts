import type { Request, RequestHandler } from 'express';

export interface IntakeLimits {
  requestsPerMinute: number;
  concurrent: number;
}

export class IntakeGate {
  private readonly counts = new Map<string, number>();
  private readonly admissions = new WeakMap<Request, () => void>();
  private resetAt = Date.now() + 60_000;
  private total = 0;
  private active = 0;

  constructor(private readonly limits: IntakeLimits) {
    if (!Number.isSafeInteger(limits.requestsPerMinute) || limits.requestsPerMinute < 1 ||
        limits.requestsPerMinute > 1_000_000 || !Number.isSafeInteger(limits.concurrent) ||
        limits.concurrent < 1 || limits.concurrent > 1000) throw new Error('Invalid intake limits');
  }

  readonly admit: RequestHandler = (request, response, next) => {
    response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    const now = Date.now();
    if (now >= this.resetAt) {
      this.counts.clear();
      this.total = 0;
      this.resetAt = now + 60_000;
    }
    const ip = request.socket.remoteAddress ?? 'unknown';
    const count = this.counts.get(ip) ?? 0;
    if (count >= this.limits.requestsPerMinute || this.total >= this.limits.requestsPerMinute * 4 ||
        (!this.counts.has(ip) && this.counts.size >= 10_000)) {
      response.set({ 'Retry-After': String(Math.ceil((this.resetAt - now) / 1000)), Connection: 'close' });
      response.status(429).json({ message: 'Too many requests' });
      return;
    }
    this.counts.set(ip, count + 1);
    this.total++;
    if (this.active >= this.limits.concurrent) {
      response.set({ 'Retry-After': '1', Connection: 'close' }).status(503).json({ message: 'Intake busy' });
      return;
    }
    this.active++;
    this.admissions.set(request, () => { this.active--; });
    response.once('close', () => this.claim(request)?.());
    next();
  };

  claim(request: Request): (() => void) | undefined {
    const release = this.admissions.get(request);
    this.admissions.delete(request);
    return release;
  }
}
