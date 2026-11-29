import express from 'express';
import {createHmac} from 'node:crypto';

export function activeAgent(session, lifecycle) {
  return Boolean(session.agentToken && !session.enrollmentRevokedAt &&
    session.status !== 'stopped' && lifecycle[session.id] !== 'stopped');
}

export function bridgeProof(key, nonce) {
  return createHmac('sha256', key).update(nonce).digest('hex');
}

export function agentAuthenticator(store) {
  return (req, res, next) => {
    const credential = req.headers['x-super-terminal-agent'];
    req.agent = store.state.sessions.find(session => session.agentToken === credential &&
      activeAgent(session, store.state.lifecycle));
    if (!req.agent) return res.status(403).json({error:'Agent credential required.'});
    next();
  };
}

export function scopedAgentApp({agentPort, authenticateAgent, bridgeSecret, handleAgent}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const agentRequest = req.method === 'POST' && req.url === '/api/agent';
    const probe = req.method === 'GET' && req.url === '/api/agent/probe';
    if (!agentRequest && !probe) return res.sendStatus(404);
    if (req.headers.host !== `127.0.0.1:${agentPort()}` || req.headers.origin ||
        req.headers['x-super-terminal-browser'] !== undefined) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/agent/probe', (req, res) => {
    const nonce = req.headers['x-super-terminal-nonce'];
    if (typeof nonce !== 'string' || !/^[0-9a-f]{64}$/.test(nonce)) return res.sendStatus(400);
    res.type('text/plain').send(bridgeProof(bridgeSecret, nonce));
  });
  // Reject invalid credentials before reading the body. Parsing can yield to
  // an owner request that revokes or stops the agent.
  app.post('/api/agent', authenticateAgent, express.json({limit:'256kb'}), authenticateAgent, handleAgent);
  return app;
}
