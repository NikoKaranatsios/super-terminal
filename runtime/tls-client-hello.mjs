const maxRecord = 16 * 1024;
const maxPeek = 64 * 1024;
const maxRecords = 32;

function invalidHello() {
  return new Error('Expected a TLS ClientHello with the CONNECT hostname in cleartext SNI.');
}

function serverName(hello) {
  let offset = 0;
  const take = length => {
    if (offset + length > hello.length) throw invalidHello();
    const value = hello.subarray(offset, offset + length);
    offset += length;
    return value;
  };
  const byte = () => take(1)[0];
  const word = () => take(2).readUInt16BE();
  take(2 + 32); // Legacy version and random.
  take(byte()); // Session ID.
  take(word()); // Cipher suites.
  take(byte()); // Compression methods.
  const extensionBytes = word();
  if (extensionBytes !== hello.length - offset) throw invalidHello();
  let name;
  while (offset < hello.length) {
    const type = word();
    const extension = take(word());
    // The outer name cannot establish the destination of an encrypted hello.
    if (type === 0xfe0d) throw invalidHello();
    if (type !== 0) continue;
    if (name !== undefined || extension.length < 6 || extension[2] !== 0 ||
        extension.readUInt16BE(0) !== extension.length - 2 ||
        extension.readUInt16BE(3) !== extension.length - 5) throw invalidHello();
    name = extension.toString('latin1', 5).toLowerCase();
    if (name.length > 253 || !name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      throw invalidHello();
    }
  }
  if (!name) throw invalidHello();
  return name;
}

// Read complete TLS records without putting the socket in flowing mode. The
// first handshake message may span records, and each record may span TCP reads.
export function peekClientHello(socket, head, hostname) {
  return new Promise((resolve, reject) => {
    const records = [];
    const fragments = [];
    const handshakeHeader = Buffer.alloc(4);
    let written = 0;
    let bytesRead = 0;
    let header;
    const timer = setTimeout(() => finish(invalidHello()), 5000);
    function finish(error) {
      clearTimeout(timer);
      socket.off('readable', read);
      socket.off('end', closed);
      socket.off('close', closed);
      if (error) reject(error);
      else resolve(records);
    }
    function closed() { finish(invalidHello()); }
    function read() {
      try {
        while (true) {
          if (!header) {
            header = socket.read(5);
            if (!header) return;
          }
          const length = header.readUInt16BE(3);
          if (header[0] !== 22 || header[1] !== 3 || !length || length > maxRecord ||
              bytesRead + 5 + length > maxPeek || records.length === maxRecords * 2) throw invalidHello();
          const payload = socket.read(length);
          if (!payload) return;
          records.push(header, payload);
          bytesRead += 5 + length;
          header = null;
          if (written < handshakeHeader.length) payload.copy(handshakeHeader, written);
          fragments.push(payload);
          written += length;
          if (handshakeHeader[0] !== 1) throw invalidHello();
          if (written < handshakeHeader.length) continue;
          const end = handshakeHeader.length + handshakeHeader.readUIntBE(1, 3);
          if (end > maxPeek) throw invalidHello();
          if (written < end) continue;
          const hello = Buffer.concat(fragments, written).subarray(handshakeHeader.length, end);
          if (serverName(hello) !== hostname.toLowerCase()) throw invalidHello();
          finish();
          return;
        }
      } catch (error) { finish(error); }
    }
    socket.once('end', closed);
    socket.once('close', closed);
    if (head.length) socket.unshift(head);
    socket.on('readable', read);
  });
}
