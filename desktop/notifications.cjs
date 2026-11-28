// One watcher in the main process, shared by every window, including when all are closed.
function watchActivity({ origin, deliver, getToken, fetcher = fetch, interval = 3000 }) {
  let token, initialized = false, stopped = false, busy = false;
  const seen = new Set();
  async function poll() {
    if (busy || stopped) return; busy = true;
    try {
      token ||= await getToken();
      const response = await fetcher(origin + '/api/activity', { headers: { 'X-Super-Terminal': token }, redirect: 'error', signal: AbortSignal.timeout(4000) });
      if (!response.ok) { token = null; return; }
      const { events, enabled } = await response.json();
      if (stopped) return;
      for (const event of events) {
        if (initialized && !seen.has(event.id) && enabled && event.kind === 'conductor' && event.notify === true) deliver(event);
        seen.add(event.id);
      }
      initialized = true;
      if (seen.size > 1000) { seen.clear(); for (const event of events) seen.add(event.id); }
    } catch { /* Reconnect on the next poll; never turn network errors into completion. */ }
    finally { busy = false; }
  }
  const timer = setInterval(poll, interval); timer.unref?.(); poll();
  return { poll, stop() { stopped = true; clearInterval(timer); } };
}
module.exports = { watchActivity };
