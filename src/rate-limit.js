import { HttpError } from './errors.js';

export class RateLimiter {
  constructor() {
    this.buckets = new Map();
    this.lastPruneAt = Date.now();
  }

  consume(key, { limit, windowMs }) {
    const now = Date.now();
    if (this.buckets.size > 1_000 || now - this.lastPruneAt >= 60_000) this.prune(now);
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (bucket.count >= limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1_000));
      throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again shortly.', {
        retryAfterSeconds,
      });
    }
    bucket.count += 1;
  }

  prune(currentTime = Date.now()) {
    const now = currentTime;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    this.lastPruneAt = now;
  }
}
