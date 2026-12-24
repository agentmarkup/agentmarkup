// Replaces the system resolver for every test file. Any name resolves to one
// public address; `rebind.test` also has a loopback record.
import { vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    const publicAddress = { address: '93.184.216.34', family: 4 };
    return hostname === 'rebind.test'
      ? [publicAddress, { address: '127.0.0.1', family: 4 }]
      : [publicAddress];
  }),
}));
