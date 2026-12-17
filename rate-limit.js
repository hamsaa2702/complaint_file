'use strict';

const crypto = require('node:crypto');

const RATE_LIMIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return { count, redis.call('PTTL', KEYS[1]) }
`;

function createMemoryRateLimitStore(maxKeys = 10000) {
  const windows = new Map();

  return {
    async take(scope, identifier, limit, windowMs) {
      const now = Date.now();
      if (windows.size >= maxKeys / 2) {
        for (const [key, window] of windows) {
          if (window.resetAt <= now) windows.delete(key);
        }
      }

      const key = `${scope}:${identifier}`;
      let window = windows.get(key);
      if (!window || window.resetAt <= now) {
        if (!window && windows.size >= maxKeys) {
          return { allowed: false, retryAfterMs: windowMs };
        }
        window = { count: 0, resetAt: now + windowMs };
      }
      if (window.count >= limit) {
        windows.set(key, window);
        return { allowed: false, retryAfterMs: window.resetAt - now };
      }

      window.count += 1;
      windows.set(key, window);
      return { allowed: true, retryAfterMs: window.resetAt - now };
    }
  };
}

function createUpstashRateLimitStore(url, token, fetcher = global.fetch) {
  let endpoint;
  try {
    endpoint = new URL(url);
  } catch {
    throw new Error('UPSTASH_REDIS_REST_URL must be a valid HTTPS URL.');
  }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('UPSTASH_REDIS_REST_URL must be an HTTPS URL without embedded credentials or query parameters.');
  }
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('UPSTASH_REDIS_REST_TOKEN must be configured with UPSTASH_REDIS_REST_URL.');
  }
  if (typeof fetcher !== 'function') throw new Error('A fetch implementation is required for the shared rate-limit store.');

  const requestUrl = endpoint.toString().replace(/\/+$/, '');
  return {
    async take(scope, identifier, limit, windowMs) {
      const digest = crypto.createHash('sha256').update(String(identifier)).digest('hex');
      const key = `resolvetrack:rate:v1:${scope}:${digest}`;
      const response = await fetcher(requestUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(['EVAL', RATE_LIMIT_SCRIPT, '1', key, String(windowMs)]),
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error('Shared rate-limit store request failed.');

      const payload = await response.json();
      if (payload?.error || !Array.isArray(payload?.result)
        || !Number.isSafeInteger(payload.result[0])
        || !Number.isFinite(payload.result[1])) {
        throw new Error('Shared rate-limit store returned an invalid response.');
      }
      const count = payload.result[0];
      const retryAfterMs = Math.max(0, payload.result[1]);
      return { allowed: count <= limit, retryAfterMs };
    }
  };
}

module.exports = {
  createMemoryRateLimitStore,
  createUpstashRateLimitStore
};
