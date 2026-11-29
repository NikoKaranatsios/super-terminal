import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHmac,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {Duplex, PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket} from 'ws';
import ownerAuth from '../shared/owner-auth.cjs';
import {remoteBridgeAddress} from '../server/agent-platform.mjs';
import {agentAuthenticator,scopedAgentApp} from '../server/agent-ingress.mjs';

test('owner credential reads require a regular, user-only file', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-owner-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const token = randomBytes(32).toString('hex');
  const file = path.join(dir, 'owner-12345.token');
  ownerAuth.writeOwnerToken(dir, 12345, token);
  assert.ok(ownerAuth.readOwnerToken(dir, 12345) === token);
  fs.chmodSync(file, 0o644);
  assert.throws(() => ownerAuth.readOwnerToken(dir, 12345), /private 0600/);
  fs.renameSync(file, file + '.other');
  fs.symlinkSync(file + '.other', file);
  assert.throws(() => ownerAuth.readOwnerToken(dir, 12345), {code:'ELOOP'});
});

test('bootstrap is credential-free and reverse forwarding reaches only scoped agent routes', {timeout:15000}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-owner-scope-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const listeners = [http.createServer(), http.createServer()];
  for (const listener of listeners) await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const [port, agentPort] = listeners.map(listener => listener.address().port);
  await Promise.all(listeners.map(listener => new Promise(resolve => listener.close(resolve))));
  const id = 'abcdef12-fixture';
  const agentToken = randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    sessions:[{id,host:'remote-fixture',kind:'managed',provider:'shell',status:'running',agentToken}],hosts:['remote-fixture']
  }), {mode:0o600});
  const child = spawn(process.execPath, ['server/index.mjs'], {env:{
    ...process.env, PORT:String(port), SUPER_TERMINAL_AGENT_PORT:String(agentPort),
    SUPER_TERMINAL_DATA:dir, SUPER_TERMINAL_TEST:'1',
    SUPER_TERMINAL_SOCKET:path.basename(dir), CODEX_HOME:path.join(dir,'codex'),
    CLAUDE_CONFIG_DIR:path.join(dir,'claude'), GROK_HOME:path.join(dir,'grok')
  }, stdio:['ignore','ignore','pipe']});
  const exited = once(child, 'close');
  t.after(async () => { child.kill('SIGTERM'); await exited; });
  const owner = `http://127.0.0.1:${port}`;
  let token;
  for (let tries=0; tries<100 && !token; tries++) {
    try { token = ownerAuth.readOwnerToken(dir, port); }
    catch { if (child.exitCode !== null) break; await delay(50); }
  }
  assert.ok(token, 'Fixture service must publish its private credential');
  const page = await fetch(owner);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.equal(html.includes(token), false);
  assert.equal(html.includes('super-terminal-token'), false);
  for (const route of ['/desktop-health','/index.html','/app.js']) {
    assert.equal((await (await fetch(owner+route)).text()).includes(token), false);
  }
  assert.equal((await fetch(owner+'/api/state')).status, 403);
  assert.equal((await fetch(owner+'/api/state', {headers:{'x-super-terminal':token}})).status, 200);

  const forward = remoteBridgeAddress(id, agentPort);
  const target = forward.sshArgs.at(-1).split(':').slice(2).join(':');
  assert.equal(target, forward.hostHeader);
  assert.equal(target, `127.0.0.1:${agentPort}`);
  const scoped = 'http://'+target;
  const headers = {'x-super-terminal':token,'content-type':'application/json'};
  for (const [method, route] of [
    ['GET','/'], ['GET','/desktop-health'], ['GET','/app.js'], ['GET','/api/state'],
    ['POST','/api/sessions'], ['GET','/api/agent'], ['POST','/api/agent/../state']
  ]) {
    assert.equal((await fetch(scoped+route, {method,headers})).status, 404);
  }
  const socket = new WebSocket(`ws://${target}/terminal?id=${id}`, {origin:owner,handshakeTimeout:3000});
  const refused = await new Promise(resolve => {
    socket.once('error', () => resolve(true));
    socket.once('open', () => { socket.terminate(); resolve(false); });
  });
  assert.ok(refused, 'The scoped server must not upgrade terminal WebSockets');
  const call = extra => fetch(scoped+'/api/agent', {method:'POST',headers:{...headers,...extra},body:'{"command":"heartbeat"}'});
  assert.equal((await call()).status, 403, 'Owner credentials do not authenticate agent calls');
  assert.equal((await call({'x-super-terminal-agent':agentToken,origin:owner})).status, 403);
  const response = await call({'x-super-terminal-agent':agentToken});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).id, id);

  const probe = await fetch(scoped+'/api/agent/probe', {headers:{'x-super-terminal-nonce':'ab'.repeat(32)}});
  assert.equal(probe.status, 200);
  assert.equal(probe.headers.get('cache-control'), 'no-store');
  assert.match(await probe.text(), /^[a-f0-9]{64}$/);
});

