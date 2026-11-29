import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns/promises';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {peekClientHello} from './tls-client-hello.mjs';

// Check every IPv4 answer before pinning the connection to one address.
export function publicAddress(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a,b,c] = ip.split('.').map(Number);
  return !(a===0 || a===10 || a===127 || a>=224 || a===169&&b===254 ||
    a===172&&b>=16&&b<=31 || a===192&&([0,168].includes(b)||b===88&&c===99) ||
    a===100&&b>=64&&b<=127 || a===198&&([18,19].includes(b)||b===51&&c===100) ||
    a===203&&b===0&&c===113);
}

export async function destination(host, port, domains, lookup = dns.lookup) {
  if (!domains.has(host.toLowerCase()) || ![80,443].includes(Number(port))) throw new Error('Destination is outside the team’s network allowance.');
  const rows = await lookup(host, {all:true,family:4});
  if (!rows.length || rows.some(row => !publicAddress(row.address))) throw new Error('Private or reserved destination blocked.');
  return rows[0].address;
}

function target(value, protocols) {
  const url = new URL(value);
  if (!protocols.includes(url.protocol) || url.username || url.password) throw new Error('Invalid proxy destination.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return {url,host,port:Number(url.port || (url.protocol==='https:' ? 443 : 80))};
}

function httpHeaders(req, url) {
  const headers = {...req.headers,host:url.host};
  delete headers['proxy-authorization'];
  delete headers['proxy-connection'];
  return headers;
}

export function createProxy(domains, {authorize = (host, port) => destination(host, port, domains), browser = false} = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const {url,host,port} = target(req.url, ['http:']);
      const ip = await authorize(host, port);
      if (res.destroyed) return;
      const upstream = http.request({
        host:ip, port, agent:false, path:url.pathname+url.search, method:req.method, headers:httpHeaders(req,url), timeout:30000
      }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
      upstream.on('timeout', () => upstream.destroy());
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    } catch (error) {
      if (browser) res.destroy();
      else { res.writeHead(403); res.end(error.message); }
    }
  });
  server.on('connect', async (req, client, head) => {
    let upstream;
    let accepted = false;
    client.on('error', () => upstream?.destroy());
    client.on('close', () => upstream?.destroy());
    try {
      const {url,host,port} = target('https://'+req.url, ['https:']);
      if (url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid tunnel.');
      const ip = await authorize(host, port);
      if (client.destroyed) return;
      let buffered = [head];
      // Host browsers have an address policy and also use CONNECT for plain
      // WebSockets. The team gateway enforces the restricted hostname policy.
      if (!browser) {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        accepted = true;
        buffered = await peekClientHello(client, head, host);
        if (client.destroyed) return;
      }
      upstream = net.connect(port, ip, () => {
        if (!accepted) client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        for (const chunk of buffered) upstream.write(chunk);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.setTimeout(120000, () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      upstream.on('close', () => client.destroy());
    } catch {
      if (accepted) client.destroy();
      else client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });
  if (browser) server.on('upgrade', async (req, client, head) => {
    let upstream;
    client.on('error', () => upstream?.destroy());
    client.on('close', () => upstream?.destroy());
    try {
      const {url,host,port} = target(req.url, ['http:', 'ws:']);
      if (req.headers.upgrade?.toLowerCase() !== 'websocket') throw new Error('Invalid WebSocket request.');
      const ip = await authorize(host, port);
      if (client.destroyed) return;
      const request = http.request({
        host:ip, port, agent:false, path:url.pathname+url.search, method:'GET', headers:httpHeaders(req,url), timeout:30000
      });
      upstream = request;
      request.on('timeout', () => request.destroy());
      request.on('error', () => client.destroy());
      request.on('response', response => { response.resume(); client.destroy(); });
      request.on('upgrade', (response, socket, rest) => {
        upstream = socket;
        socket.on('error', () => client.destroy());
        socket.on('close', () => client.destroy());
        socket.setTimeout(120000, () => socket.destroy());
        const lines = response.rawHeaders.filter((_,index) => index%2===0)
          .map((name,index) => name+': '+response.rawHeaders[index*2+1]);
        client.write('HTTP/1.1 101 Switching Protocols\r\n'+lines.join('\r\n')+'\r\n\r\n');
        if (head.length) socket.write(head);
        if (rest.length) client.write(rest);
        client.pipe(socket);
        socket.pipe(client);
      });
      request.end();
    } catch { client.destroy(); }
  });
  return server;
}

export function teamBindAddress(subnet, interfaces = os.networkInterfaces()) {
  const [network, prefix] = String(subnet || '').split('/');
  if (!net.isIPv4(network) || !/^\d{1,2}$/.test(prefix || '') || Number(prefix)<1 || Number(prefix)>32) {
    throw new Error('An isolated team IPv4 subnet is required for gateway binding.');
  }
  const team = new net.BlockList();
  team.addSubnet(network, Number(prefix));
  const addresses = Object.values(interfaces).flat().filter(row => row.family==='IPv4' && !row.internal && team.check(row.address));
  if (addresses.length !== 1) throw new Error('Could not identify a unique team network interface.');
  return addresses[0].address;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const address = teamBindAddress(process.env.ST_TEAM_SUBNET);
  createProxy(new Set(JSON.parse(process.env.ST_ALLOWED_DOMAINS || '[]'))).listen(8080, address);
}
