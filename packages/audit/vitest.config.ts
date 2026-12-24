import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // No test may ask the real resolver: the guard looks up every host name it
    // is about to fetch, also when the transport is a stub.
    setupFiles: ['./test/helpers/dns-stub.setup.ts'],
  },
});
