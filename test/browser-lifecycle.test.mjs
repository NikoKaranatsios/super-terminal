import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { AgentBrowsers } from '../server/browsers.mjs';

for (const wholeServer of [false, true]) {
  test(`closing ${wholeServer ? 'the server' : 'a session'} waits for an in-flight browser launch`, { timeout: 5000 }, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'super-terminal-lifecycle-'));
    const started = Promise.withResolvers();
    const launch = Promise.withResolvers();
    const context = new EventEmitter();
    let closed = 0;
    Object.assign(context, {
      route: async () => {}, setDefaultTimeout() {}, pages: () => [new EventEmitter()],
      close: async () => { closed++; context.emit('close'); },
    });
    // CI installs Playwright under both the root and runtime. Inject the
    // launcher so this test cannot depend on which copy the manager resolves.
    const browsers = new AgentBrowsers({ root, launch: () => {
      started.resolve();
      return launch.promise;
    } });
    let shutdown;
    t.after(async () => {
      launch.resolve(context);
      try { await (shutdown || browsers.close()); }
      finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
    const opening = browsers.get('synthetic-session');
    await Promise.race([started.promise, opening.then(() => assert.fail('Browser opened before the test launcher ran.'))]);
    let done = false;
    if (wholeServer) shutdown = browsers.close();
    const closing = shutdown || browsers.action('synthetic-session', { action: 'close' });
    const closedEarly = closing.then(() => { done = true; });
    // Observe either rejection even if the assertion aborts the test first.
    const completed = Promise.all([opening, closedEarly]);
    completed.catch(() => {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(done, false, 'close must not report success while launch can still create a browser');
    launch.resolve(context);
    await completed;
    assert.equal(closed, 1);
    assert.equal(browsers.contexts.size, 0);
    if (wholeServer) await assert.rejects(browsers.get('another-session'), /shutting down/);
  });
}
