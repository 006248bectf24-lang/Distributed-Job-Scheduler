import { Redis } from 'ioredis';

export interface PubSubSubscription {
  unsubscribe: () => Promise<void>;
}

/**
 * Minimal queue/coordination backend contract shared by RedisBackend (production)
 * and InMemoryBackend (unit/integration tests and standalone local mode).
 */
export interface CoordinationBackend {
  kind: 'redis' | 'memory';
  setNxPx(key: string, value: string, ttlMs: number): Promise<boolean>;
  renewLock(key: string, value: string, ttlMs: number): Promise<boolean>;
  releaseLock(key: string, value: string): Promise<boolean>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  del(key: string): Promise<void>;
  keys(pattern: string): Promise<string[]>;
  rpush(key: string, value: string): Promise<number>;
  lpop(key: string): Promise<string | null>;
  llen(key: string): Promise<number>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  lrem(key: string, count: number, value: string): Promise<number>;
  sadd(key: string, member: string): Promise<number>;
  srem(key: string, member: string): Promise<number>;
  smembers(key: string): Promise<string[]>;
  zadd(key: string, score: number, member: string): Promise<number>;
  zpopDue(key: string, maxScore: number, limit?: number): Promise<string[]>;
  zcard(key: string): Promise<number>;
  incrWithCap(key: string, cap: number, ttlMs: number): Promise<boolean>;
  decrFloorZero(key: string): Promise<number>;
  slidingWindowIncrement(key: string, windowMs: number, limit: number): Promise<{ allowed: boolean; count: number }>;
  publish(channel: string, message: string): Promise<void>;
  subscribe(channel: string, handler: (message: string) => void): Promise<PubSubSubscription>;
  serverTimeMs(): Promise<number>;
  close(): Promise<void>;
}

const LUA_RENEW_LOCK = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
else
  return 0
end
`;

const LUA_RELEASE_LOCK = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

const LUA_INCR_WITH_CAP = `
local current = tonumber(redis.call("GET", KEYS[1]) or "0")
local cap = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
if current >= cap then
  return 0
end
local nextVal = redis.call("INCR", KEYS[1])
redis.call("PEXPIRE", KEYS[1], ttl)
return 1
`;

const LUA_DECR_FLOOR_ZERO = `
local current = tonumber(redis.call("GET", KEYS[1]) or "0")
if current <= 0 then
  redis.call("SET", KEYS[1], "0")
  return 0
end
return redis.call("DECR", KEYS[1])
`;

const LUA_ZPOP_DUE = `
local members = redis.call("ZRANGEBYSCORE", KEYS[1], "-inf", ARGV[1], "LIMIT", 0, ARGV[2])
if #members > 0 then
  redis.call("ZREM", KEYS[1], unpack(members))
