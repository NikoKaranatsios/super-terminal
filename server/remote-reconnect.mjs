import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {run,env,quote,tmuxRun,home,shell} from './core.mjs';
import {prepareBridge,allowedHosts,remoteBridgeAddress} from './agent-platform.mjs';
import {activeAgent,bridgeProof} from './agent-ingress.mjs';
import {identifyTmuxPanes} from './discovery.mjs';
const locks=new Map();

// Pass only a hash of the expected backend proof to the remote command. After
// verification, return proof of the helper credential over SSH, never HTTP.
const bridgeProbe = `import hashlib, hmac, http.client, json, pathlib, sys, time
agent, port, host, wait, nonce, expected_hash = sys.argv[1:]
try:
    config = json.loads((pathlib.Path.home() / '.super-terminal' / ('agent-' + agent + '.json')).read_text())
    if config['id'] != agent or config['url'] != 'http://127.0.0.1:' + port or config['hostHeader'] != host:
        sys.exit(1)
except (OSError, ValueError, KeyError, TypeError):
    sys.exit(1)
deadline = time.monotonic() + int(wait)
while True:
    connection = http.client.HTTPConnection('127.0.0.1', int(port), timeout=1)
    try:
        connection.request('GET', '/api/agent/probe', headers={
            'Host': host, 'X-Super-Terminal-Nonce': nonce
        })
        response = connection.getresponse()
        if response.status == 200:
            proof = response.read(65)
            if not hmac.compare_digest(hashlib.sha256(proof).hexdigest(), expected_hash):
                sys.exit(1)
            credential = config.get('token')
            if not isinstance(credential, str) or not credential:
                sys.exit(1)
            print(hmac.new(credential.encode(), nonce.encode(), 'sha256').hexdigest())
            sys.exit(0)
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        pass
    finally:
        connection.close()
    if time.monotonic() >= deadline:
        sys.exit(1)
    time.sleep(0.25)
`;

export async function reconnectRemote(session,{root,port,agentPort,bridgeSecret,lifecycle={},runner=run,mux=tmuxRun,bridge=prepareBridge,hosts=allowedHosts}={}){
  if(!session||session.kind!=='managed'||session.host==='local'||!hosts.includes(session.host))throw new Error('Choose an existing managed remote agent.');
  if(!activeAgent(session,lifecycle))throw new Error('This enrollment ended. Start a fresh managed agent.');
  if(locks.has(session.id))return locks.get(session.id);
  const work=(async()=>{
    const own=command=>session.remoteUser?`sudo -n -u ${quote(session.remoteUser)} sh -lc ${quote(command)}`:command;
    const remote = (command, timeout) => runner('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=6',session.host,own(command)],{env,timeout});
    // Reattach only after proving the original remote tmux session still exists.
    await remote(`tmux has-session -t ${quote(session.tmuxName)}`,12000);
    const forward = remoteBridgeAddress(session.id, agentPort);
    const verifyForward = async (existing) => {
      const nonce = randomBytes(32).toString('hex');
      const proofHash = createHash('sha256').update(bridgeProof(bridgeSecret, nonce)).digest('hex');
      const args = ['python3','-I','-c',bridgeProbe,session.id,new URL(forward.url).port,forward.hostHeader,existing?'0':'8',nonce,proofHash];
      const result = await remote(args.map(quote).join(' '),18000).catch(()=>null);
      const proof = result?.stdout?.trim() || '';
      if (!activeAgent(session,lifecycle) || !/^[0-9a-f]{64}$/.test(proof) ||
          !timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(bridgeProof(session.agentToken, nonce), 'hex'))) {
        throw new Error(existing
          ? 'The existing SSH transport could not reach this backend’s scoped agent listener. Disconnect the local SSH transport, then use Reconnect remote.'
          : 'The reattached SSH transport could not be verified against this backend’s scoped agent listener. Check its terminal for connection errors.');
      }
    };
    let pane='',panePid;try{[pane,panePid]=(await mux(['display-message','-p','-t',session.tmuxName,'#{pane_current_command}\t#{pane_pid}'])).stdout.trim().split('\t');}catch(error){if(!/no server|can't find|error connecting/.test(error.stderr || error.message))throw error;}
    let existing = pane === 'ssh';
    if(pane && !existing){
      const inspected=(await identifyTmuxPanes([{panePid:Number(panePid)||undefined}],runner))[0];
      if(!inspected.processInspectionHealthy)throw new Error('Cannot inspect the current SSH transport safely. Try again after discovery recovers.');
      existing = inspected.processCommands.includes('ssh');
    }
    if(existing){
      await verifyForward(true);
      return {ok:true,result:'The existing SSH transport and helper bridge are still connected.'};
    }
    const config=await bridge(session,root,port,agentPort);
    const ssh=['ssh','-tt','-o','BatchMode=yes','-o','ConnectTimeout=10',...config.sshArgs,session.host,own(`exec tmux attach-session -t ${quote(session.tmuxName)}`)].map(quote).join(' ');
    const command=[shell,'-lc',`${ssh}; printf '\\n[Remote connection ended. Use Reconnect remote.]\\n'; exec ${quote(shell)} -l`].map(quote).join(' ');
    if(pane)await mux(['respawn-pane','-k','-t',session.tmuxName,command]);
    else await mux(['new-session','-d','-s',session.tmuxName,'-c',home,command]);
    await verifyForward(false);
    return {ok:true,result:'Reconnected the existing remote terminal and helper bridge. Provider acceptance remains visible in its terminal.'};
  })().finally(()=>locks.delete(session.id));locks.set(session.id,work);return work;
}
