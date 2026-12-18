import { BadRequestException, ConflictException, Controller, Get, Headers, HttpCode, Inject, NotFoundException,
  Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { BulkStore, BulkStatus } from '../../packages/storage/bulk.js';
import { parseLimit } from './baselines.js';
import { parseEventFilters } from './search.js';
import { assertNoBody, parseEventId } from './security.js';

export const BULK = Symbol('BulkStore');
export type BulkPort = Pick<BulkStore, 'preview' | 'get' | 'list' | 'transition' | 'runSaved' | 'result'>;

@Controller('api/bulk-replays')
export class BulkController {
  constructor(@Inject(BULK) private readonly store: BulkPort) {}

  @Get()
  list(@Query('limit') count: unknown) {
    return this.store.list(parseLimit(count));
  }

  @Get(':id')
  async detail(@Param('id') id: string) {
    const job = await this.store.get(parseEventId(id));
    if (!job) throw new NotFoundException('Bulk replay not found');
    return job;
  }

  @Get(':id/result')
  async result(@Param('id') id: string) {
    const result = await this.store.result(parseEventId(id));
    if (!result) throw new NotFoundException('Bulk replay not found');
    return result;
  }

  @Post(':id/run')
  @HttpCode(202)
  async run(@Param('id') id: string, @Headers('idempotency-key') key: unknown, @Req() request: Request) {
    assertNoBody(request);
    if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) {
      throw new BadRequestException('A valid idempotency key is required');
    }
    const job = await this.store.runSaved(parseEventId(id), key);
    if (!job) throw new NotFoundException('Saved set not found');
    return job;
  }

  @Post('preview')
  async preview(@Query() query: Record<string, unknown>, @Req() request: Request) {
    assertNoBody(request);
    const { rate = '5', ...filters } = query;
    if (typeof rate !== 'string' || !/^(?:[1-9]|10)$/.test(rate) ||
        filters.cursor !== undefined || filters.limit !== undefined) {
      throw new BadRequestException('Provide a rate between 1 and 10 and unpaginated search filters');
    }
    try {
      return await this.store.preview(parseEventFilters(filters), Number(rate));
    } catch (error) {
      if (error instanceof RangeError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  @Post(':id/start')
  @HttpCode(200)
  start(@Param('id') id: string, @Req() request: Request) {
    assertNoBody(request);
    return this.transition(id, 'preview', 'running');
  }

  @Post(':id/pause')
  @HttpCode(200)
  pause(@Param('id') id: string, @Req() request: Request) {
    assertNoBody(request);
    return this.transition(id, 'running', 'paused');
  }

  @Post(':id/resume')
  @HttpCode(200)
  resume(@Param('id') id: string, @Req() request: Request) {
    assertNoBody(request);
    return this.transition(id, 'paused', 'running');
  }

  private async transition(id: string, from: BulkStatus, to: BulkStatus) {
    const jobId = parseEventId(id);
    const result = await this.store.transition(jobId, from, to);
    if (result) return result;
    if (!await this.store.get(jobId)) throw new NotFoundException('Bulk replay not found');
    throw new ConflictException('Bulk replay state has changed');
  }
}
