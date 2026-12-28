import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';

const STATS = {
  since: '2026-01-01T00:00:00.000Z',
  totals: {
    requests: 8, failed: 2, errorRate: 0.25, failovers: 3, avgLatencyMs: 420, p95LatencyMs: 900,
    inputTokens: 100, outputTokens: 200, costUsd: 0.0012, requestsWithUnknownCost: 2,
    requestsWithUnknownTokens: 1,
  },
  providers: [
    { provider: 'groq', attempts: 5, errors: 2, skipped: 1, errorRate: 0.4, avgLatencyMs: 300, p95LatencyMs: 400 },
  ],
  timeline: [{ bucketStart: '2026-01-01T00:00:00.000Z', requests: 8, failed: 2, avgLatencyMs: 420, totalTokens: 300, requestsWithUnknownTokens: 1 }],
};

const FAILED_REQUEST = {
  id: '1', requestId: 'r1', createdAt: '2026-01-01T00:00:00.000Z', source: 'api', status: 'failed',
  finalProvider: null, finalModel: null, latencyMs: 1234, queueWaitMs: 0, totalTokens: null, costUsd: null,
  attempts: [{ provider: 'groq', model: 'm', status: 'error', errorType: 'server_error', httpStatus: 503, latencyMs: 1234 }],
};

const PROVIDERS = {
  providers: [
    { name: 'groq', model: 'groq-model', breaker: { state: 'open', consecutiveFailures: 3, retryInMs: 12_300 } },
    { name: 'gemini', model: 'gemini-model', breaker: { state: 'closed', consecutiveFailures: 0, retryInMs: null } },
  ],
  queue: { active: 2, queued: 7, startsInWindow: 9, rejected: 4 },
  coordination: 'off',
};

const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

/** Behaves like the API: prompts are included only when the right key is sent. */
function mockApi({ generate = () => response({}), stats = () => response(STATS), providers = () => response(PROVIDERS), requests = [FAILED_REQUEST] } = {}) {
  global.fetch = jest.fn(async (url, options = {}) => {
    if (url.startsWith('/api/stats')) return stats();
    if (url === '/api/providers') return providers();
    if (url.startsWith('/api/requests')) {
      const authorized = options.headers?.['x-api-key'] === 'the-key';
      return response({ items: requests.map((r) => ({ ...r, ...(authorized && { prompt: 'my prompt' }) })), nextCursor: null });
    }
    if (url === '/api/generate') return generate();
    throw new Error(`unexpected request to ${url}`);
  });
}

const callsTo = (path) => global.fetch.mock.calls.filter(([url]) => url.startsWith(path));

beforeAll(() => {
  // jsdom has no layout, so it lacks the observer that the charts use to size themselves.
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  jest.useRealTimers();
  delete document.hidden;
});

test('shows a failed request and the error rate reported by the server', async () => {
  mockApi();
  render(<App />);

  expect(await screen.findByText('25.0%')).toBeInTheDocument();
  expect(screen.getByText('2 of 8 requests')).toBeInTheDocument();
  expect(await screen.findByText('failed')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: '2 of 8 requests failed' })).toBeInTheDocument();
  expect(callsTo('/api/stats')).toHaveLength(1);
});

test('shows the breaker of each provider in failover order, and the queue', async () => {
  mockApi();
  render(<App />);

  const rows = await screen.findAllByTestId('provider-status');
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringMatching(/1.*groq.*breaker open.*next try in 13 s/),
    expect.stringMatching(/2.*gemini.*breaker closed/),
  ]);
  expect(screen.getByText('2 running · 7 waiting · 4 rejected since start')).toBeInTheDocument();
  expect(screen.queryByText(/Redis is unavailable/)).not.toBeInTheDocument();
});

test('says when the instances have lost their shared state', async () => {
  mockApi({ providers: () => response({ ...PROVIDERS, coordination: 'degraded' }) });
  render(<App />);

  expect(await screen.findByText(/Redis is unavailable/)).toBeInTheDocument();
});

