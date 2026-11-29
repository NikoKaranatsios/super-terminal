import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {env,which} from './core.mjs';

// Writes the MCP client entry next to an agent credential. The credential
// itself stays in the private config file named by SUPER_TERMINAL_AGENT_CONFIG.
export function agentMcp(configPath) {
  const spec = { command: process.execPath, args: [fileURLToPath(new URL('./mcp.mjs', import.meta.url))], env: { SUPER_TERMINAL_AGENT_CONFIG: configPath } };
  const configFile = configPath.endsWith('.json') ? configPath.replace(/\.json$/, '.mcp.json') : configPath + '.mcp.json';
  fs.writeFileSync(configFile, JSON.stringify({ mcpServers: { super_terminal: spec } }), { mode: 0o600 });
  return { ...spec, configFile };
}

function tomlString(value) { return JSON.stringify(String(value)); }

// Grok reads MCP servers from <cwd>/.grok/config.toml. Never write the user-wide
// ~/.grok/config.toml, and keep an existing project file's other servers.
export function writeGrokProjectMcp(cwd, mcp) {
  if (!cwd || cwd === '~' || !mcp?.command) return null;
  const root = path.resolve(cwd);
  const block = [
    '[mcp_servers.super_terminal]',
    `command = ${tomlString(mcp.command)}`,
    `args = [${(mcp.args || []).map(tomlString).join(', ')}]`,
    `env = { ${Object.entries(mcp.env || {}).map(([key, value]) => `${key} = ${tomlString(value)}`).join(', ')} }`,
    'enabled = true',
    ''
  ].join('\n');
  const python = which('python3');
  if (!python) throw new Error('Python 3 is required for project MCP setup.');
  const result = spawnSync(python, [fileURLToPath(new URL('./grok-project-mcp.py', import.meta.url)), root], {
    env, input:JSON.stringify(block), encoding:'utf8', timeout:5000
  });
  if (result.status !== 0) throw new Error('Could not safely update project MCP config. Check that the project and .grok config are writable and do not use symlinks.');
  return result.stdout.trim() === 'written' ? path.join(root,'.grok','config.toml') : null;
}
