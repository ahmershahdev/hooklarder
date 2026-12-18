import 'reflect-metadata';
import {
  BadRequestException, Controller, Get, Query, Headers, HttpCode, Inject, Module, NotFoundException,
  Param, Post, Req, ServiceUnavailableException, type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Application, Request } from 'express';
import type { DeliveryStore } from '../../packages/storage/deliveries.js';
import { apiSecurity, assertNoBody, parseEventId } from './security.js';
import { BASELINES, BaselineController, parseLimit, type BaselinePort } from './baselines.js';

import { BULK, BulkController, type BulkPort } from './bulk.js';
import { SEARCH, SearchController, type SearchPort } from './search.js';
import type { MongoEventStore } from '../../packages/storage/events.js';
import type { AlertStore } from '../../packages/storage/alerts.js';

const STORE = Symbol('DeliveryStore');
const ALERTS = Symbol('AlertStore');
const DUPLICATES = Symbol('Duplicates');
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

@Controller('api/alerts')
class AlertController {
  constructor(@Inject(ALERTS) private readonly store: Pick<AlertStore, 'list'>) {}

  @Get()
  list(@Query('limit') count: unknown) {
    return this.store.list(parseLimit(count));
  }
}

@Controller('api/duplicates')
class DuplicateController {
  constructor(@Inject(DUPLICATES) private readonly store: Pick<MongoEventStore, 'listDuplicates'>) {}

  @Get()
  list(@Query('limit') count: unknown) {
    return this.store.listDuplicates(parseLimit(count));
  }
}

export async function createApi(store: ReplayStore, token: string, requestsPerMinute = 120,
  baselines?: BaselinePort, alerts?: Pick<AlertStore, 'list'>, search?: SearchPort, bulk?: BulkPort, duplicates?: Pick<MongoEventStore, 'listDuplicates'>, viewerToken?: string): Promise<INestApplication> {
  const security = apiSecurity(token, requestsPerMinute, viewerToken);

  @Module({
    controllers: [ReplayController, ...(baselines ? [BaselineController] : []), ...(alerts ? [AlertController] : []),
      ...(search ? [SearchController] : []), ...(bulk ? [BulkController] : []), ...(duplicates ? [DuplicateController] : [])],
    providers: [{ provide: STORE, useValue: store }, ...(baselines ? [{ provide: BASELINES, useValue: baselines }] : []),
      ...(alerts ? [{ provide: ALERTS, useValue: alerts }] : []), ...(search ? [{ provide: SEARCH, useValue: search }] : []),
      ...(bulk ? [{ provide: BULK, useValue: bulk }] : []),
      ...(duplicates ? [{ provide: DUPLICATES, useValue: duplicates }] : [])],
  })
  class ApiModule {}

  const app = await NestFactory.create(ApiModule, { bodyParser: false, logger: false });
  (app.getHttpAdapter().getInstance() as Application).disable('x-powered-by');
  app.use(security);
  return app;
}
