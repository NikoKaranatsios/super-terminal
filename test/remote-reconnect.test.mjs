import test from 'node:test';
import assert from 'node:assert/strict';
import {agentListenPort,remoteBridgeAddress} from '../server/agent-platform.mjs';
import {reconnectRemote} from '../server/remote-reconnect.mjs';

const session = {id:'abcdef12-reconnect',kind:'managed',host:'fixture-host',tmuxName:'fixture-owned',
  remoteUser:'fixture-owner',agentToken:'fixture-token'};
const port = 1234;
const agentPort = 4321;
const bridgeInstance = 'current-fixture-instance';

function fixture({pane = 'zsh\t100', instance = bridgeInstance} = {}) {
  const calls = [];
  const options = {
    hosts:['fixture-host'],root:'/fixture',port,agentPort,bridgeInstance,
    async runner(bin, args) {
      calls.push([bin,...args]);
      if (bin === 'ps') return {stdout:'100 1 zsh'};
      if (args.at(-1).includes('bridge_check')) return {stdout:instance};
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
  return {calls,options};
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
  assert.match(probe.at(-1), /bridge_check/);
  assert.match(probe.at(-1), /127\.0\.0\.1:4321/);
  assert.doesNotMatch(probe.at(-1), /fixture-token/);
});

test('remote reconnect verifies new transports and refuses uninspectable wrappers', async () => {
  const absent = fixture({pane:''});
  assert.equal((await reconnectRemote(session,absent.options)).ok,true);
  assert.equal(absent.calls.at(-2)[0],'new-session');
  assert.match(absent.calls.at(-1).at(-1), /bridge_check/);

  const stale = fixture({pane:'',instance:'previous-fixture-instance'});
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
  assert.match(calls.at(-1).at(-1), /bridge_check/);
  assert.ok(!calls.some(([command])=>command==='prepare-bridge' || command==='respawn-pane'));
});

test('a surviving SSH transport pointing at a previous backend instance is not accepted', async () => {
  const {calls,options} = fixture({pane:'ssh',instance:'previous-fixture-instance'});
  await assert.rejects(reconnectRemote(session,options), /existing SSH transport could not reach this backend/);
  assert.match(calls.at(-1).at(-1), /bridge_check/);
  assert.ok(!calls.some(([command])=>command==='prepare-bridge' || command==='respawn-pane'));
});
