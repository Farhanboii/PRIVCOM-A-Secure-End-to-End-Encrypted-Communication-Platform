// Simple per-socket limit: at most `limit` events in any `windowMs` window.
export const createEventBudget = (limit = 60, windowMs = 10_000) => {
  let windowStart = Date.now();
  let used = 0;
  return () => {
    const now = Date.now();
    if (now - windowStart > windowMs) {
      windowStart = now;
      used = 0;
    }
    used += 1;
    return used <= limit;
  };
};
