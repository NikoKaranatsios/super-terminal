import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {agentListenPort,remoteBridgeAddress} from '../server/agent-platform.mjs';
import {reconnectRemote} from '../server/remote-reconnect.mjs';

const session = {id:'abcdef12-reconnect',kind:'managed',host:'fixture-host',tmuxName:'fixture-owned',
  remoteUser:'fixture-owner',agentToken:'fixture-token'};
const port = 1234;
const agentPort = 4321;
const bridgeSecret = 'current-fixture-secret';
const run = promisify(execFile);

// Run the exact SSH probe with real HTTP serialization over an isolated
// socket pair. A fixture occupies the forwarded port without an SSH server.
const probeFixture = `import contextlib, hmac, http.client, http.server, io, json, pathlib, shlex, socket, sys, tempfile, threading
from unittest.mock import patch

command, secret, token = sys.argv[1:]
python, isolated, execute, script, *args = shlex.split(shlex.split(command)[-1])
assert [python, isolated, execute] == ['python3', '-I', '-c']
agent, port, host, wait, *challenge = args
requests = []

class Listener(http.server.BaseHTTPRequestHandler):
    def reply(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        requests.append([self.command, self.path, dict(self.headers), body.decode()])
        nonce = self.headers.get('X-Super-Terminal-Nonce', '')
        proof = hmac.new(secret.encode(), nonce.encode(), 'sha256').hexdigest() if secret else (challenge or [''])[-1]
        self.send_response(200)
        self.send_header('Content-Length', str(len(proof)))
        self.end_headers()
        self.wfile.write(proof.encode())

    do_GET = do_POST = reply
    log_message = lambda *args: None

def connect(connection):
    assert (connection.host, connection.port) == ('127.0.0.1', int(port))
    connection.sock, listener = socket.socketpair()
    worker = threading.Thread(target=Listener, args=(listener, None, None), daemon=True)
    worker.start()

output = io.StringIO()
with tempfile.TemporaryDirectory() as temp:
    home = pathlib.Path(temp)
    directory = home / '.super-terminal'
    directory.mkdir()
    (directory / ('agent-' + agent + '.json')).write_text(json.dumps({
        'id': agent, 'url': 'http://127.0.0.1:' + port, 'hostHeader': host, 'token': token
    }))
    sys.argv = [execute, *args]
    with patch.object(pathlib.Path, 'home', return_value=home), patch.object(http.client.HTTPConnection, 'connect', connect), contextlib.redirect_stdout(output):
        try:
            exec(script)
        except SystemExit as result:
            code = result.code
print(json.dumps([code, output.getvalue(), requests]))
`;

function fixture({pane = 'zsh\t100', listenerSecret = bridgeSecret, remoteToken = session.agentToken} = {}) {
  const calls = [];
  const requests = [];
  const options = {
    hosts:['fixture-host'],root:'/fixture',port,agentPort,bridgeSecret,
    async runner(bin, args) {
      calls.push([bin,...args]);
      if (bin === 'ps') return {stdout:'100 1 zsh'};
      if (args.at(-1).includes('python3')) {
        const {stdout} = await run('python3', ['-I','-c',probeFixture,args.at(-1),listenerSecret,remoteToken], {timeout:5000});
        const [code, proof, received] = JSON.parse(stdout);
        requests.push(...received);
        if (code !== 0) throw new Error('Fixture probe failed.');
        return {stdout:proof};
      }
      return {stdout:''};
    },
    async mux(args) {
      calls.push(args);
      if (args[0] === 'display-message' && !pane) throw Error("can't find session");
      return {stdout:pane};
    },
    async bridge(agent, root, ownerPort, scopedPort) {
      calls.push(['prepare-bridge']);
      assert.equal(agent,session);
      assert.equal(root,'/fixture');
      assert.equal(ownerPort,port);
      assert.equal(scopedPort,agentPort);
      return remoteBridgeAddress(agent.id, scopedPort);
    }
  };
  return {calls,options,requests};
}

