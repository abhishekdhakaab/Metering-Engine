process.env.KAFKA_BROKERS = 'kafka:29092';

const mockSend = jest.fn();

jest.mock('kafkajs', () => ({
  Kafka: jest.fn().mockImplementation(() => ({
    producer: jest.fn(() => ({
      connect: jest.fn(),
      disconnect: jest.fn(),
      send: mockSend,
    })),
  })),
}));

jest.mock('./redis', () => ({
  get: jest.fn(),
  hdel: jest.fn(),
  hmget: jest.fn(),
  set: jest.fn(),
  zrangebyscore: jest.fn(),
  zrem: jest.fn(),
}));

const redis = require('./redis');
const { checkAndAlert } = require('./quotaChecker');

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers().setSystemTime(new Date('2026-05-15T12:00:00Z'));
});

afterEach(() => {
  jest.useRealTimers();
});

test('publishes a soft quota alert using quota_soft_pct', async () => {
  redis.zrangebyscore
    .mockResolvedValueOnce(['1777593600', '1777593660'])
    .mockResolvedValueOnce([]);
  redis.hmget.mockResolvedValue(['50', '30']);
  redis.get.mockResolvedValue(null);
  redis.set.mockResolvedValue('OK');
  mockSend.mockResolvedValue();

  const result = await checkAndAlert('customer-1', {
    quota_limit: '100',
    quota_soft_pct: '80',
  });

  expect(result).toBe('soft_warn');
  expect(mockSend).toHaveBeenCalledWith({
    topic: 'quota-alerts',
    messages: [{
      key: 'customer-1',
      value: JSON.stringify({
        customer_id: 'customer-1',
        alert_type: 'soft_limit_reached',
        total_units: 80,
        quota_limit: 100,
        period_end: 1780272000,
      }),
    }],
  });
  expect(redis.set).toHaveBeenCalledWith('alert_sent:customer-1:80', '1', 'EX', expect.any(Number));
});
