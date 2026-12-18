import { BadRequestException, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { decodeCursor, parsePointer, type EventFilters, type EventSearch, type Scalar } from '../../packages/storage/search.js';
import type { DeliveryStatus } from '../../packages/storage/deliveries.js';
import { assertNoBody, parseEventId } from './security.js';
import { parseLimit } from './baselines.js';

export const SEARCH = Symbol('EventSearch');
export type SearchPort = Pick<EventSearch, 'list' | 'detail' | 'exportEvent'>;

const keys = new Set(['source', 'type', 'from', 'to', 'status', 'field', 'value', 'cursor', 'limit']);
const statuses = new Set<DeliveryStatus>(['queued', 'delivering', 'retrying', 'delivered', 'dead']);

function scalar(value: string): Scalar {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return value; }
  if (parsed === null || typeof parsed === 'string' || typeof parsed === 'boolean' ||
      (typeof parsed === 'number' && Number.isFinite(parsed))) return parsed;
  throw new Error('Payload field values must be JSON scalars');
}

function date(value: string): Date {
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw new Error('Invalid date');
  return result;
}

export function parseEventFilters(query: Record<string, unknown>): EventFilters {
  for (const [name, value] of Object.entries(query)) {
    if (!keys.has(name) || typeof value !== 'string' || value.length > 2048) {
      throw new BadRequestException('Invalid search parameter');
    }
  }
  const values = query as Record<string, string | undefined>;
  const filters: EventFilters = {};
  try {
    if (values.source !== undefined) {
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(values.source)) throw new Error('Invalid source');
      filters.source = values.source;
    }
    if (values.type !== undefined) {
      if (!/^[\p{L}\p{N}_.:/-]{1,128}$/u.test(values.type)) throw new Error('Invalid event type');
      filters.eventType = values.type;
    }
    if (values.from !== undefined) filters.from = date(values.from);
    if (values.to !== undefined) filters.to = date(values.to);
    if (filters.from && filters.to && filters.from > filters.to) throw new Error('Invalid time range');
    if (values.status !== undefined) {
      if (!statuses.has(values.status as DeliveryStatus)) throw new Error('Invalid status');
      filters.status = values.status as DeliveryStatus;
    }
    if (values.field !== undefined || values.value !== undefined) {
      if (values.field === undefined || values.value === undefined) throw new Error('Provide both field and value');
      filters.field = parsePointer(values.field);
      filters.value = scalar(values.value);
    }
    if (values.cursor !== undefined) filters.cursor = decodeCursor(values.cursor);
  } catch {
    throw new BadRequestException('Invalid search filter');
  }
  return filters;
}

@Controller('api/events')
export class SearchController {
  constructor(@Inject(SEARCH) private readonly search: SearchPort) {}

  @Post(':id/export')
  @HttpCode(200)
  async exportEvent(@Param('id') id: string, @Req() request: Request) {
    assertNoBody(request);
    const event = await this.search.exportEvent(parseEventId(id));
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  @Get(':id')
  async detail(@Param('id') id: string) {
    const event = await this.search.detail(parseEventId(id));
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  @Get()
  list(@Query() query: Record<string, unknown>) {
    return this.search.list(parseEventFilters(query), parseLimit(query.limit));
  }
}
