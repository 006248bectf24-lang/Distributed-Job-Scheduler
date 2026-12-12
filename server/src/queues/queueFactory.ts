import {
  CoordinationBackend,
  FairQueueService,
  InMemoryBackend,
  RedisBackend,
} from '@djs/shared';
import { env } from '../config/env.js';

export function createQueueBackend(useMemory = env.useMemoryQueue): CoordinationBackend {
  if (useMemory) {
    return new InMemoryBackend();
  }
  return new RedisBackend(env.redisUrl);
}

export function createFairQueue(
  backend: CoordinationBackend,
  defaultTenantCap = env.defaultTenantConcurrencyCap,
): FairQueueService {
  return new FairQueueService(backend, defaultTenantCap);
}
