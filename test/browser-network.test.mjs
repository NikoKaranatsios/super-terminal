import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {once} from 'node:events';
import {browserDestination, startBrowserProxy} from '../server/browser-network.mjs';

test('browser DNS rejects private, link-local, mapped and mixed answers', {timeout:5000}, async () => {
  const lookup = async host => ({
    'global.test':[{address:'93.184.216.34'},{address:'2606:4700::1111'}],
    'mixed.test':[{address:'93.184.216.34'},{address:'169.254.169.254'}],
    'empty.test':[]
  })[host];
  const blockedPorts = () => [4319,4317];
  const defaultPolicy = browserDestination({blockedPorts,lookup});
  for (const host of ['localhost','127.2.3.4','10.0.0.1','192.168.0.2','172.31.1.1','169.254.169.254',
    '100.64.0.1','::1','::','fe80::1','fc00::1','::ffff:127.0.0.1','2001:db8::1','mixed.test','empty.test']) {
    await assert.rejects(defaultPolicy(host,80), /destination blocked/);
  }
  assert.equal(await defaultPolicy('global.test',443),'93.184.216.34');
  assert.equal(await defaultPolicy('2606:4700::1111',443),'2606:4700::1111');
  const development = browserDestination({blockedPorts,lookup,allowPrivate:true});
  assert.equal(await development('127.0.0.1',3000),'127.0.0.1');
  await assert.rejects(development('127.0.0.1',4319), /control service/);
  await assert.rejects(development('127.0.0.1',4317), /control service/);
});

test('the proxy pins each request and denies private HTTP, CONNECT, and upgrades by default', {timeout:5000}, async t => {
  const upstream = http.createServer((req,res) => res.end(req.headers.host));
  await new Promise(resolve => upstream.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const port = upstream.address().port;
  const options = {blockedPorts:()=>[],lookup:async()=>[{address:'127.0.0.1'}]};
  const defaultProxy = await startBrowserProxy(browserDestination(options));
  t.after(() => defaultProxy.close());
  const devProxy = await startBrowserProxy(browserDestination({...options,allowPrivate:true}));
  t.after(() => devProxy.close());
  const raw = async (proxy, request) => {
    const socket = net.connect(Number(new URL(proxy.url).port),'127.0.0.1');
    socket.setTimeout(2000,()=>socket.destroy(new Error('Fixture socket timed out')));
    socket.write(request);
    let response='';
    socket.on('data',chunk=>{response+=chunk;});
    await once(socket,'close');
    return response;
  };
  const host = 'fixture.test:'+port;
  const request = `GET http://${host}/ HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`;
  assert.equal(await raw(defaultProxy,request),'');
  assert.match(await raw(devProxy,request), new RegExp(host+'$|'+host+'\\r\\n'));
  assert.match(await raw(defaultProxy,`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n\r\n`), / 403 Forbidden/);
  assert.equal(await raw(defaultProxy,`GET ws://${host}/ HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`),'');
});
