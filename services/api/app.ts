import 'reflect-metadata';
import {
  BadRequestException, Controller, Headers, HttpCode, Inject, Module, NotFoundException,
  Param, Post, Req, ServiceUnavailableException, type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Application, Request } from 'express';
import type { DeliveryStore } from '../../packages/storage/deliveries.js';
import { apiSecurity, assertNoBody, parseEventId } from './security.js';
import { BASELINES, BaselineController, type BaselinePort } from './baselines.js';

const STORE = Symbol('DeliveryStore');
type ReplayStore = Pick<DeliveryStore, 'replay'>;

@Controller('api/events')
class ReplayController {
  constructor(@Inject(STORE) private readonly store: ReplayStore) {}

  @Post(':id/replay')
  @HttpCode(202)
  async replay(@Param('id') eventId: string, @Headers('idempotency-key') key: string | undefined,
    @Req() request: Request) {
    const normalizedId = parseEventId(eventId);
    if (key !== undefined && (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(key))) {
      throw new BadRequestException('Invalid idempotency key');
    }
    assertNoBody(request);

    let id: string | null;
    try {
      id = await this.store.replay(normalizedId, key);
    } catch {
      throw new ServiceUnavailableException('Delivery storage unavailable');
    }
    if (!id) throw new NotFoundException('Event not found');
    return { id, eventId: normalizedId };
  }
}

export async function createApi(store: ReplayStore, token: string, requestsPerMinute = 120,
  baselines?: BaselinePort): Promise<INestApplication> {
  const security = apiSecurity(token, requestsPerMinute);

  @Module({
    controllers: [ReplayController, ...(baselines ? [BaselineController] : [])],
    providers: [{ provide: STORE, useValue: store }, ...(baselines ? [{ provide: BASELINES, useValue: baselines }] : [])],
  })
  class ApiModule {}

  const app = await NestFactory.create(ApiModule, { bodyParser: false, logger: false });
  (app.getHttpAdapter().getInstance() as Application).disable('x-powered-by');
  app.use(security);
  return app;
}