test('says that an open breaker waits for a request once its cool-down is over', async () => {
  const [groq] = PROVIDERS.providers;
  const waiting = { ...groq, breaker: { ...groq.breaker, retryInMs: 0 } };
  mockApi({ providers: () => response({ ...PROVIDERS, providers: [waiting] }) });
  render(<App />);

  expect(await screen.findByTestId('provider-status')).toHaveTextContent('next request is the trial');
});

test('marks an answer that was cut off at the token limit', async () => {
  const attempt = { provider: 'groq', model: 'm', status: 'success', errorType: null, httpStatus: 200, latencyMs: 9, finishReason: 'length' };
  mockApi({ requests: [{ ...FAILED_REQUEST, status: 'success', finalProvider: 'groq', attempts: [attempt] }] });
  render(<App />);

  userEvent.click(await screen.findByText('success'));
  expect(screen.getByText(/answer cut off at the token limit/)).toBeInTheDocument();
});

test('shows unknown cost as unknown and the total as a lower bound', async () => {
  mockApi();
  render(<App />);

  expect(await screen.findByText('≥ $0.001200')).toBeInTheDocument();
  expect(screen.getByText('Unknown for 2 of 8')).toBeInTheDocument();
  expect(await screen.findAllByText('unknown')).not.toHaveLength(0);
});

test('does not add up a total when every cost is unknown', async () => {
  const totals = { ...STATS.totals, costUsd: 0, requestsWithUnknownCost: STATS.totals.requests };
  mockApi({ stats: () => response({ ...STATS, totals }) });
  render(<App />);

  expect(await screen.findByText('No list price for these models')).toBeInTheDocument();
  expect(screen.queryByText(/\$0\.0/)).not.toBeInTheDocument();
});

test('shows the token total as a lower bound when some counts are unknown', async () => {
  mockApi();
  render(<App />);

  expect(await screen.findByText('≥ 300')).toBeInTheDocument();
  expect(screen.getByText('Unknown for 1 of 8')).toBeInTheDocument();
});

test('does not add up tokens when every count is unknown', async () => {
  const totals = { ...STATS.totals, inputTokens: 0, outputTokens: 0, requestsWithUnknownTokens: STATS.totals.requests };
  mockApi({ stats: () => response({ ...STATS, totals }) });
  render(<App />);

  expect(await screen.findByText('Unknown for 8 of 8')).toBeInTheDocument();
  expect(screen.queryByText('0')).not.toBeInTheDocument();
});

test('says that the token chart leaves out unknown counts', async () => {
  mockApi();
  render(<App />);

  expect(await screen.findByText('Known tokens only. 1 of 8 requests are missing here.')).toBeInTheDocument();
});

test('adds no hint to the token chart when every count is known', async () => {
  const totals = { ...STATS.totals, requestsWithUnknownTokens: 0 };
  mockApi({ stats: () => response({ ...STATS, totals }) });
  render(<App />);

  expect(await screen.findByText('300')).toBeInTheDocument();
  expect(screen.queryByText(/known tokens only/i)).not.toBeInTheDocument();
});

test('hides prompts without a key and never stores the key', async () => {
  mockApi();
  const setItem = jest.spyOn(Storage.prototype, 'setItem');
  render(<App />);
  expect(await screen.findByText(/prompts and responses are hidden/i)).toBeInTheDocument();

  const input = screen.getByLabelText('API key');
  userEvent.type(input, 'the-key');
  fireEvent.blur(input);

  expect(await screen.findByText('my prompt')).toBeInTheDocument();
  expect(screen.queryByText(/prompts and responses are hidden/i)).not.toBeInTheDocument();
  expect(setItem).not.toHaveBeenCalled();
});

test('surfaces a 502 from the API and keeps the prompt for another try', async () => {
  mockApi({
    generate: () => response({ error: { code: 'all_providers_failed', message: 'no provider returned an answer' } }, 502),
  });
  render(<App />);
  await screen.findByText('25.0%');

  userEvent.type(screen.getByLabelText('API key'), 'the-key');
  userEvent.type(screen.getByLabelText('Prompt'), 'hello');
  userEvent.click(screen.getByRole('button', { name: /send/i }));

  expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 502: no provider returned an answer');
  expect(screen.getByLabelText('Prompt')).toHaveValue('hello');
  const [, options] = callsTo('/api/generate')[0];
  expect(options.headers['x-api-key']).toBe('the-key');
  expect(JSON.parse(options.body)).toEqual({ prompt: 'hello' });
});

