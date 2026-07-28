import assert from 'node:assert/strict';
import test from 'node:test';
import { RateLimiter } from '../src/rate-limit.js';

test('rate limiter prunes expired unique-client buckets', () => {
  const limiter = new RateLimiter();
  limiter.consume('client-a', { limit: 1, windowMs: 10 });
  assert.equal(limiter.buckets.size, 1);
  limiter.prune(Date.now() + 20);
  assert.equal(limiter.buckets.size, 0);
});
