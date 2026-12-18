export interface RateLimitRecord {
  count: number;
  resetTime: number;
  blockedUntil: number;
  violations: number;
  lastSeen: number;
}

export interface LoginFailureRecord {
  count: number;
  blockedUntil: number;
  lastFailure: number;
}

type StoredRecord = RateLimitRecord | LoginFailureRecord;

export interface RecordChange {
  key: string;
  previous: StoredRecord | null;
  next: StoredRecord;
  ttlMs: number;
}

export interface RateLimitStore {
  commitChanges(scope: 'rl' | 'lf', changes: RecordChange[]): Promise<boolean>;
  getRecord(key: string): Promise<RateLimitRecord | null>;
  setRecord(key: string, record: RateLimitRecord, ttlMs: number): Promise<void>;
  deleteRecord(key: string): Promise<void>;
  getLoginFailure(key: string): Promise<LoginFailureRecord | null>;
  setLoginFailure(key: string, record: LoginFailureRecord, ttlMs: number): Promise<void>;
  deleteLoginFailure(key: string): Promise<void>;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private records = new Map<string, RateLimitRecord>();
  private loginFailures = new Map<string, LoginFailureRecord>();

  async commitChanges(scope: 'rl' | 'lf', changes: RecordChange[]): Promise<boolean> {
    this.cleanup();
    const records: Map<string, StoredRecord> = scope === 'rl' ? this.records : this.loginFailures;
    if (changes.some(({ key, previous }) => (
      JSON.stringify(records.get(key) ?? null) !== JSON.stringify(previous)
    ))) return false;

    for (const { key, next } of changes) records.set(key, next);
    return true;
  }

  async getRecord(key: string): Promise<RateLimitRecord | null> {
    return this.records.get(key) ?? null;
  }

  async setRecord(key: string, record: RateLimitRecord): Promise<void> {
    this.records.set(key, record);
  }

  async deleteRecord(key: string): Promise<void> {
    this.records.delete(key);
  }

  async getLoginFailure(key: string): Promise<LoginFailureRecord | null> {
    return this.loginFailures.get(key) ?? null;
  }

  async setLoginFailure(key: string, record: LoginFailureRecord): Promise<void> {
    this.loginFailures.set(key, record);
  }

  async deleteLoginFailure(key: string): Promise<void> {
    this.loginFailures.delete(key);
  }

  cleanup(now = Date.now(), expiryMs = 24 * 60 * 60 * 1000): void {
    for (const [key, record] of this.records.entries()) {
      if (record.lastSeen < now - expiryMs && record.blockedUntil < now) {
        this.records.delete(key);
      }
    }
    for (const [key, record] of this.loginFailures.entries()) {
      if (record.lastFailure < now - expiryMs && record.blockedUntil < now) {
        this.loginFailures.delete(key);
      }
    }
  }
}

/**
 * Upstash Redis REST store. Selected automatically when both env vars are set,
 * so rate limits persist across serverless isolates on Vercel.
 */
const COMMIT_CHANGES_SCRIPT = `
  for i, key in ipairs(KEYS) do
    local previous = redis.call('GET', key) or 'null'
    if previous ~= ARGV[3 * i - 2] then return 0 end
  end
  for i, key in ipairs(KEYS) do
    redis.call('SET', key, ARGV[3 * i - 1], 'PX', ARGV[3 * i])
  end
  return 1
`;

export class UpstashRateLimitStore implements RateLimitStore {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  private async command(args: string[]): Promise<unknown> {
    const response = await fetch(this.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) {
      throw new Error(`Upstash command failed (${response.status})`);
    }
    const payload = await response.json() as { result?: unknown; error?: string };
    if (payload.error) throw new Error('Upstash rejected the rate limit command');
    return payload.result ?? null;
  }

  async commitChanges(scope: 'rl' | 'lf', changes: RecordChange[]): Promise<boolean> {
    const keys = changes.map(({ key }) => `${scope}:${key}`);
    const values = changes.flatMap(({ previous, next, ttlMs }) => [
      JSON.stringify(previous), JSON.stringify(next), String(ttlMs),
    ]);
    const result = await this.command([
      'EVAL', COMMIT_CHANGES_SCRIPT, String(keys.length), ...keys, ...values,
    ]);
    if (result === 1) return true;
    if (result === 0) return false;
    throw new Error('Invalid Upstash rate limit response');
  }

  private async readJson<T>(key: string): Promise<T | null> {
    const raw = await this.command(['GET', key]);
    if (typeof raw !== 'string' || raw.length === 0) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private async writeJson(key: string, value: unknown, ttlMs: number): Promise<void> {
    const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    await this.command(['SET', key, JSON.stringify(value), 'EX', String(ttlSeconds)]);
  }

  async getRecord(key: string): Promise<RateLimitRecord | null> {
    return this.readJson<RateLimitRecord>(`rl:${key}`);
  }

  async setRecord(key: string, record: RateLimitRecord, ttlMs: number): Promise<void> {
    await this.writeJson(`rl:${key}`, record, ttlMs);
  }

  async deleteRecord(key: string): Promise<void> {
    await this.command(['DEL', `rl:${key}`]);
  }

  async getLoginFailure(key: string): Promise<LoginFailureRecord | null> {
    return this.readJson<LoginFailureRecord>(`lf:${key}`);
  }

  async setLoginFailure(key: string, record: LoginFailureRecord, ttlMs: number): Promise<void> {
    await this.writeJson(`lf:${key}`, record, ttlMs);
  }

  async deleteLoginFailure(key: string): Promise<void> {
    await this.command(['DEL', `lf:${key}`]);
  }
}

function createDefaultStore(): RateLimitStore | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    return new UpstashRateLimitStore(url.replace(/\/$/, ''), token);
  }
  if (process.env.VERCEL_ENV === 'production') return null;
  return new MemoryRateLimitStore();
}

let activeStore = createDefaultStore();

export function getRateLimitStore(): RateLimitStore {
  if (!activeStore) throw new Error('Shared rate limit store is required in production');
  return activeStore;
}

/** Test hook: swap the store without touching process.env mid-suite. */
export function setRateLimitStore(store: RateLimitStore): void {
  activeStore = store;
}

export function resetRateLimitStore(): void {
  activeStore = createDefaultStore();
}
