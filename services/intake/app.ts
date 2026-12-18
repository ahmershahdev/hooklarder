import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException, Controller, Inject, Module, NotFoundException, Param, Post, Req,
  ServiceUnavailableException, UnauthorizedException, type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express, { type Request } from 'express';
import { Binary } from 'mongodb';
import type { SourceConfig } from '../../packages/config/sources.js';
import { dedupKey } from '../../packages/storage/dedup.js';
import { verifySignature } from './signatures.js';
import type { EventStore } from '../../packages/storage/events.js';

const STORE = Symbol('EventStore');
const SOURCES = Symbol('Sources');
export const MAX_BODY_BYTES = 1024 * 1024;

@Controller('hooks')
class IntakeController {
  constructor(
    @Inject(STORE) private readonly store: EventStore,
    @Inject(SOURCES) private readonly sources: ReadonlyMap<string, SourceConfig>,
  ) {}

  @Post(':source')
  async receive(@Param('source') source: string, @Req() request: Request) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(source)) {
      throw new BadRequestException('Invalid source');
    }
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const config = this.sources.get(source);
    if (!config) throw new NotFoundException('Source not found');
    if (!verifySignature(config, body, request.rawHeaders)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    const id = randomUUID();

    try {
      const event = {
        _id: id,
        source,
        receivedAt: new Date(),
        rawHeaders: request.rawHeaders,
        body: new Binary(body),
      };
      return await this.store.insert(event, dedupKey(event, config)) ?? { id };
    } catch {
      throw new ServiceUnavailableException('Event storage unavailable');
    }
  }
}

export async function createIntake(store: EventStore, sources: ReadonlyMap<string, SourceConfig>): Promise<INestApplication> {
  @Module({
    controllers: [IntakeController],
    providers: [{ provide: STORE, useValue: store }, { provide: SOURCES, useValue: sources }],
  })
  class IntakeModule {}

  const app = await NestFactory.create(IntakeModule, { bodyParser: false, logger: false });
  const http = app.getHttpAdapter().getInstance() as express.Application;
  http.disable('x-powered-by');
  app.use(express.raw({ type: () => true, limit: MAX_BODY_BYTES, inflate: false }));
  return app;
}