test('the scoped listener signs valid reconnect challenges without accepting browser requests', async () => {
  const bridgeSecret = randomBytes(32);
  const server = http.createServer(scopedAgentApp({
    agentPort:()=>4317, bridgeSecret,
    authenticateAgent:()=>assert.fail('The probe needs no authentication'),
    handleAgent:()=>assert.fail('The probe grants no agent access')
  }));
  async function request(nonce, headers = []) {
    const reply = new PassThrough();
    const socket = new Duplex({
      read(){},
      write(chunk, _encoding, callback) { reply.write(chunk, callback); },
      final(callback) { reply.end(callback); }
    });
    const chunks = [];
    reply.on('data', bytes=>chunks.push(bytes));
    const ended = once(reply, 'end');
    try {
      server.emit('connection', socket);
      socket.push([
        'GET /api/agent/probe HTTP/1.1', 'Host: 127.0.0.1:4317', 'Connection: close',
        'X-Super-Terminal-Nonce: '+nonce, ...headers, '', ''
      ].join('\r\n'));
      await ended;
      return Buffer.concat(chunks).toString();
    } finally { socket.destroy(); }
  }
  const nonce = 'ab'.repeat(32);
  const [headers, proof] = (await request(nonce)).split('\r\n\r\n');
  assert.match(headers, /^HTTP\/1\.1 200/);
  assert.match(headers, /Cache-Control: no-store/i);
  assert.equal(proof, createHmac('sha256',bridgeSecret).update(nonce).digest('hex'));
  assert.match(await request('invalid'), /^HTTP\/1\.1 400/);
  assert.match(await request(nonce, ['Origin: http://127.0.0.1:1234']), /^HTTP\/1\.1 403/);
});

test('scoped ingress denies a context request revoked or stopped during body parsing', {timeout:5000}, async () => {
  for (const change of ['revoked','stopped']) {
    const agent = {id:'fixture',agentToken:'fixture-credential',status:'running'};
    const store = {state:{sessions:[agent],lifecycle:{}}};
    const server = http.createServer(scopedAgentApp({
      agentPort:()=>4317, authenticateAgent:agentAuthenticator(store), bridgeSecret:'fixture-secret',
      handleAgent:(_req, res)=>res.json({content:'Protected fixture context'})
    }));
    const reply = new PassThrough();
    const socket = new Duplex({
      read(){},
      write(chunk, _encoding, callback) { reply.write(chunk, callback); },
      final(callback) { reply.end(callback); }
    });
    try {
      server.emit('connection', socket);
      const body = '{"command":"context"}';
      const continued = once(reply, 'data');
      socket.push([
        'POST /api/agent HTTP/1.1', 'Host: 127.0.0.1:4317', 'Expect: 100-continue', 'Connection: close',
        'X-Super-Terminal-Agent: fixture-credential', 'Content-Type: application/json',
        'Content-Length: '+body.length, '', body.slice(0,-1)
      ].join('\r\n'));
      assert.match((await continued)[0].toString(), /^HTTP\/1\.1 100 Continue/);
      // Authentication has run, but the parser still needs the closing brace.
      if (change === 'revoked') {
        delete agent.agentToken;
        agent.enrollmentRevokedAt = 'revoked';
      } else {
        store.state.lifecycle[agent.id] = 'stopped';
      }
      const chunks = [];
      reply.on('data', bytes=>chunks.push(bytes));
      const ended = once(reply, 'end');
      socket.push(body.at(-1));
      await ended;
      const response = Buffer.concat(chunks).toString();
      assert.match(response, /^HTTP\/1\.1 403/);
      assert.doesNotMatch(response, /Protected fixture context/);
    } finally { socket.destroy(); }
  }
});
