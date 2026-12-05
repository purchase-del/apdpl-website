export const SYNC_STATUS_REFRESH_INTERVAL_MS = 60_000;

const IST_TIME_ZONE = 'Asia/Kolkata';
const UNAVAILABLE_VIEW = Object.freeze({
  state: 'unavailable',
  text: 'Last sync: Not available'
});

export function formatIstTimestamp(value) {
  if (
    typeof value !== 'string' ||
    !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
  ) {
    return null;
  }

  const timestamp = new Date(value);
  if (!Number.isFinite(timestamp.getTime())) return null;

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).formatToParts(timestamp);
  const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));

  if (
    !values.day ||
    !values.month ||
    !values.year ||
    !values.hour ||
    !values.minute ||
    !values.second ||
    !values.dayPeriod
  ) {
    return null;
  }

  return `${values.day}-${values.month}-${values.year}, ${values.hour}:${values.minute}:${values.second} ${values.dayPeriod.toUpperCase()}`;
}

export function formatSyncStatus(payload) {
  if (
    !payload ||
    payload.status !== 'Successful' ||
    payload.timezone !== IST_TIME_ZONE
  ) {
    return UNAVAILABLE_VIEW;
  }

  const completedAt = formatIstTimestamp(payload.completed_at);
  if (!completedAt) return UNAVAILABLE_VIEW;

  return {
    state: 'success',
    text: `✓ Last sync: Successful | ${completedAt}`
  };
}

export function startSyncStatus(element, options = {}) {
  if (!element || !element.dataset) {
    throw new TypeError('A sync-status element is required.');
  }

  const baseUrl = globalThis.document?.baseURI || globalThis.location?.href || 'https://localhost/';
  const {
    fetchImpl = globalThis.fetch,
    intervalMs = SYNC_STATUS_REFRESH_INTERVAL_MS,
    now = Date.now,
    setIntervalImpl = globalThis.setInterval,
    clearIntervalImpl = globalThis.clearInterval,
    statusUrl = new URL('./sync-status.json', baseUrl).href
  } = options;

  if (typeof fetchImpl !== 'function') {
    throw new TypeError('Fetch is unavailable for sync-status updates.');
  }

  let stopped = false;
  let inFlight = false;
  let lastSuccessfulView = null;
  element.dataset.state = 'pending';
  element.textContent = UNAVAILABLE_VIEW.text;
  element.title = '';

  async function refresh() {
    if (stopped || inFlight) return;
    inFlight = true;

    const url = new URL(statusUrl, baseUrl);
    url.searchParams.set('_', String(now()));
    try {
      const response = await fetchImpl(url.href, {
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) {
        throw new Error(`Sync status request failed with HTTP ${response.status}.`);
      }

      const view = formatSyncStatus(await response.json());
      if (stopped) return;
      lastSuccessfulView = view.state === 'success' ? view : null;
      element.dataset.state = view.state;
      element.textContent = view.text;
      element.title = '';
    } catch (error) {
      if (stopped) return;
      if (lastSuccessfulView) {
        element.dataset.state = lastSuccessfulView.state;
        element.textContent = lastSuccessfulView.text;
        element.title = 'Could not refresh; showing the last loaded successful sync.';
      } else {
        element.dataset.state = UNAVAILABLE_VIEW.state;
        element.textContent = UNAVAILABLE_VIEW.text;
        element.title = 'Sync status is currently unavailable.';
      }
      console.warn('Could not refresh the published sync status.', error);
    } finally {
      inFlight = false;
    }
  }

  void refresh();
  const timer = setIntervalImpl(() => void refresh(), intervalMs);
  return () => {
    stopped = true;
    clearIntervalImpl(timer);
  };
}
