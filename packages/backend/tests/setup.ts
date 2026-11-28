// Test files are written under data/test-tmp in the repo root (git-ignored); each test file gets its own run-* folder, removed after the file.
import { afterAll } from 'vitest';
import { closeTestSources } from './helpers/test-sources';
import { removeTmp } from './helpers/tmp-root';

// D-303: the development switch to the zero-erp download never reaches a test world (a test sets it itself). Set, not
// deleted: `process.loadEnvFile` of the root .env does not override a variable that is set.
process.env.ZERO_SPLITS_FILE = '';
// D-309: the same for the zero-erp promo downloads.
process.env.ZERO_PROMO_FILE = '';
process.env.ZERO_RECOUP_FILE = '';

// The private PostgreSQL and ClickHouse databases of a test file (created lazily) are dropped after it.
afterAll(closeTestSources);
afterAll(removeTmp);