test('SSH uses a fixed scoped listener even with a custom owner port', () => {
  assert.equal(agentListenPort(1234,undefined,true),4317);
  assert.equal(agentListenPort(4319,undefined,true),4317);
  assert.equal(agentListenPort(1234,'4321',true),4321);
  assert.equal(agentListenPort(1234,undefined,false),0);
  assert.throws(()=>agentListenPort(1234,'0',true), /fixed SUPER_TERMINAL_AGENT_PORT/);
  assert.throws(()=>agentListenPort(1234,'1234',true), /distinct loopback ports/);
});

test('remote reconnect checks original work and verifies the reattached helper without launching a provider', async () => {
  const {calls,options} = fixture();
  assert.equal((await reconnectRemote(session,options)).ok,true);
  assert.match(calls[0].at(-1), /has-session/);
  const [respawn, probe] = calls.slice(-2);
  assert.equal(respawn[0],'respawn-pane');
  assert.match(respawn.at(-1), /attach-session/);
  assert.doesNotMatch(respawn.at(-1), /codex|claude|grok|tmux new-session/);
  assert.match(respawn.at(-1), /ExitOnForwardFailure=yes/);
  assert.match(probe.at(-1), /\/api\/agent\/probe/);
  assert.match(probe.at(-1), /127\.0\.0\.1:4321/);
  assert.doesNotMatch(probe.at(-1), /fixture-token/);
});

test('remote reconnect verifies new transports and refuses uninspectable wrappers', async () => {
  const absent = fixture({pane:''});
  assert.equal((await reconnectRemote(session,absent.options)).ok,true);
  assert.equal(absent.calls.at(-2)[0],'new-session');
  assert.match(absent.calls.at(-1).at(-1), /\/api\/agent\/probe/);

  const stale = fixture({pane:'',listenerSecret:'previous-fixture-secret'});
  await assert.rejects(reconnectRemote(session,stale.options), /reattached SSH transport could not be verified/);

  const {options} = fixture();
  await assert.rejects(reconnectRemote(session,{...options,runner:async()=>({stdout:''})}), /Cannot inspect/);
});

test('remote absence, revoked enrollment and existing SSH never launch another provider or tunnel', async () => {
  const {calls,options} = fixture({pane:'ssh'});
  await assert.rejects(reconnectRemote({...session,enrollmentRevokedAt:'revoked'},options), /enrollment ended/);
  await assert.rejects(reconnectRemote(session,{...options,runner:async()=>{throw new Error('Missing remote session');}}), /Missing remote session/);
  assert.deepEqual(calls,[]);
  assert.match((await reconnectRemote(session,options)).result, /still connected/);
  assert.match(calls.at(-1).at(-1), /\/api\/agent\/probe/);
  assert.ok(!calls.some(([command])=>command==='prepare-bridge' || command==='respawn-pane'));
});

test('a surviving SSH transport pointing at a previous backend instance is not accepted', async () => {
  const {calls,options} = fixture({pane:'ssh',listenerSecret:'previous-fixture-secret'});
  await assert.rejects(reconnectRemote(session,options), /existing SSH transport could not reach this backend/);
  assert.match(calls.at(-1).at(-1), /\/api\/agent\/probe/);
  assert.ok(!calls.some(([command])=>command==='prepare-bridge' || command==='respawn-pane'));
});

test('an unrelated listener on the remote loopback port never receives the agent bearer', async () => {
  const {options,requests} = fixture({pane:'ssh',listenerSecret:''});
  await assert.rejects(reconnectRemote(session,options), /existing SSH transport could not reach this backend/);
  assert.equal(requests.length, 1);
  const [method, path, headers, body] = requests[0];
  assert.equal(method,'GET');
  assert.equal(path,'/api/agent/probe');
  assert.equal(body,'');
  assert.match(headers['X-Super-Terminal-Nonce'], /^[0-9a-f]{64}$/);
  assert.ok(!Object.keys(headers).some(name=>name.toLowerCase()==='x-super-terminal-agent'));
  assert.ok(!JSON.stringify(requests).includes(session.agentToken));
});

test('a verified backend still requires the current remote helper credential', async () => {
  const {options,requests} = fixture({pane:'ssh',remoteToken:'stale-fixture-token'});
  await assert.rejects(reconnectRemote(session,options), /existing SSH transport could not reach this backend/);
  assert.equal(requests.length, 1);
  assert.ok(!JSON.stringify(requests).includes('stale-fixture-token'));
});
