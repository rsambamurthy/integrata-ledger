import { defineConfig } from 'vitest/config';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5432/ledger_test';

export default defineConfig({
  test: {
    include: ['server/tests/**/*.test.ts'],
    globalSetup: ['server/tests/globalSetup.ts'],
    env: { NODE_ENV: 'test', DATABASE_URL: url, LOG_LEVEL: 'silent', PLATFORM_TOKEN: 'test-platform-token-0123456789abcdef0123' },
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
