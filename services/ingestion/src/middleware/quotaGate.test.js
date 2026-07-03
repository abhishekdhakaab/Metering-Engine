jest.mock('../redis', () => ({
  hgetall: jest.fn(),
  hmset: jest.fn(),
  expire: jest.fn(),
  hdel: jest.fn(),
  hmget: jest.fn(),
  zrem: jest.fn(),
  zrangebyscore: jest.fn(),
}));

jest.mock('../db/postgres', () => ({
  query: jest.fn(),
}));

const redis = require('../redis');
const pool = require('../db/postgres');
const quotaGate = require('./quotaGate');

let consoleError;

function res() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.useFakeTimers().setSystemTime(new Date('2026-05-15T12:00:00Z'));
});

afterEach(() => {
  consoleError.mockRestore();
  jest.useRealTimers();
});

test('loads quota config from postgres and allows customer under limit', async () => {
  redis.hgetall.mockResolvedValue({});
  pool.query.mockResolvedValue({
    rows: [{ quota_limit: '100', quota_soft_pct: '80', quota_period: 'monthly' }],
  });
  redis.zrangebyscore
    .mockResolvedValueOnce(['1777593600', '1778803200'])
    .mockResolvedValueOnce([]);
  redis.hmget.mockResolvedValue(['30', '10']);

  const req = { customer_id: 'customer-1' };
  const out = res();
  const next = jest.fn();

  await quotaGate(req, out, next);

  expect(redis.hmset).toHaveBeenCalledWith('quota_cfg:customer-1', {
    quota_limit: '100',
    quota_soft_pct: '80',
    quota_period: 'monthly',
  });
  expect(req.quota).toEqual({ limit: 100, period_start: 1777593600 });
  expect(redis.zrangebyscore).toHaveBeenCalledWith('quota:customer-1', 1777593600, '+inf');
  expect(redis.hmget).toHaveBeenCalledWith('quota_units:customer-1', '1777593600', '1778803200');
  expect(next).toHaveBeenCalledTimes(1);
});

test('rejects customer that has reached hard quota', async () => {
  redis.hgetall.mockResolvedValue({
    quota_limit: '100',
    quota_soft_pct: '80',
    quota_period: 'monthly',
  });
  redis.zrangebyscore
    .mockResolvedValueOnce(['1777593600', '1778803200'])
    .mockResolvedValueOnce([]);
  redis.hmget.mockResolvedValue(['60', '40']);

  const req = { customer_id: 'customer-1' };
  const out = res();
  const next = jest.fn();

  await quotaGate(req, out, next);

  expect(out.statusCode).toBe(429);
  expect(out.headers['X-RateLimit-Limit']).toBe('100');
  expect(out.headers['X-RateLimit-Remaining']).toBe('0');
  expect(out.headers['X-RateLimit-Reset']).toBe('1780272000');
  expect(out.body).toEqual({ error: 'quota exceeded' });
  expect(next).not.toHaveBeenCalled();
});

test('returns 503 when dependency lookup fails', async () => {
  redis.hgetall.mockRejectedValue(new Error('redis down'));

  const req = { customer_id: 'customer-1' };
  const out = res();
  const next = jest.fn();

  await quotaGate(req, out, next);

  expect(out.statusCode).toBe(503);
  expect(out.body).toEqual({ error: 'service unavailable' });
  expect(next).not.toHaveBeenCalled();
});
