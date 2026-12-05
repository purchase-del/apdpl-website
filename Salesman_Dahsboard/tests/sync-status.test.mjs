import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatIstTimestamp,
  formatSyncStatus,
  startSyncStatus,
  SYNC_STATUS_REFRESH_INTERVAL_MS
} from '../js/sync-status.mjs';

test('formats completion time explicitly in Asia/Kolkata', () => {
  assert.equal(
    formatIstTimestamp('2026-12-05T12:41:18Z'),
    '05-Dec-2026, 06:11:18 PM'
  );
});

test('only a valid successful status is displayed', () => {
  assert.deepEqual(
    formatSyncStatus({
      status: 'Successful',
      completed_at: '2026-12-05T18:11:18+05:30',
      timezone: 'Asia/Kolkata'
    }),
    {
      state: 'success',
      text: '✓ Last sync: Successful | 05-Dec-2026, 06:11:18 PM'
    }
  );
  assert.equal(
    formatSyncStatus({
      status: 'Failed',
      completed_at: '2026-12-05T18:11:18+05:30',
      timezone: 'Asia/Kolkata'
    }).text,
    'Last sync: Not available'
  );
  assert.equal(
    formatSyncStatus({
      status: 'Successful',
      completed_at: '2026-12-05T18:11:18',
      timezone: 'Asia/Kolkata'
    }).text,
    'Last sync: Not available'
  );
  assert.equal(formatSyncStatus(null).text, 'Last sync: Not available');
});

test('loads immediately, polls once per minute, and stops cleanly', async () => {
  const element = { dataset: {}, textContent: '', title: '' };
  let poll;
  let clearedTimer;
  let fetchCount = 0;
  const stop = startSyncStatus(element, {
    statusUrl: 'https://example.test/assets/sync-status.json',
    fetchImpl: async (url, options) => {
      fetchCount += 1;
      assert.equal(new URL(url).searchParams.has('_'), true);
      assert.equal(options.cache, 'no-store');
      return {
        ok: true,
        json: async () => ({
          status: 'Successful',
          completed_at: fetchCount === 1
            ? '2026-12-05T18:11:18+05:30'
            : '2026-12-06T03:00:18+05:30',
          timezone: 'Asia/Kolkata'
        })
      };
    },
    setIntervalImpl: (callback, delay) => {
      poll = callback;
      assert.equal(delay, SYNC_STATUS_REFRESH_INTERVAL_MS);
      return 23;
    },
    clearIntervalImpl: (timer) => { clearedTimer = timer; },
    now: () => fetchCount
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchCount, 1);
  assert.equal(element.dataset.state, 'success');

  poll();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchCount, 2);
  assert.match(element.textContent, /06-Dec-2026, 03:00:18 AM/);

  stop();
  assert.equal(clearedTimer, 23);
});

test('retains the last verified status if a later refresh is offline', async () => {
  const element = { dataset: {}, textContent: '', title: '' };
  let poll;
  let fetchCount = 0;
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    startSyncStatus(element, {
      statusUrl: 'https://example.test/assets/sync-status.json',
      fetchImpl: async () => {
        fetchCount += 1;
        if (fetchCount > 1) throw new Error('offline');
        return {
          ok: true,
          json: async () => ({
            status: 'Successful',
            completed_at: '2026-12-05T18:11:18+05:30',
            timezone: 'Asia/Kolkata'
          })
        };
      },
      setIntervalImpl: (callback) => {
        poll = callback;
        return 24;
      },
      clearIntervalImpl: () => {},
      now: () => fetchCount
    });

    await new Promise((resolve) => setImmediate(resolve));
    const successfulText = element.textContent;
    poll();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(element.dataset.state, 'success');
    assert.equal(element.textContent, successfulText);
    assert.match(element.title, /Could not refresh/);
  } finally {
    console.warn = originalWarn;
  }
});