test('reloads the window selected now, not the one selected when a slow send started', async () => {
  let answer;
  mockApi({ generate: () => new Promise((resolve) => { answer = () => resolve(response({})); }) });
  render(<App />);
  await screen.findByText('25.0%');

  userEvent.type(screen.getByLabelText('Prompt'), 'hello');
  userEvent.click(screen.getByRole('button', { name: /send/i }));
  userEvent.selectOptions(screen.getByLabelText('Time window'), '24h');
  await waitFor(() => expect(callsTo('/api/stats?window=24h')).toHaveLength(1));
  await act(async () => answer());

  await waitFor(() => expect(callsTo('/api/stats')).toHaveLength(3));
  expect(callsTo('/api/stats').at(-1)[0]).toBe('/api/stats?window=24h');
});

test('says so when the statistics cannot be loaded', async () => {
  mockApi({ stats: () => response({ error: { code: 'internal_error', message: 'internal error' } }, 500) });
  render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 500: internal error');
});

test('stops polling while the tab is hidden and refreshes on return', async () => {
  jest.useFakeTimers();
  mockApi();
  render(<App />);
  await waitFor(() => expect(callsTo('/api/stats')).toHaveLength(1));

  const setHidden = async (hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };

  await setHidden(true);
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(callsTo('/api/stats')).toHaveLength(1);

  await setHidden(false);
  expect(callsTo('/api/stats')).toHaveLength(2);
});

test('does not claim that there are no requests before the first answer', async () => {
  let answer;
  mockApi({ requests: [], stats: () => new Promise((resolve) => { answer = () => resolve(response({ ...STATS, totals: { ...STATS.totals, requests: 0, failed: 0 }, providers: [], timeline: [] })); }) });
  render(<App />);

  expect(screen.getAllByText('Loading…')).not.toHaveLength(0);
  expect(screen.queryByText(/no requests/i)).not.toBeInTheDocument();
  expect(screen.queryByText('0')).not.toBeInTheDocument();

  await act(async () => answer());
  expect(await screen.findByText(/No requests yet/)).toBeInTheDocument();
  expect(screen.getAllByText('No requests in the last 1h.')).not.toHaveLength(0);
});

test('does not claim that there are no requests when the API is unreachable', async () => {
  mockApi({ requests: [], stats: () => response(null, 502) });
  render(<App />);

  expect(await screen.findByRole('alert')).toHaveTextContent('Trying again every 10 seconds');
  expect(screen.getAllByText('Not available until the API answers.')).not.toHaveLength(0);
  expect(screen.queryByText(/no requests/i)).not.toBeInTheDocument();
});

test('says what to do when the key is refused', async () => {
  mockApi({ generate: () => response({ error: { code: 'unauthorized', message: 'a valid x-api-key header is required' } }, 401) });
  render(<App />);
  await screen.findByText('25.0%');

  userEvent.type(screen.getByLabelText('Prompt'), 'hello');
  userEvent.click(screen.getByRole('button', { name: 'Send' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Check the API key');
});

test('opens the details of a request from the keyboard', async () => {
  mockApi();
  render(<App />);

  const button = await screen.findByRole('button', { name: /details of the request/i });
  button.focus();
  userEvent.keyboard('{enter}');

  expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Request details')).toBeInTheDocument();
});

test('keeps the numbers of a provider that is no longer configured', async () => {
  mockApi({ providers: () => response({ ...PROVIDERS, providers: [] }) });
  render(<App />);

  const [row] = await screen.findAllByTestId('provider-status');
  expect(row).toHaveTextContent('not in use now');
  expect(row).toHaveTextContent(/\d+ of \d+/);
});
