import {
  BadRequestException, ConflictException, Controller, Get, Headers, HttpCode, Inject, NotFoundException,
  Param, Post, Query, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { BaselineStore, BaselineUpdate } from '../../packages/storage/baselines.js';
import { assertNoBody, parseEventId } from './security.js';

export const BASELINES = Symbol('BaselineStore');
export type BaselinePort = Pick<BaselineStore, 'summaries' | 'getBaseline' | 'historySummaries' |
  'getObservation' | 'approve' | 'reset'>;

function baselineId(value: string): string {
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new BadRequestException('Invalid baseline identifier');
  return value.toLowerCase();
}

export function parseLimit(value: unknown): number {
  if (value === undefined) return 50;
  if (typeof value !== 'string' || !/^[1-9]\d{0,2}$/.test(value) || Number(value) > 100) {
    throw new BadRequestException('Limit must be between 1 and 100');
  }
  return Number(value);
}

function version(value: unknown): number {
  const match = typeof value === 'string' ? /^"([1-9]\d*)"$/.exec(value) : null;
  const result = Number(match?.[1]);
  if (!Number.isSafeInteger(result) || result < 1) throw new BadRequestException('If-Match must contain a baseline version');
  return result;
}

function updated(result: BaselineUpdate) {
  if (result.result === 'updated') return result.baseline;
  if (result.result === 'conflict') throw new ConflictException('Baseline changed; refresh and retry');
  throw new NotFoundException('Baseline or observation not found');
}

@Controller('api/baselines')
export class BaselineController {
  constructor(@Inject(BASELINES) private readonly store: BaselinePort) {}

  @Get()
  list(@Query('limit') count: unknown) {
    return this.store.summaries(parseLimit(count));
  }

  @Get(':id')
  async detail(@Param('id') id: string) {
    const baseline = await this.store.getBaseline(baselineId(id));
    if (!baseline) throw new NotFoundException('Baseline not found');
    return baseline;
  }

  @Get(':id/observations')
  history(@Param('id') id: string, @Query('limit') count: unknown) {
    return this.store.historySummaries(baselineId(id), parseLimit(count));
  }

  @Get(':id/observations/:eventId')
  async observation(@Param('id') id: string, @Param('eventId') event: string) {
    const observation = await this.store.getObservation(baselineId(id), parseEventId(event));
    if (!observation) throw new NotFoundException('Observation not found');
    return observation;
  }

  @Post(':id/approve/:eventId')
  @HttpCode(200)
  async approve(@Param('id') id: string, @Param('eventId') event: string, @Headers('if-match') tag: unknown,
    @Req() request: Request) {
    assertNoBody(request);
    return updated(await this.store.approve(baselineId(id), parseEventId(event), version(tag)));
  }

  @Post(':id/reset')
  @HttpCode(200)
  async reset(@Param('id') id: string, @Headers('if-match') tag: unknown, @Req() request: Request) {
    assertNoBody(request);
    return updated(await this.store.reset(baselineId(id), version(tag)));
  }
}
