class TTLCache {
  constructor({ ttlMs = 60_000, cleanupIntervalMs = ttlMs } = {}) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new TypeError('ttlMs must be a positive number');
    }

    this.ttlMs = ttlMs;
    this.entries = new Map();
    this.cleanupTimer = setInterval(() => this.clearExpired(), cleanupIntervalMs);
    this.cleanupTimer.unref?.();
  }

  set(key, value, ttlMs = this.ttlMs) {
    if (value === null || value === undefined) {
      return false;
    }

    this.entries.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
    return true;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }

    return entry.value;
  }

  delete(key) {
    return this.entries.delete(key);
  }

  clearExpired() {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
      }
    }
  }

  clear() {
    this.entries.clear();
  }

  size() {
    this.clearExpired();
    return this.entries.size;
  }

  dispose() {
    clearInterval(this.cleanupTimer);
    this.clear();
  }
}

const CACHE_KEYS = Object.freeze({
  list: 'tasks:list',
  task: (id) => `task:${id}`,
});

function invalidateTaskAndList(cache, id) {
  cache.delete(CACHE_KEYS.task(id));
  cache.delete(CACHE_KEYS.list);
}

module.exports = {
  CACHE_KEYS,
  TTLCache,
  invalidateTaskAndList,
};
