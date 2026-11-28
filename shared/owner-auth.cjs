const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const ownerPort = 4319;
const legacyAgentPort = 4317;
const credentialPath = (root, port) => path.join(root, `owner-${port}.token`);

function writeOwnerToken(root, port, token) {
  const file = credentialPath(root, port);
  const pending = file + '.' + randomUUID();
  try {
    fs.writeFileSync(pending, token + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(pending, file);
  } finally {
    fs.rmSync(pending, { force: true });
  }
}

function readOwnerToken(root, port) {
  const file = fs.openSync(credentialPath(root, port), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600 || stat.size !== 65) {
      throw new Error('The owner credential must be a private 0600 file owned by the current user.');
    }
    const token = fs.readFileSync(file, 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid local owner credential.');
    return token;
  } finally {
    fs.closeSync(file);
  }
}

module.exports = { ownerPort, legacyAgentPort, writeOwnerToken, readOwnerToken };
