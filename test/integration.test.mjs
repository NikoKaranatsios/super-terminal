import ownerAuth from '../shared/owner-auth.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { createStore } from '../server/core.mjs';
const persistedState = dir => createStore(dir).state;

test('real PTYs, persistent sessions, scoped mailboxes, and isolated browsers', { timeout: 90000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-terminal-integration-'));
  const testSocket = 'super-terminal-test-' + path.basename(dir);
  const listener = http.createServer();
  const sockets = [];
  let child, childExited;
  t.after(async () => {
    let deadline;
    try {
      listener.close();
      for (const socket of sockets) socket.terminate();
      if (child) {
        // The service's own shutdown timer cannot run if its event loop stalls.
        deadline = setTimeout(() => {
          if (child.kill('SIGKILL')) t.diagnostic('Integration service needed SIGKILL to exit');
        }, 5000);
        child.kill('SIGTERM');
        await childExited;
      }
    } finally {
      clearTimeout(deadline);
      child?.stderr.destroy();
      // Production shutdown preserves tmux. Tests must remove their own server.
      try { execFileSync('tmux',['-L',testSocket,'kill-server'],{stdio:'ignore',timeout:3000,killSignal:'SIGKILL'}); }
      catch {}
      finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening', { signal: t.signal });
  const port = listener.address().port;
  await new Promise(r => listener.close(r));
  const base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server/index.mjs'], { env: { ...process.env, PORT: String(port), SUPER_TERMINAL_DATA: dir, SUPER_TERMINAL_SOCKET: testSocket, SUPER_TERMINAL_TEST: '1', SUPER_TERMINAL_BROWSER_ALLOW_PRIVATE: '1', CODEX_HOME:path.join(dir,'provider-codex'),CLAUDE_CONFIG_DIR:path.join(dir,'provider-claude'),GROK_HOME:path.join(dir,'provider-grok') }, stdio: ['ignore', 'ignore', 'pipe'] });
  childExited = new Promise(resolve => {
    // A descendant may keep stderr open after the service exits.
    child.once('exit', resolve);
    child.once('close', resolve); // Also covers failure to spawn.
  });
  child.on('error', error => { logs += error.message; });
  let logs = ''; child.stderr.on('data', d => { logs += d; });
  let auth;
  const api = async (url, method = 'GET', body, signal = t.signal) => {
    const response = await fetch(base + '/api' + url, { method, signal, headers: { 'x-super-terminal': auth, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  };
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(base + '/desktop-health');
      auth = ownerAuth.readOwnerToken(dir, port);
      if (auth) break;
    } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(auth, logs);
  execFileSync('tmux',['-L',testSocket,'new-session','-d','-s','untracked-fixture','-c',dir],{stdio:'ignore'});
  await t.test('Conductor settings are available without session setup and persist per working session',async()=>{
    await api('/coordinator/settings','PATCH',{settings:{model:'fixture-chat',access:'full',skills:true}});
    assert.equal((await api('/state')).coordinator.settings.model,'fixture-chat');
    const work=await api('/work-sessions','POST',{title:'Settings fixture',topics:''});
    await api('/coordinator/settings','PATCH',{workSessionId:work.id,settings:{model:'fixture-session',reasoningEffort:'high',access:'workspace',skills:false}});
    const state=await api('/state');assert.equal(state.workSessions.find(s=>s.id===work.id).conductorSettings.model,'fixture-session');assert.equal(state.coordinator.settings.model,'fixture-chat');
    const bad=await fetch(base+'/api/coordinator/settings',{method:'PATCH',headers:{'x-super-terminal':auth,'content-type':'application/json'},body:JSON.stringify({workSessionId:work.id,settings:{model:'bad model',access:'full'}})});
    assert.equal(bad.status,400);
    const persisted=persistedState(dir);
    assert.equal(persisted.workSessions.find(s=>s.id===work.id).conductorSettings.access,'workspace');
  });
  await t.test('blocks other websites, unknown hosts and unauthenticated clients', async () => {
    assert.equal((await fetch(base + '/api/state')).status, 403);
    const browserBootstrap=await fetch(base,{headers:{'x-super-terminal-browser':'1'}});
    assert.equal(browserBootstrap.status,403);assert.doesNotMatch(await browserBootstrap.text(),/super-terminal-token/);
    assert.equal((await fetch(base, { headers: { Origin: 'https://evil.example' } })).status, 403);
    const forgedHostStatus = await new Promise((resolve, reject) => {
      const r = http.get(base, { headers: { Host: 'evil.example' } }, response => { response.resume(); resolve(response.statusCode); });
      r.on('error', reject);
    });
    assert.equal(forgedHostStatus, 403);
    assert.equal((await fetch(base + '/api/sessions', { method: 'POST', headers: { 'x-super-terminal': auth, 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'shell', host: 'unapproved.example' }) })).status, 400);
    const ws = new WebSocket(base.replace('http', 'ws') + '/terminal?token=' + auth, { origin: 'https://evil.example' });
    const code = await new Promise(resolve => { ws.on('unexpected-response', (_, res) => { resolve(res.statusCode); ws.terminate(); }); ws.on('error', () => {}); });
    assert.equal(code, 403);
  });
  const peers = await api('/teams','POST',{name:'Test peers',mission:'Synthetic shared fixture',cwd:dir,host:'local'});
  const one = await api('/sessions', 'POST', { provider: 'shell', cwd: dir, title: 'test-one', teamId:peers.id });
  const two = await api('/sessions', 'POST', { provider: 'shell', cwd: dir, title: 'test-two', teamId:peers.id });
  assert.equal(one.agentToken, undefined);
  function attach(id) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(base.replace('http', 'ws') + '/terminal?token=' + auth + '&id=' + id, { origin: base });
      sockets.push(ws); let output = '';
      ws.on('message', raw => {
        const m = JSON.parse(raw);
        if (m.type === 'output') output += m.data;
        if (m.type === 'error') reject(new Error(m.message));
        if (m.type === 'ready') resolve({ ws, output: () => output });
      });
      ws.on('error', reject);
    });
  }
  await t.test('untracked terminals on the app socket are discoverable and directly interactive',async()=>{
    const session=(await api('/state')).sessions.find(s=>s.kind==='tmux'&&s.title.startsWith('untracked-fixture'));
    assert.ok(session,'a missing app record must not hide a live tmux session');assert.match(session.id,/^tmux:managed:%/);assert.equal(session.socket,testSocket);
    const terminal=await attach(session.id);
    terminal.ws.send(JSON.stringify({type:'input',data:"printf 'UNTRACKED_%s_OK\\n' input\r"}));
    for(let attempt=0;attempt<40&&!terminal.output().includes('UNTRACKED_input_OK');attempt++)await new Promise(r=>setTimeout(r,50));
    assert.match(terminal.output(),/UNTRACKED_input_OK/);terminal.ws.close();
    assert.equal(execFileSync('tmux',['-L',testSocket,'has-session','-t','untracked-fixture'],{encoding:'utf8'}),'');
  });
  await t.test('PTY input executes, resize works, and shell survives detach', async () => {
    const first = await attach(one.id);
    first.ws.send(JSON.stringify({ type: 'resize', cols: 90, rows: 26 }));
    first.ws.send(JSON.stringify({ type: 'input', data: "export ST_TEST_MARKER=persisted; printf '\\nPTY_%s_OK\\n' live\r" }));
    for (let i = 0; i < 60 && !first.output().includes('PTY_live_OK'); i++) await new Promise(r => setTimeout(r, 100));
    assert.match(first.output(), /PTY_live_OK/);
    first.ws.close();
    await new Promise(r => setTimeout(r, 150));
    const next = await attach(one.id);
    next.ws.send(JSON.stringify({ type: 'input', data: "printf '\\nSTATE_%s_OK\\n' \"$ST_TEST_MARKER\"\r" }));
    for (let i = 0; i < 60 && !next.output().includes('STATE_persisted_OK'); i++) await new Promise(r => setTimeout(r, 100));
    assert.match(next.output(), /STATE_persisted_OK/);
  });
  await t.test('agent tokens can message peers but cannot control terminals', async () => {
    const privateState = persistedState(dir);
    const token = privateState.sessions.find(s => s.id === one.id).agentToken;
    const agent = async body => {
      const r = await fetch(base + '/api/agent', { method: 'POST', headers: { 'x-super-terminal-agent': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, data: await r.json() };
    };
    assert.equal((await agent({ command: 'peers' })).data.peers[0].id, two.id);
    assert.equal((await agent({ command: 'send', to: two.id, message: 'Test handoff' })).status, 200);
    assert.equal((await fetch(base + '/api/state', { headers: { 'x-super-terminal-agent': token } })).status, 403);
    await api('/sessions/' + two.id, 'PATCH', { group: 'Other group' });
    assert.equal((await agent({ command: 'send', to: two.id, message: 'Must be blocked' })).status, 400);
    await api('/context', 'PUT', { group: 'Test peers', content: 'Shared test context' });
    assert.equal((await agent({ command: 'context' })).data.content, 'Shared test context');
  });
  await t.test('each browser owns separate cookies and returns screenshots', { timeout: 60000 }, async browserTest => {
    const action = (session, input) => api('/browser/' + session.id, 'POST', input, browserTest.signal);
    const fixture = http.createServer((req, res) => {
      if(req.url==='/redirect-chain'){res.writeHead(302,{Location:'/redirect'});res.end();return;}
      if(req.url==='/redirect'){res.writeHead(302,{Location:base});res.end();return;}
      res.setHeader('Content-Type', 'text/html');
      if (req.url === '/set') res.setHeader('Set-Cookie', 'agent=one; Path=/');
      res.end(`<html><title>Isolation test</title><body><h1>${req.headers.cookie || 'clean profile'}</h1><button onclick="this.textContent='Clicked'">Test button</button><input id="field" aria-label="Test field"></body></html>`);
    });
    browserTest.after(() => new Promise(resolve => {
      fixture.close(resolve);
      fixture.closeAllConnections();
    }));
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening', { signal: browserTest.signal });
    const url = `http://127.0.0.1:${fixture.address().port}`;
    await action(one, { action: 'open', url: url + '/set' });
    const original = await action(one, { action: 'open', url });
    assert.match(original.snapshot, /agent=one/);
    const isolated = await action(two, { action: 'open', url });
    assert.match(isolated.snapshot, /clean profile/);
    const clicked = await action(two, { action: 'click', selector: 'role=button[name="Test button"]' });
    assert.match(clicked.snapshot, /Clicked/);
    await action(two, { action: 'fill', selector: '#field', text: 'Agent input' });
    const image = await action(two, { action: 'screenshot' });
    assert.ok(image.image.length > 1000);
    assert.match(Buffer.from(image.image, 'base64').subarray(1, 4).toString(), /PNG/);
    const forbidden = await fetch(base + '/api/browser/' + two.id, { method: 'POST', signal: browserTest.signal, headers: { 'x-super-terminal': auth, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'open', url: base }) });
    assert.equal(forbidden.status, 400, 'Agent browser must not load the dashboard bootstrap token');
    for(const blocked of [url+'/redirect',url+'/redirect-chain','file:///etc/hosts','javascript:alert(1)','data:text/html,blocked']){
      const response=await fetch(base+'/api/browser/'+two.id,{method:'POST',signal:browserTest.signal,headers:{'x-super-terminal':auth,'content-type':'application/json'},body:JSON.stringify({action:'open',url:blocked})});
      assert.equal(response.status,400,'Blocked browser URL: '+blocked);
    }
  });
  await t.test('teams launch role terminals and reuse duplicate running roles', async () => {
    const team=await api('/teams','POST',{name:'Verification team',mission:'Check local integration.',cwd:dir,host:'local'});
    const member=await api('/sessions','POST',{provider:'shell',cwd:dir,teamId:team.id});
    const briefing=await api('/teams/'+team.id+'/brief','POST',{});
    assert.equal(briefing.count,1);
    const launched=await api('/teams/'+team.id+'/start','POST',{roles:[{name:'Verifier',provider:'shell',assignment:'Verify.'}]});
    assert.equal(launched.launched.length,1);
    assert.equal(launched.errors.length,0);
    const duplicate=await fetch(base+'/api/teams/'+team.id+'/start',{method:'POST',headers:{'x-super-terminal':auth,'content-type':'application/json'},body:JSON.stringify({roles:[{name:'Verifier',provider:'shell'}]})});
    assert.equal(duplicate.status,200);
    const retried=await duplicate.json();
    assert.equal(retried.launched.length,0);
    assert.equal(retried.existing.length,1);
  });
  await t.test('concurrent team starts launch a role only once', async () => {
    const team = await api('/teams', 'POST', { name: 'Concurrent team', mission: 'Synthetic shell test', cwd: dir, host: 'local' });
    const start = () => fetch(base + '/api/teams/' + team.id + '/start', {
      method: 'POST', headers: { 'x-super-terminal': auth, 'content-type': 'application/json' },
      body: JSON.stringify({ roles: [{ name: 'Verifier', provider: 'shell' }] })
    });
    const results = await Promise.all([start(), start()]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 200]);
    const sessions = (await api('/state')).sessions.filter(s => s.group === team.name);
    assert.equal(sessions.length, 1);
  });
  await t.test('rejected updates leave session scope and progress unchanged', async () => {
    const reject = async (url, body) => assert.equal((await fetch(base + '/api' + url, {
      method: 'PATCH', headers: { 'x-super-terminal': auth, 'content-type': 'application/json' }, body: JSON.stringify(body)
    })).status, 400);
    const before = (await api('/state')).sessions.find(s => s.id === two.id);
    await reject('/sessions/' + two.id, { group: 'Should not change', scope: { workSessionId: 'missing' } });
    assert.equal((await api('/state')).sessions.find(s => s.id === two.id).group, before.group);
    const work = await api('/work-sessions', 'POST', { title: 'Atomic updates', topics: 'Project: Keep open' });
    await reject('/work-sessions/' + work.id, { title: 'Should not change', notes: 42 });
    await reject('/work-sessions/' + work.id + '/goals/' + work.projects[0].goals[0].id, { status: 'done', notes: 42 });
    const saved = (await api('/state')).workSessions.find(s => s.id === work.id);
    assert.equal(saved.title, 'Atomic updates');
    assert.equal(saved.projects[0].goals[0].status, 'todo');
  });
  await t.test('working sessions support scoped agents, progress, wrap-up and carry-forward', async () => {
    const work=await api('/work-sessions','POST',{title:'Verification work',topics:'Alpha: Finish API\nBeta: Verify interface'});
    const alpha=work.projects[0], beta=work.projects[1];
    await api('/work-sessions/'+work.id+'/projects/'+alpha.id,'PATCH',{cwd:dir});
    const scoped = await api('/sessions','POST',{provider:'shell',scope:{workSessionId:work.id,projectId:alpha.id,goalId:alpha.goals[0].id}});
    const privateState=persistedState(dir);
    const credential=privateState.sessions.find(s=>s.id===scoped.id).agentToken;
    const agent=async body=>{const r=await fetch(base+'/api/agent',{method:'POST',headers:{'x-super-terminal-agent':credential,'content-type':'application/json'},body:JSON.stringify(body)});return{status:r.status,data:await r.json()};};
    assert.equal((await agent({command:'peers'})).data.peers.length,0);
    assert.ok(!JSON.stringify((await agent({command:'context'})).data).includes('Beta'));
    assert.equal((await agent({command:'progress',goal:beta.goals[0].id,status:'done',notes:'Must be blocked'})).status,400);
    assert.equal((await agent({command:'progress',status:'done'})).status,400);
    assert.equal((await agent({command:'progress',status:'done',notes:'Verified in integration test.'})).data.status,'done');
    const wrapped=await api('/work-sessions/'+work.id,'PATCH',{status:'wrapped',notes:'Continue with Beta.'});
    assert.match(wrapped.summary,/1\/2 goals reported complete/);
    const next=await api('/work-sessions','POST',{title:'Next work',carryFrom:work.id,topics:''});
    assert.equal(next.projects.length,1);
    assert.equal(next.projects[0].name,'Beta');
    assert.equal(next.projects[0].goals[0].status,'todo');
  });
  await t.test('tasks are automatic, scoped, revisioned and shared with legacy goals', async () => {
    const work=await api('/work-sessions','POST',{title:'Task protocol fixture',topics:'Sample: Verify structured tasks'});
    const project=work.projects[0], goal=project.goals[0];
    const state=await api('/state');
    const canonical=state.tasks.find(task=>task.id===goal.id);
    assert.ok(state.projects.some(p=>p.id===canonical.projectId));
    await api('/work-sessions/'+work.id+'/projects/'+project.id,'PATCH',{cwd:dir});
    const scoped = await api('/sessions','POST',{provider:'shell',scope:{workSessionId:work.id,projectId:project.id,goalId:goal.id}});
    const stored=persistedState(dir);
    const token=stored.sessions.find(s=>s.id===scoped.id).agentToken;
    const agent=async body=>{
      const response=await fetch(base+'/api/agent',{method:'POST',headers:{'x-super-terminal-agent':token,'content-type':'application/json'},body:JSON.stringify(body)});
      return {status:response.status,data:await response.json()};
    };
    const input={command:'task',operation:'create',clientKey:'verify-retry',eventId:'create-once',title:'Check retry handling',status:'doing'};
    const first=await agent(input),again=await agent(input);
    assert.equal(first.status,200,JSON.stringify(first.data));
    assert.equal(again.data.task.id,first.data.task.id);
    assert.equal(again.data.duplicate,true);
    assert.equal((await agent({...input,title:'Changed payload'})).status,400);
    const report=await agent({command:'task',taskId:first.data.task.id,eventId:'report-once',expectedRevision:1,status:'done',notes:'Verified the isolated retry fixture.'});
    assert.equal(report.status,200,JSON.stringify(report.data));
    assert.equal(report.data.task.revision,2);
    assert.equal((await agent({command:'task',taskId:first.data.task.id,eventId:'stale',expectedRevision:1,status:'doing'})).status,400);
    const noEvidence=await fetch(base+'/api/work-sessions/'+work.id+'/goals/'+goal.id,{method:'PATCH',headers:{'x-super-terminal':auth,'content-type':'application/json'},body:JSON.stringify({status:'done'})});
    assert.equal(noEvidence.status,400);
    const prompt=await api('/sessions/'+scoped.id+'/prompt','POST',{text:'Review the fixture at the next checkpoint.'});
    assert.equal(prompt.delivery,'queued');
  });
  await t.test('project contexts, explicit sharing, focus, receipts and project moves remain isolated',async()=>{
    const work=await api('/work-sessions','POST',{title:'Private mixed work',topics:'North: North only\nSouth: South only'});
    for (const project of work.projects) {
      const cwd=path.join(dir,project.id);fs.mkdirSync(cwd);
      await api('/work-sessions/'+work.id+'/projects/'+project.id,'PATCH',{cwd});
    }
    const state=await api('/state'), north=state.projects.find(p=>p.id===work.projects[0].canonicalProjectId),south=state.projects.find(p=>p.id===work.projects[1].canonicalProjectId);
    const a=await api('/sessions','POST',{provider:'shell',projectId:north.id}),b=await api('/sessions','POST',{provider:'shell',projectId:south.id});
    const stored=persistedState(dir);
    const agent=async(id,body)=>{
      const r=await fetch(base+'/api/agent',{method:'POST',headers:{'x-super-terminal-agent':stored.sessions.find(s=>s.id===id).agentToken,'content-type':'application/json'},body:JSON.stringify(body)});
      return {status:r.status,data:await r.json()};
    };
    await api('/context','PUT',{projectId:north.id,content:'NORTH_SECRET'});
    await api('/context','PUT',{projectId:south.id,content:'SOUTH_SECRET'});
    assert.equal((await agent(a.id,{command:'context'})).data.content,'NORTH_SECRET');
    assert.doesNotMatch(JSON.stringify((await agent(a.id,{command:'tasks'})).data),/South/);
    assert.equal((await agent(a.id,{command:'send',to:b.id,message:'Blocked'})).status,400);
    await api('/focus','POST',{agentId:a.id,viewId:a.id,windowId:'fixture'});
    assert.equal((await api('/state')).coordinator.focus.projectId,north.id);
    assert.equal((await agent(a.id,{command:'context'})).data.focus,undefined);
    const message=await api('/sessions/'+a.id+'/prompt','POST',{text:'Owner note'});
    assert.equal(message.delivery,'queued');
    assert.equal((await agent(a.id,{command:'ack',messageId:message.id})).status,400,'Unfetched mail cannot be acknowledged');
    assert.equal((await agent(b.id,{command:'ack',messageId:message.id})).status,400,'Only the recipient may acknowledge');
    assert.ok((await agent(a.id,{command:'inbox'})).data.messages.some(m=>m.id===message.id));
    assert.equal((await api('/messages?agentId='+a.id)).find(m=>m.id===message.id).delivery,'read');
    assert.equal((await agent(a.id,{command:'ack',message_id:message.id})).status,200);
    const acknowledged=(await api('/messages?agentId='+a.id)).find(m=>m.id===message.id);
    assert.equal(acknowledged.delivery,'acknowledged');
    assert.equal((await agent(a.id,{command:'ack',messageId:message.id})).status,200,'Acknowledgment is repeat safe');
    assert.equal((await api('/messages?agentId='+a.id)).find(m=>m.id===message.id).acknowledgedAt,acknowledged.acknowledgedAt);
    const team=await api('/teams','POST',{name:'Explicit share',mission:'Shared synthetic context',cwd:north.cwd,projectId:north.id});
    await api('/sessions/'+a.id,'PATCH',{teamId:team.id}); await api('/sessions/'+b.id,'PATCH',{teamId:team.id});
    assert.equal((await api('/state')).sessions.find(s=>s.id===b.id).projectId,south.id);
    assert.equal((await agent(a.id,{command:'send',to:b.id,message:'Explicit shared message'})).status,200);
    const moved=await api('/sessions/'+a.id+'/project','PATCH',{projectId:south.id});
    assert.equal(moved.session.contextIsolation,'restart-required'); assert.equal(moved.session.capabilities.mailbox,false);
    assert.equal(moved.session.capabilities.continuationHistoryId,null);
    assert.equal((await agent(a.id,{command:'context'})).status,400);
    assert.equal((await agent(a.id,{command:'inbox'})).status,400);
    assert.equal((await api('/state')).sessions.find(s=>s.id===a.id).status,'running','tracking move preserves process');
    const fresh=await api('/sessions','POST',{provider:'shell',projectId:south.id});
    assert.equal(fresh.contextIsolation,undefined);
    const manual=await api('/sessions/'+fresh.id+'/project','PATCH',{projectId:null});
    assert.equal(manual.session.projectId,null); assert.equal(manual.session.projectAssignment.source,'manual');
  });
  await t.test('continuous controls are persisted and process stop revokes enrollment', async () => {
    assert.equal((await api('/coordinator/control','POST',{state:'paused'})).state,'paused');
    assert.equal((await api('/state')).coordinator.loop.state,'paused');
    assert.equal((await api('/coordinator/control','POST',{state:'stopped'})).state,'stopped');
    const stored=persistedState(dir);
    const credential=stored.sessions.find(s=>s.id===two.id).agentToken;
    const stopped=await api('/sessions/'+two.id+'/control','POST',{state:'stopped'});
    assert.equal(stopped.state,'stopped',JSON.stringify(stopped));
    assert.equal(stopped.ok,true,JSON.stringify(stopped));
    const rejected=await fetch(base+'/api/agent',{method:'POST',headers:{'x-super-terminal-agent':credential,'content-type':'application/json'},body:JSON.stringify({command:'peers'})});
    assert.equal(rejected.status,403);
    const repeated=await api('/sessions/'+two.id+'/control','POST',{state:'stopped'});
    assert.equal(repeated.state,'stopped',JSON.stringify(repeated));
  });
});
