import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isDynamicImportError,
  loadModuleWithRetry,
  attemptChunkRecoveryReload,
} from '../src/utils/chunkRecovery.js';
import { getMeetingExactDateTime } from '../src/utils/recurringMeetingUtils.js';

test('1. isDynamicImportError detects Vite/ESM chunk fetch errors and ignores unrelated errors', () => {
  assert.equal(
    isDynamicImportError(new TypeError('Failed to fetch dynamically imported module: https://example.com/src/pages/Dashboard.tsx')),
    true
  );
  assert.equal(
    isDynamicImportError(new Error('Importing a module script failed.')),
    true
  );
  assert.equal(
    isDynamicImportError(new Error('ChunkLoadError: Loading chunk 12 failed.')),
    true
  );
  assert.equal(
    isDynamicImportError(new Error('Cannot read properties of undefined')),
    false
  );
  assert.equal(isDynamicImportError(null), false);
});

test('2. loadModuleWithRetry retries transient dynamic import errors and succeeds when module recovers', async () => {
  let attempts = 0;
  const result = await loadModuleWithRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new TypeError('Failed to fetch dynamically imported module: /src/pages/Dashboard.tsx');
      }
      return { default: 'DashboardComponent' };
    },
    { retries: 2, retryDelayMs: 1 }
  );

  assert.equal(attempts, 3);
  assert.deepEqual(result, { default: 'DashboardComponent' });
});

test('3. loadModuleWithRetry does not retry non-import runtime errors', async () => {
  let attempts = 0;
  await assert.rejects(
    () =>
      loadModuleWithRetry(
        async () => {
          attempts += 1;
          throw new Error('Syntax or application logic error');
        },
        { retries: 3, retryDelayMs: 1 }
      ),
    /Syntax or application logic error/
  );
  assert.equal(attempts, 1);
});

test('4. attemptChunkRecoveryReload enforces 15s cooldown via sessionStorage', () => {
  const storage = new Map<string, string>();
  let reloadCount = 0;

  const originalWindow = (globalThis as any).window;
  try {
    (globalThis as any).window = {
      sessionStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
      },
      location: {
        reload: () => {
          reloadCount += 1;
        },
      },
    };

    const t0 = 1_700_000_000_000;
    assert.equal(attemptChunkRecoveryReload(t0), true);
    assert.equal(reloadCount, 1);

    assert.equal(attemptChunkRecoveryReload(t0 + 5_000), false);
    assert.equal(reloadCount, 1);

    assert.equal(attemptChunkRecoveryReload(t0 + 16_000), true);
    assert.equal(reloadCount, 2);
  } finally {
    (globalThis as any).window = originalWindow;
  }
});

test('5. getMeetingExactDateTime parses IST date and time accurately without Meetings page import', () => {
  const dt = getMeetingExactDateTime({ date: '2026-10-04', time: '07:45 AM' });
  // 2026-10-04 07:45 IST = 2026-10-04 02:15 UTC
  assert.equal(dt.toISOString(), '2026-10-04T02:15:00.000Z');
});
