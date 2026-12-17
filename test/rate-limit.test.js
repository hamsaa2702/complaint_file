'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createUpstashRateLimitStore } = require('../rate-limit');

test('Upstash limiter atomically shares a fixed-window limit without exposing identifiers', async () => {
  const counters = new Map();
  const requests = [];
  const store = createUpstashRateLimitStore('https://redis.example.test', 'test-token', async (url, options) => {
    requests.push({ url, options });
    const [command, script, keyCount, key, windowMs] = JSON.parse(options.body);
    assert.equal(command, 'EVAL');
    assert.equal(keyCount, '1');
    assert.match(script, /redis\.call\('INCR'/);
    const now = Date.now();
    const existing = counters.get(key);
    const bucket = existing && existing.resetAt > now
      ? existing
      : { count: 0, resetAt: now + Number(windowMs) };
    bucket.count += 1;
    counters.set(key, bucket);
    return new Response(JSON.stringify({ result: [bucket.count, bucket.resetAt - now] }), { status: 200 });
  });

  const results = await Promise.all([
    store.take('auth', '192.0.2.1', 2, 60000),
    store.take('auth', '192.0.2.1', 2, 60000),
    store.take('auth', '192.0.2.1', 2, 60000)
  ]);
  assert.deepEqual(results.map((result) => result.allowed), [true, true, false]);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, 'https://redis.example.test');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-token');
  assert.doesNotMatch(requests[0].options.body, /192\.0\.2\.1/);
});

test('Upstash limiter rejects insecure endpoint configuration and fails explicitly on store errors', async () => {
  assert.throws(() => createUpstashRateLimitStore('http://redis.example.test', 'test-token'), /HTTPS URL/);
  const store = createUpstashRateLimitStore('https://redis.example.test', 'test-token', async () => (
    new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 })
  ));
  await assert.rejects(store.take('auth', '127.0.0.1', 20, 900000), /request failed/);
});
