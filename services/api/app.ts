import 'reflect-metadata';
import {
  BadRequestException, Controller, Headers, HttpCode, Inject, Module, NotFoundException,
  Param, Post, Req, ServiceUnavailableException, type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Application, Request } from 'express';
import type { DeliveryStore } from '../../packages/storage/deliveries.js';
import { apiSecurity } from './security.js';

const STORE = Symbol('DeliveryStore');
type ReplayStore = Pick<DeliveryStore, 'replay'>;

@Controller('api/events')
class ReplayController {
  constructor(@Inject(STORE) private readonly store: ReplayStore) {}

  @Post(':id/replay')
  @HttpCode(202)
  async replay(@Param('id') eventId: string, @Headers('idempotency-key') key: string | undefined,
    @Req() request: Request) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId)) {
      throw new BadRequestException('Invalid event identifier');
    }
    if (key !== undefined && (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(key))) {
      throw new BadRequestException('Invalid idempotency key');
    }
    if (request.headers['transfer-encoding'] || Number(request.headers['content-length'] ?? 0) !== 0) {
      throw new BadRequestException('Replay does not accept a request body');
    }

    let id: string | null;
    try {
      id = await this.store.replay(eventId.toLowerCase(), key);
    } catch {
      throw new ServiceUnavailableException('Delivery storage unavailable');
    }
    if (!id) throw new NotFoundException('Event not found');
    return { id, eventId: eventId.toLowerCase() };
  }
}

export async function createApi(store: ReplayStore, token: string, requestsPerMinute = 120): Promise<INestApplication> {
  const security = apiSecurity(token, requestsPerMinute);

  @Module({
    controllers: [ReplayController],
    providers: [{ provide: STORE, useValue: store }],
  })
  class ApiModule {}

  const app = await NestFactory.create(ApiModule, { bodyParser: false, logger: false });
  (app.getHttpAdapter().getInstance() as Application).disable('x-powered-by');
  app.use(security);
  return app;
}
