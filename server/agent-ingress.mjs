import express from 'express';

export function agentAuthenticator(store) {
  return (req, res, next) => {
    const credential = req.headers['x-super-terminal-agent'];
    req.agent = store.state.sessions.find(session => session.agentToken && session.agentToken === credential &&
      !session.enrollmentRevokedAt && session.status !== 'stopped' && store.state.lifecycle[session.id] !== 'stopped');
    if (!req.agent) return res.status(403).json({error:'Agent credential required.'});
    next();
  };
}

export function scopedAgentApp({agentPort, authenticateAgent, bridgeInstance, handleAgent}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (req.method !== 'POST' || req.url !== '/api/agent') return res.sendStatus(404);
    if (req.headers.host !== `127.0.0.1:${agentPort()}` || req.headers.origin ||
        req.headers['x-super-terminal-browser'] !== undefined) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Reject invalid credentials before reading the body. Parsing can yield to
  // an owner request that revokes or stops the agent.
  app.post('/api/agent', authenticateAgent, express.json({limit:'256kb'}), authenticateAgent, (req, res, next) => {
    if (req.body?.command === 'bridge_check') return res.json({id:req.agent.id, instance:bridgeInstance});
    next();
  }, handleAgent);
  return app;
}
