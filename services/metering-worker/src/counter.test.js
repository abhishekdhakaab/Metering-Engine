jest.mock('./redis', () => ({
  eval: jest.fn(),
}));

const redis = require('./redis');
const { increment } = require('./counter');

beforeEach(() => {
  jest.clearAllMocks();
});

test('increments quota bucket and monthly hll for an event', async () => {
  redis.eval.mockResolvedValue(1);

  const processed = await increment({
    customer_id: 'customer-1',
    event_id: 'event-1',
    units: 7,
    occurred_at: '2026-05-05T15:42:10.000Z',
  });

  expect(processed).toBe(true);
  expect(redis.eval).toHaveBeenCalledWith(
    expect.stringContaining('HINCRBY'),
    4,
    'meter_seen:event-1',
    'quota:customer-1',
    'quota_units:customer-1',
    'hll:customer-1:2026-05',
    604800,
    7,
    1777995720,
    'event-1'
  );
});

test('returns false when event was already processed', async () => {
  redis.eval.mockResolvedValue(0);

  const processed = await increment({
    customer_id: 'customer-1',
    event_id: 'event-1',
    units: 7,
    occurred_at: '2026-05-05T15:42:10.000Z',
  });

  expect(processed).toBe(false);
});
