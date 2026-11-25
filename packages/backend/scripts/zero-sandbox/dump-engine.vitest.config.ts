// The vitest configuration of `dump-engine.ts`: the tests of the ERP as they are, plus the recording setup file.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../vitest.config.ts';

export default mergeConfig(
  base,
  defineConfig({
    test: {
      setupFiles: ['scripts/zero-sandbox/dump-engine.setup.ts'],
      fileParallelism: false,
      testTimeout: 300_000,
      hookTimeout: 120_000,
    },
  }),
);