end
return members
`;

/**
 * Production Redis coordination backend powered by ioredis + atomic Lua scripts.
 */
export class RedisBackend implements CoordinationBackend {
  public readonly kind = 'redis' as const;
  private readonly client: Redis;
  private readonly subClient: Redis;
  private readonly handlers = new Map<string, Set<(msg: string) => void>>();
  private subInitialized = false;

  constructor(redisUrl: string) {
    this.client = new Redis(redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: true });
    this.subClient = new Redis(redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: true });
  }

  private ensureSubscriber(): void {
    if (this.subInitialized) return;
    this.subInitialized = true;
    this.subClient.on('message', (channel: string, message: string) => {
      const set = this.handlers.get(channel);
      if (!set) return;
      for (const fn of set) {
        fn(message);
      }
    });
  }

  async setNxPx(key: string, value: string, ttlMs: number): Promise<boolean> {
    const res = await this.client.set(key, value, 'PX', ttlMs, 'NX');
    return res === 'OK';
  }

  async renewLock(key: string, value: string, ttlMs: number): Promise<boolean> {
    const res = await this.client.eval(LUA_RENEW_LOCK, 1, key, value, ttlMs);
    return Number(res) === 1;
  }

  async releaseLock(key: string, value: string): Promise<boolean> {
    const res = await this.client.eval(LUA_RELEASE_LOCK, 1, key, value);
    return Number(res) === 1;
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    if (ttlMs && ttlMs > 0) {
      await this.client.set(key, value, 'PX', ttlMs);
    } else {
      await this.client.set(key, value);
    }
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }

  async keys(pattern: string): Promise<string[]> {
    return this.client.keys(pattern);
  }

  async rpush(key: string, value: string): Promise<number> {
    return this.client.rpush(key, value);
  }

  async lpop(key: string): Promise<string | null> {
    return this.client.lpop(key);
  }

  async llen(key: string): Promise<number> {
    return this.client.llen(key);
  }

  async lrange(key: string, start: number, stop: number): Promise<string[]> {
    return this.client.lrange(key, start, stop);
  }

  async lrem(key: string, count: number, value: string): Promise<number> {
    return this.client.lrem(key, count, value);
  }

  async sadd(key: string, member: string): Promise<number> {
    return this.client.sadd(key, member);
  }

  async srem(key: string, member: string): Promise<number> {
    return this.client.srem(key, member);
  }

  async smembers(key: string): Promise<string[]> {
    return this.client.smembers(key);
  }

  async zadd(key: string, score: number, member: string): Promise<number> {
    return this.client.zadd(key, score, member);
  }

  async zpopDue(key: string, maxScore: number, limit = 50): Promise<string[]> {
    const res = await this.client.eval(LUA_ZPOP_DUE, 1, key, maxScore, limit);
    return Array.isArray(res) ? res.map(String) : [];
  }

  async zcard(key: string): Promise<number> {
    return this.client.zcard(key);
  }

  async incrWithCap(key: string, cap: number, ttlMs: number): Promise<boolean> {
    const res = await this.client.eval(LUA_INCR_WITH_CAP, 1, key, cap, ttlMs);
    return Number(res) === 1;
  }

  async decrFloorZero(key: string): Promise<number> {
    const res = await this.client.eval(LUA_DECR_FLOOR_ZERO, 1, key);
    return Number(res);
  }

  async slidingWindowIncrement(
    key: string,
    windowMs: number,
    limit: number,
  ): Promise<{ allowed: boolean; count: number }> {
    const now = Date.now();
    const member = `${now}-${Math.random().toString(36).slice(2, 10)}`;
    const minScore = now - windowMs;
    const multi = this.client.multi();
    multi.zremrangebyscore(key, '-inf', minScore);
    multi.zadd(key, now, member);
    multi.zcard(key);
    multi.pexpire(key, windowMs);
    const results = await multi.exec();
    const count = Number(results?.[2]?.[1] ?? 0);
    return { allowed: count <= limit, count };
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.client.publish(channel, message);
  }

  async subscribe(channel: string, handler: (message: string) => void): Promise<PubSubSubscription> {
    this.ensureSubscriber();
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      await this.subClient.subscribe(channel);
    }
    set.add(handler);

    return {
      unsubscribe: async () => {
        const current = this.handlers.get(channel);
        if (!current) return;
        current.delete(handler);
        if (current.size === 0) {
          this.handlers.delete(channel);
          await this.subClient.unsubscribe(channel);
        }
      },
    };
  }

  async serverTimeMs(): Promise<number> {
    const [sec, micro] = await this.client.time();
    return Number(sec) * 1_000 + Math.floor(Number(micro) / 1_000);
  }

  async close(): Promise<void> {
    await Promise.all([this.client.quit(), this.subClient.quit()]);
  }
}

/**
 * Deterministic in-memory backend implementing the exact CoordinationBackend contract
 * for unit/integration tests and zero-dependency local runs.
 */
export class InMemoryBackend implements CoordinationBackend {
  public readonly kind = 'memory' as const;
  private readonly kv = new Map<string, { value: string; expiresAt?: number }>();
  private readonly lists = new Map<string, string[]>();
  private readonly sets = new Map<string, Set<string>>();
  private readonly zsets = new Map<string, Array<{ score: number; member: string }>>();
  private readonly pubsub = new Map<string, Set<(msg: string) => void>>();

  private isExpired(key: string): boolean {
    const entry = this.kv.get(key);
    if (!entry) return true;
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      this.kv.delete(key);
      return true;
    }
    return false;
  }

  async setNxPx(key: string, value: string, ttlMs: number): Promise<boolean> {
    if (!this.isExpired(key)) return false;
    this.kv.set(key, { value, expiresAt: Date.now() + ttlMs });
    return true;
  }

  async renewLock(key: string, value: string, ttlMs: number): Promise<boolean> {
    if (this.isExpired(key)) return false;
    const entry = this.kv.get(key);
    if (!entry || entry.value !== value) return false;
    entry.expiresAt = Date.now() + ttlMs;
    return true;
  }

  async releaseLock(key: string, value: string): Promise<boolean> {
    if (this.isExpired(key)) return false;
    const entry = this.kv.get(key);
    if (!entry || entry.value !== value) return false;
    this.kv.delete(key);
    return true;
  }

  async get(key: string): Promise<string | null> {
    if (this.isExpired(key)) return null;
    return this.kv.get(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    this.kv.set(key, {
      value,
      expiresAt: ttlMs && ttlMs > 0 ? Date.now() + ttlMs : undefined,
    });
  }

  async del(key: string): Promise<void> {
    this.kv.delete(key);
  }

  async keys(pattern: string): Promise<string[]> {
    const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
    const all = new Set<string>([
      ...this.kv.keys(),
      ...this.lists.keys(),
      ...this.sets.keys(),
      ...this.zsets.keys(),
    ]);
    return [...all].filter((k) => regex.test(k) && (!this.kv.has(k) || !this.isExpired(k)));
  }

  async rpush(key: string, value: string): Promise<number> {
    const arr = this.lists.get(key) ?? [];
    arr.push(value);
    this.lists.set(key, arr);
    return arr.length;
  }

  async lpop(key: string): Promise<string | null> {
    const arr = this.lists.get(key);
    if (!arr || arr.length === 0) return null;
    return arr.shift() ?? null;
  }

  async llen(key: string): Promise<number> {
    return this.lists.get(key)?.length ?? 0;
  }

  async lrange(key: string, start: number, stop: number): Promise<string[]> {
    const arr = this.lists.get(key) ?? [];
    const end = stop < 0 ? arr.length + stop + 1 : stop + 1;
    return arr.slice(start, end);
  }

  async lrem(key: string, count: number, value: string): Promise<number> {
    const arr = this.lists.get(key);
    if (!arr) return 0;
    let removed = 0;
    const filtered = arr.filter((item) => {
      if (item === value && (count === 0 || removed < Math.abs(count))) {
        removed++;
        return false;
      }
      return true;
    });
    this.lists.set(key, filtered);
    return removed;
  }

  async sadd(key: string, member: string): Promise<number> {
    const set = this.sets.get(key) ?? new Set<string>();
    const before = set.size;
    set.add(member);
    this.sets.set(key, set);
    return set.size - before;
  }

  async srem(key: string, member: string): Promise<number> {
    const set = this.sets.get(key);
    if (!set) return 0;
    return set.delete(member) ? 1 : 0;
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this.sets.get(key) ?? [])];
  }

  async zadd(key: string, score: number, member: string): Promise<number> {
    const zset = this.zsets.get(key) ?? [];
    const existingIdx = zset.findIndex((i) => i.member === member);
    if (existingIdx >= 0) {
      zset[existingIdx].score = score;
      zset.sort((a, b) => a.score - b.score);
      return 0;
    }
    zset.push({ score, member });
    zset.sort((a, b) => a.score - b.score);
    this.zsets.set(key, zset);
    return 1;
  }

  async zpopDue(key: string, maxScore: number, limit = 50): Promise<string[]> {
    const zset = this.zsets.get(key) ?? [];
    const due: string[] = [];
    const remaining: Array<{ score: number; member: string }> = [];
    for (const item of zset) {
      if (item.score <= maxScore && due.length < limit) {
        due.push(item.member);
      } else {
        remaining.push(item);
      }
    }
    this.zsets.set(key, remaining);
    return due;
  }

  async zcard(key: string): Promise<number> {
    return this.zsets.get(key)?.length ?? 0;
  }

  async incrWithCap(key: string, cap: number, ttlMs: number): Promise<boolean> {
    const currentStr = await this.get(key);
    const current = Number(currentStr ?? '0');
    if (current >= cap) return false;
    await this.set(key, String(current + 1), ttlMs);
    return true;
  }

  async decrFloorZero(key: string): Promise<number> {
    const currentStr = await this.get(key);
    const current = Math.max(0, Number(currentStr ?? '0') - 1);
    await this.set(key, String(current));
    return current;
  }

  async slidingWindowIncrement(
    key: string,
    windowMs: number,
    limit: number,
  ): Promise<{ allowed: boolean; count: number }> {
    const now = Date.now();
    const zset = (this.zsets.get(key) ?? []).filter((i) => i.score > now - windowMs);
    zset.push({ score: now, member: `${now}-${Math.random()}` });
    this.zsets.set(key, zset);
    return { allowed: zset.length <= limit, count: zset.length };
  }

  async publish(channel: string, message: string): Promise<void> {
    const set = this.pubsub.get(channel);
    if (!set) return;
    for (const fn of set) {
      fn(message);
    }
  }

  async subscribe(channel: string, handler: (message: string) => void): Promise<PubSubSubscription> {
    const set = this.pubsub.get(channel) ?? new Set();
    set.add(handler);
    this.pubsub.set(channel, set);
    return {
      unsubscribe: async () => {
        set.delete(handler);
      },
    };
  }

  async serverTimeMs(): Promise<number> {
    return Date.now();
  }

  async close(): Promise<void> {
    // Nothing to close in memory
  }
}
