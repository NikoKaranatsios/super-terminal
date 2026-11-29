import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AgentBrowsers } from '../server/browsers.mjs';

const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture() {
  const context=new EventEmitter();let pages=[];
  Object.assign(context,{route:async()=>{},routeWebSocket:async()=>{},setDefaultTimeout(){},pages:()=>pages.filter(p=>!p.closed),newPage:async()=>{
    const page=new EventEmitter();Object.assign(page,{closed:false,isClosed:()=>page.closed,url:()=>page.address||'about:blank',goto:async url=>{page.address=url;},waitForLoadState:async()=>{},title:async()=>'',locator:()=>({ariaSnapshot:async()=>page.address||''}),close:async()=>{page.closed=true;page.emit('close');}});pages.push(page);context.emit('page',page);return page;
  },close:async()=>{for(const page of pages)await page.close();context.emit('close');context.closed=true;}});return context;
}
test('agent browser commands serialize per agent, recover page loss and preserve profiles',{timeout:5000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'st-browser-'));const contexts=[];
  const manager=new AgentBrowsers({root,launch:async()=>{const c=fixture();contexts.push(c);return c;}});
  const gate=deferred(),entered=deferred(),order=[];
  t.after(async()=>{
    gate.resolve();
    try { await manager.close(); } finally { fs.rmSync(root,{recursive:true,force:true}); }
  });
  const original=await manager.get('one');
  original.page.goto=async url=>{order.push(url);if(url.endsWith('/first')){entered.resolve();await gate.promise;}original.page.address=url;};
  const first=manager.action('one',{action:'open',url:'https://example.test/first'});await entered.promise;
  const second=manager.action('one',{action:'open',url:'https://example.test/second'});
  assert.equal((await manager.action('two',{action:'open',url:'https://example.test/independent'})).url,'https://example.test/independent');
  assert.deepEqual(order,['https://example.test/first']);gate.resolve();await first;await second;assert.equal(order.length,2);
  const popup=await original.context.newPage();await popup.goto('https://example.test/popup');assert.equal((await manager.action('one',{action:'snapshot'})).url,'https://example.test/popup');
  await popup.close();assert.equal((await manager.action('one',{action:'snapshot'})).url,'https://example.test/second');
  await original.page.close();await manager.action('one',{action:'open',url:'https://example.test/recovered'});
  await manager.action('one',{action:'close'});assert.equal(contexts[0].closed,true);assert.equal(fs.existsSync(path.join(root,'browsers','one')),true);
});
test('close waits for pending browser creation, launch failures are actionable',{timeout:5000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'st-browser-'));
  const gate=deferred(),context=fixture();const manager=new AgentBrowsers({root,launch:()=>gate.promise});
  const opening=manager.get('pending');let closed=false;const closing=manager.close().then(()=>closed=true);
  t.after(async()=>{
    gate.resolve(context);
    try { await Promise.allSettled([opening,closing]); } finally { fs.rmSync(root,{recursive:true,force:true}); }
  });
  await Promise.resolve();assert.equal(closed,false);
  gate.resolve(context);await opening;await closing;assert.equal(context.closed,true);await assert.rejects(manager.action('pending',{action:'snapshot'}),/shutting down/);
  const broken=new AgentBrowsers({root,launch:async()=>{throw Error('not installed');}});
  t.after(()=>broken.close());
  await assert.rejects(broken.action('failed',{action:'snapshot'}),/Install Chrome or set SUPER_TERMINAL_BROWSER/);assert.equal(broken.pending.size,0);
});
test('Chromium checks control redirects, subresources, and WebSockets through the proxy',{timeout:60000},async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'st-browser-boundary-'));
  let reached=0;
  const control=http.createServer((_req,res)=>{reached++;res.end('Control service');});
  control.on('upgrade',(_req,socket)=>{reached++;socket.destroy();});
  let controlUrl, manager;
  const fixture=http.createServer((req,res)=>{
    if(req.url==='/redirect'){res.writeHead(302,{Location:controlUrl});res.end();}
    else {res.setHeader('Content-Type','text/html');res.end(`<title>Fixture</title><body><img src="${controlUrl}/image">Allowed page</body>`);}
  });
  const defaults=new AgentBrowsers({root,allowPrivate:false});
  t.after(async()=>{
    const closeServer = server => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    try { await Promise.all([manager?.close(),defaults.close(),closeServer(control),closeServer(fixture)]); }
    finally { fs.rmSync(root,{recursive:true,force:true}); }
  });
  control.listen(0,'127.0.0.1');
  await once(control,'listening');
  controlUrl=`http://127.0.0.1:${control.address().port}`;
  fixture.listen(0,'127.0.0.1');
  await once(fixture,'listening');
  const fixtureUrl=`http://127.0.0.1:${fixture.address().port}`;
  manager=new AgentBrowsers({root,controlPort:control.address().port,allowPrivate:true});
  const blockedNavigation = /ERR_|interrupted by another navigation to "chrome-error:\/\/chromewebdata\//;
  await assert.rejects(defaults.action('default',{action:'open',url:fixtureUrl}), blockedNavigation);
  await manager.action('fixture',{action:'open',url:fixtureUrl});
  const {page,context}=await manager.get('fixture');
  await page.locator('img').evaluate(image=>image.decode().catch(()=>{}));
  const code=await page.evaluate(url=>new Promise((resolve,reject)=>{
    const socket=new WebSocket(url);
    socket.onclose=event=>resolve(event.code);
    setTimeout(()=>reject(Error('WebSocket close not observed')),3000);
  }),controlUrl.replace('http','ws'));
  assert.equal(code,1006);
  const redirected = await context.newPage();
  const denied = redirected.waitForEvent('requestfailed', request=>request.url()===controlUrl+'/');
  await Promise.all([denied, assert.rejects(redirected.goto(fixtureUrl+'/redirect'), blockedNavigation)]);
  await redirected.close();
  const opened=context.waitForEvent('page');
  const blocked=context.waitForEvent('requestfailed', request=>request.url()===controlUrl+'/');
  await page.evaluate(url=>{window.open(url);},fixtureUrl+'/redirect');
  const popup=await opened;
  await blocked;
  assert.equal(reached,0);
  await popup.close();
  assert.equal((await manager.action('fixture',{action:'snapshot'})).url,fixtureUrl+'/');
});
