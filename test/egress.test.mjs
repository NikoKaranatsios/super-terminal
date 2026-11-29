import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {Duplex, PassThrough} from 'node:stream';
import {createProxy, destination} from '../runtime/egress.mjs';

function lengthPrefix(bytes) {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function clientHello(hostname, {greaseEch = false} = {}) {
  const extensions = [];
  if (hostname) {
    const entry = Buffer.concat([Buffer.of(0), lengthPrefix(Buffer.from(hostname))]);
    extensions.push(Buffer.of(0, 0), lengthPrefix(lengthPrefix(entry)));
  }
  if (greaseEch) {
    const echOuter = Buffer.concat([
      Buffer.of(0, 0, 1, 0, 1, 42), // Outer type, HPKE suite, config ID.
      lengthPrefix(Buffer.alloc(32, 0x23)), lengthPrefix(Buffer.alloc(144, 0x45))
    ]);
    extensions.push(Buffer.of(0xfe, 0x0d), lengthPrefix(echOuter));
  }
  const body = Buffer.concat([
    Buffer.of(3, 3), Buffer.alloc(32), Buffer.of(0, 0, 2, 0x13, 1, 1, 0),
    lengthPrefix(Buffer.concat(extensions))
  ]);
  const header = Buffer.alloc(4);
  header[0] = 1;
  header.writeUIntBE(body.length, 1, 3);
  return Buffer.concat([header, body]);
}

const record = payload => Buffer.concat([Buffer.of(22, 3, 3), lengthPrefix(payload)]);

test('team CONNECT accepts ECH GREASE and enforces outer SNI before connecting', {timeout:12000}, async t => {
  const allowed = new Set(['allowed.test', 'also-allowed.test']);
  const hello = clientHello('ALLOWED.test', {greaseEch:true});
  const records = [record(hello.subarray(0, 2)), record(hello.subarray(2))];
  const tail = Buffer.of(23, 3, 3, 0, 1, 0);
  const expected = Buffer.concat([...records, tail]);
  const connections = [];
  t.mock.method(net, 'connect', (port, ip, connected) => {
    connections.push({port, ip});
    let received = Buffer.alloc(0);
    const socket = new Duplex({
      read(){},
      write(chunk, _encoding, callback) {
        received = Buffer.concat([received, chunk]);
        if (received.length >= expected.length) {
          this.push(received);
          this.push(null);
        }
        callback();
      }
    });
    socket.setTimeout = () => {};
    queueMicrotask(connected);
    return socket;
  });
  const proxy = createProxy(allowed, {authorize:(host, port) =>
    destination(host, port, allowed, async () => [{address:'93.184.216.34'}])});

  async function tunnel(connectHost, fragments, {pipeline = false} = {}) {
    const reply = new PassThrough();
    const socket = new Duplex({
      read(){},
      write(chunk, _encoding, callback) { reply.write(chunk, callback); },
      final(callback) { reply.end(callback); },
      destroy(error, callback) { reply.end(); callback(error); }
    });
    try {
      proxy.emit('connection', socket);
      const header = Buffer.from(`CONNECT ${connectHost}:443 HTTP/1.1\r\nHost: ${connectHost}:443\r\n\r\n`);
      const firstReply = once(reply, 'data');
      const ended = once(reply, 'end');
      const response = [];
      reply.on('data', bytes => response.push(bytes));
      socket.push(pipeline ? Buffer.concat([header, fragments[0]]) : header);
      const [first] = await firstReply;
      if (first.toString().startsWith('HTTP/1.1 200')) {
        for (const fragment of fragments.slice(pipeline ? 1 : 0)) {
          socket.push(fragment);
          await new Promise(resolve => setImmediate(resolve));
        }
      }
      await ended;
      return Buffer.concat(response);
    } finally { socket.destroy(); }
  }

  const established = Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n');
  for (const rejected of [
    record(clientHello('unlisted.test')),
    record(clientHello('also-allowed.test')),
    record(clientHello()),
    record(clientHello('unlisted.test', {greaseEch:true})),
    record(clientHello(undefined, {greaseEch:true})),
    Buffer.from('GET / HTTP/1.1\r\n\r\n'),
    Buffer.of(22, 3, 3, 0xff, 0xff)
  ]) {
    assert.deepEqual(await tunnel('allowed.test', [rejected]), established);
    assert.equal(connections.length, 0);
  }
  assert.match((await tunnel('unlisted.test', [record(clientHello('unlisted.test'))])).toString(), /^HTTP\/1\.1 403/);
  assert.equal(connections.length, 0);

  const [first, second] = records;
  assert.deepEqual(
    await tunnel('allowed.test', [first.subarray(0, 3), first.subarray(3), second.subarray(0, 6),
      Buffer.concat([second.subarray(6), tail])], {pipeline:true}),
    Buffer.concat([established, expected])
  );
  assert.deepEqual(connections, [{port:443, ip:'93.184.216.34'}]);
});
