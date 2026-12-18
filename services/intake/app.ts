import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException, Controller, Inject, Module, Param, Post, Req,
  ServiceUnavailableException, type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express, { type Request } from 'express';
import { Binary } from 'mongodb';
import type { EventStore } from '../../packages/storage/events.js';

const STORE = Symbol('EventStore');
export const MAX_BODY_BYTES = 1024 * 1024;

@Controller('hooks')
class IntakeController {
  constructor(@Inject(STORE) private readonly store: EventStore) {}

  @Post(':source')
  async receive(@Param('source') source: string, @Req() request: Request) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(source)) {
      throw new BadRequestException('Invalid source');
    }
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const id = randomUUID();

    try {
      await this.store.insert({
        _id: id,
        source,
        receivedAt: new Date(),
        rawHeaders: request.rawHeaders,
        body: new Binary(body),
      });
    } catch {
      throw new ServiceUnavailableException('Event storage unavailable');
    }
    return { id };
  }
}

export async function createIntake(store: EventStore): Promise<INestApplication> {
  @Module({
    controllers: [IntakeController],
    providers: [{ provide: STORE, useValue: store }],
  })
  class IntakeModule {}

  const app = await NestFactory.create(IntakeModule, { bodyParser: false, logger: false });
  const http = app.getHttpAdapter().getInstance() as express.Application;
  http.disable('x-powered-by');
  app.use(express.raw({ type: () => true, limit: MAX_BODY_BYTES, inflate: false }));
  return app;
}
