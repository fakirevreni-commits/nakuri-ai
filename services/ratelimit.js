const hits = new Map();

function cleanup() {
  const now = Date.now();
  for (const [key, bucket] of hits) {
    if (now - bucket.start > bucket.windowMs) hits.delete(key);
  }
}
setInterval(cleanup, 60000).unref();

function rateLimit({ windowMs = 60000, max = 10, keyPrefix = 'rl', skip = null } = {}) {
  return (req, res, next) => {
    if (skip && skip(req)) return next();
    const key = `${keyPrefix}:${req.ip}`;
    const now = Date.now();
    let bucket = hits.get(key);
    if (!bucket || now - bucket.start > bucket.windowMs) {
      bucket = { start: now, windowMs, count: 0 };
      hits.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      const retry = Math.ceil((bucket.start + bucket.windowMs - now) / 1000);
      res.set('Retry-After', String(retry));
      return res.status(429).json({ error: `Çok fazla istek. ${retry} saniye sonra tekrar dene.` });
    }
    next();
  };
}

module.exports = { rateLimit };
