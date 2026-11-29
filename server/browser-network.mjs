import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import {createProxy, publicAddress} from '../runtime/egress.mjs';

const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const reservedV6 = new net.BlockList();
for (const [network, prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]]) {
  reservedV6.addSubnet(network, prefix, 'ipv6');
}

function publicIP(address) {
  return publicAddress(address) || (net.isIPv6(address) &&
    globalV6.check(address,'ipv6') && !reservedV6.check(address,'ipv6'));
}

function localAddresses() {
  const addresses = new net.BlockList();
  for (const {address,family} of Object.values(os.networkInterfaces()).flat()) {
    if (net.isIP(address)) addresses.addAddress(address, family.toLowerCase());
  }
  return addresses;
}

export function browserDestination({blockedPorts, allowPrivate = false, lookup = dns.lookup}) {
  return async (host, port) => {
    if (blockedPorts().includes(port)) throw new Error('Agent browsers cannot access the control service.');
    if (!allowPrivate && /(?:^|\.)localhost\.?$/i.test(host)) throw new Error('Private or reserved browser destination blocked.');
    const rows = net.isIP(host) ? [{address:host}] : await lookup(host, {all:true});
    const local = allowPrivate ? null : localAddresses();
    if (!rows.length || rows.some(({address}) => {
      const family = net.isIP(address);
      return !family || (local && (!publicIP(address) || local.check(address,'ipv'+family)));
    })) {
      throw new Error('Private or reserved browser destination blocked.');
    }
    return rows[0].address;
  };
}

export async function startBrowserProxy(authorize) {
  const server = createProxy(null, {authorize,browser:true});
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  return {
    url: 'http://127.0.0.1:'+server.address().port,
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise(resolve => server.close(resolve));
    }
  };
}
