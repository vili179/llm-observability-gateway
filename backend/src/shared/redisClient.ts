import { createClient, defineScript } from '@redis/client';
import type { CommandParser } from '@redis/client';

/**
 * Upper bound for what a slow Redis can add to one request step. A script normally takes well
 * under a millisecond on the server, so this only cuts off an instance that is stuck.
 */
const COMMAND_TIMEOUT_MS = 250;
const MAX_RECONNECT_DELAY_MS = 1_000;

/** How long startup waits for Redis before the first requests run without it. */
const STARTUP_WAIT_MS = 2_000;

/**
 * Every script reads the clock of Redis, not of the caller: instances whose clocks disagree would
 * otherwise disagree on when a cool-down ends. Tests pass a time of their own.
 */
const READ_CLOCK = `
local time = redis.call('TIME')
local now = tonumber(ARGV[1]) or (time[1] * 1000 + math.floor(time[2] / 1000))
`;

/**
 * A generation is the time in microseconds at which it began. Unlike a counter, it does not start
 * again at 1 when Redis loses its data, so a permit from before the loss cannot match by accident.
 */
const NEW_GENERATION = `
local function newGeneration()
  return time[1] .. string.format('%06d', time[2])
end
`;

/** A script runs without interruption, so two instances cannot both take the only trial slot. */
const ACQUIRE = `${READ_CLOCK}${NEW_GENERATION}
local cooldown, lease, ttl = tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
local saved = redis.call('HMGET', KEYS[1], 'state', 'generation', 'retryAt', 'trialEndsAt')
local state, generation = saved[1] or 'closed', saved[2] or '0'
if state == 'closed' then return generation end

-- True while the moment lies ahead. One further away than it was ever set means that the clock went
-- back, and waiting for it could take hours.
local function pending(moment, longest)
  local left = tonumber(moment) - now
  return left > 0 and left <= longest
end

if state == 'open' then
  if pending(saved[3], cooldown) then return false end
elseif saved[4] then
  if pending(saved[4], lease) then return false end
  -- The instance that held the trial never reported back. Its late result must not count.
  generation = newGeneration()
end
redis.call('HSET', KEYS[1], 'state', 'half_open', 'generation', generation, 'trialEndsAt', now + lease)
redis.call('PEXPIRE', KEYS[1], ttl)
return generation
`;

const SETTLE = `${READ_CLOCK}${NEW_GENERATION}
local outcome, generation = ARGV[2], ARGV[3]
local threshold, cooldown, ttl = tonumber(ARGV[4]), tonumber(ARGV[5]), ARGV[6]
local saved = redis.call('HMGET', KEYS[1], 'state', 'generation', 'failures')
local state, failures = saved[1] or 'closed', tonumber(saved[3] or 0)
if generation ~= (saved[2] or '0') then return end

if outcome == 'success' then
  -- The usual case. Nothing changes, so nothing is written.
  if state == 'closed' and failures == 0 then return end
  redis.call('HSET', KEYS[1], 'state', 'closed', 'failures', 0)
elseif outcome == 'failure' then
  failures = failures + 1
  redis.call('HSET', KEYS[1], 'failures', failures)
  if state == 'half_open' or failures >= threshold then
    redis.call('HSET', KEYS[1], 'state', 'open', 'generation', newGeneration(), 'retryAt', now + cooldown)
  end
end
redis.call('HDEL', KEYS[1], 'trialEndsAt')
redis.call('PEXPIRE', KEYS[1], ttl)
`;

const SNAPSHOT = `${READ_CLOCK}
local saved = redis.call('HMGET', KEYS[1], 'state', 'failures', 'retryAt')
local state = saved[1] or 'closed'
local left = state == 'open' and math.max(0, tonumber(saved[3]) - now) or 0
return { state, tonumber(saved[2] or 0), left }
`;

/** Returns 0 when the start is allowed and recorded, else the time until the next one may be. */
const RESERVE_START = `${READ_CLOCK}
local limit, window, id = tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
-- Starts in the future were recorded before the clock went back, and would block the window.
redis.call('ZREMRANGEBYSCORE', KEYS[1], '(' .. now, '+inf')
if redis.call('ZCARD', KEYS[1]) < limit then
  redis.call('ZADD', KEYS[1], now, id)
  redis.call('PEXPIRE', KEYS[1], window)
  return 0
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return math.max(1, oldest[2] + window - now)
`;

/** Every script works on one key and takes the time as its first argument, empty for Redis's own. */
function script<Reply>(source: string) {
  return defineScript({
    SCRIPT: source,
    NUMBER_OF_KEYS: 1,
    parseCommand(parser: CommandParser, key: string, now: number | undefined, ...args: (string | number)[]) {
      parser.pushKey(key);
      parser.push(now === undefined ? '' : String(now), ...args.map(String));
    },
    transformReply: undefined as unknown as () => Reply,
  });
}

const scripts = {
  acquirePermit: script<string | null>(ACQUIRE),
  settlePermit: script<null>(SETTLE),
  readBreaker: script<[state: string, failures: number, retryInMs: number]>(SNAPSHOT),
  reserveStart: script<number>(RESERVE_START),
};

export type RedisClient = ReturnType<typeof createRedisClient>;

/** Does not connect yet. */
export function createRedisClient(url: string) {
  return createClient({
    url,
    scripts,
    // Without a connection, commands fail at once. Queued ones would run after the reconnect and
    // report failures that are long over.
    disableOfflineQueue: true,
    commandOptions: { timeout: COMMAND_TIMEOUT_MS, rejectInFlight: true },
    // Never gives up: the process keeps serving without Redis and has to notice when it is back.
    socket: { reconnectStrategy: (retries) => Math.min(50 * 2 ** retries, MAX_RECONNECT_DELAY_MS) },
  });
}

/**
 * Returns a client that may still be connecting. Redis only improves the coordination between
 * instances, so unlike the database it must not keep the server from starting.
 */
export async function connectRedis(url: string, log: (message: string, err: unknown) => void): Promise<RedisClient> {
  const client = createRedisClient(url);
  // Commands only say that the client is offline. This event has the reason, such as a wrong
  // password, but repeats it on every attempt to reconnect.
  let lastMessage: string | undefined;
  client.on('error', (err: Error) => {
    if (err.message !== lastMessage) log('Redis connection failed', err);
    lastMessage = err.message;
  });
  const connected = client.connect().then(
    () => {},
    () => {},
  );
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([connected, new Promise((resolve) => (timer = setTimeout(resolve, STARTUP_WAIT_MS)))]);
  clearTimeout(timer);
  return client;
}
