// Budgets per caller, in the one place Cloudflare guarantees a single writer.
//
// A token protects the API from strangers; this protects it from a loop. The counter has
// to be shared by every request from the same address, and a Worker is otherwise stateless
// — so each address gets one Durable Object, which serialises its own read-modify-write.
//
// A fixed window is deliberate: it is one number and one timestamp, cheap to read, and
// easy to explain in a 429. Storage is emptied by an alarm shortly after the window ends,
// so abandoned addresses do not accumulate.

export class RateLimiter {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return Response.json({ allowed: true });
    }

    const key = String(body.key ?? 'default').slice(0, 32);
    const limit = Math.max(1, Math.trunc(Number(body.limit) || 60));
    const windowMs = Math.max(1000, Math.trunc(Number(body.windowMs) || 60000));
    const now = Date.now();

    let window = await this.state.storage.get(key);
    if (!window || now >= window.reset) window = { count: 0, reset: now + windowMs };

    window.count += 1;
    await this.state.storage.put(key, window);
    await this.state.storage.setAlarm(window.reset + 5000);

    return Response.json({
      allowed: window.count <= limit,
      count: window.count,
      limit,
      reset: window.reset,
      retryAfter: Math.max(1, Math.ceil((window.reset - now) / 1000)),
    });
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}
