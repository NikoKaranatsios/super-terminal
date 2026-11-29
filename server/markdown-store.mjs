import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { assertWorkspaceSettled, lstatIfPresent, workspaceTransaction } from './workspace-transaction.mjs';
import { migrateState, validateState } from './state-schema.mjs';

const SECRET = new Set(['agentToken', 'enrollmentKey', 'enrollmentFingerprint', 'token']);
const WORK = ['projects', 'tasks', 'teams', 'workSessions', 'messages', 'activity', 'taskEvents'];

export function assertRecoveryUnlocked(root, io = fs) {
  if (io.existsSync(path.join(root, 'recovery.lock'))) throw new Error('Workspace recovery is in progress or needs rollback. Keep the recovery archive and lock intact; finish the offline recovery before opening Super Terminal.');
}

export function environmentSlug(host) {
  if (!host || host === 'local') return 'local';
  return 'env-' + createHash('sha256').update(host).digest('hex').slice(0, 12);
}
export function defaultEnvironmentDirectories(homeDir, connections = []) {
  const base = path.join(homeDir, 'Super Terminal');
  const directories = new Map([['local', path.join(base, 'Local')]]);
  for (const connection of connections) {
    const host = connection?.target;
    if (!host || host === 'local') continue;
    directories.set(host, path.join(base, environmentSlug(host)));
  }
  return Object.fromEntries(directories);
}
export function readDirectories(root, io = fs) {
  const file = path.join(root, 'directories.json');
  if (!io.existsSync(file)) return {};
  let parsed;
  try { parsed = JSON.parse(io.readFileSync(file, 'utf8')); }
  catch { throw new Error('Cannot parse workspace directories.json. Preserve the file before correcting it.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      Object.values(parsed).some(directory => typeof directory !== 'string' || !path.isAbsolute(directory))) {
    throw new Error('Workspace directories.json must map environments to absolute paths.');
  }
  return parsed;
}
export function workspaceDirectory(root, host, directories = {}) {
  const configured = Object.hasOwn(directories, host) ? directories[host] : undefined;
  if (typeof configured === 'string' && path.isAbsolute(configured)) return configured;
  return path.join(root, 'workspaces', environmentSlug(host));
}
function canonicalDirectory(io, directory) {
  const stat = lstatIfPresent(io, directory);
  if (stat) {
    const resolved = io.realpathSync(directory);
    if (!io.statSync(resolved).isDirectory()) throw new Error('Workspace destinations must be directories.');
    return resolved;
  }
  return path.join(canonicalDirectory(io, path.dirname(directory)), path.basename(directory));
}

function verifyDirectories(root, directories, io) {
  // Assume case-insensitive paths so a configuration also stays safe on
  // case-insensitive and Unicode-normalizing filesystems.
  const key = directory => canonicalDirectory(io, path.resolve(directory)).normalize('NFC').toLowerCase();
  const beneath = (a, b) => a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
  const overlaps = (a, b) => a === b || beneath(a, b) || beneath(b, a);
  const reserved = [path.join(root, 'runtime'), path.join(root, 'environments')].map(key);
  const used = [];
  for (const directory of Object.values(directories)) {
    const location = key(directory);
    if (reserved.some(value => overlaps(value, location)) || used.some(value => overlaps(value, location))) {
      throw new Error('Workspace directory collision. Configure distinct directories for every environment before opening or saving. Existing files were left untouched.');
    }
    used.push(location);
  }
}

export function ensureEnvironmentDirectories(root, homeDir, connections = [], io = fs) {
  assertRecoveryUnlocked(root, io);
  assertWorkspaceSettled(root, io);
  if (process.env.SUPER_TERMINAL_TEST) return readDirectories(root, io);
  const current = readDirectories(root, io);
  const next = {...defaultEnvironmentDirectories(homeDir, connections), ...current};
  verifyDirectories(root, next, io);
  const file = path.join(root, 'directories.json');
  if (!io.existsSync(file) || Object.keys(next).length !== Object.keys(current).length) {
    workspaceTransaction(root, io, plan => plan(file, JSON.stringify(next, null, 2)));
  }
  for (const directory of Object.values(next)) io.mkdirSync(directory, {recursive:true,mode:0o700});
  return next;
}

function attachDirectories(root, state, io, storedHosts = Object.keys(state.directories || {})) {
  const configured = readDirectories(root, io);
  const hosts = new Set(['local', ...storedHosts, ...(state.hosts || []), ...Object.keys(state.conductors || {}), ...Object.keys(configured)]);
  for (const kind of WORK) for (const row of state[kind] || []) hosts.add(hostOf(state, kind, row));
  for (const session of state.sessions || []) hosts.add(session.host || 'local');
  const directories = Object.fromEntries([...hosts].filter(Boolean).map(host => [host, workspaceDirectory(root, host, configured)]));
  verifyDirectories(root, directories, io);
  state.directories = directories;
  return directories;
}

function marker() { return Buffer.from('```json super-terminal\n'); }
export function embedRecord(record) {
  const json = JSON.stringify(record, null, 2);
  return '```json super-terminal\n' + Buffer.byteLength(json) + '\n' + json + '\n```\n';
}
export function extractRecord(markdown) {
  const source = Buffer.from(String(markdown));
  const start = source.indexOf(marker());
  if (start < 0) throw new Error('This workspace file has no Super Terminal record.');
  const lengthAt = start + marker().length;
  const lineEnd = source.indexOf(0x0a, lengthAt);
  const length = Number(source.subarray(lengthAt, lineEnd).toString('utf8'));
  if (!Number.isInteger(length) || length < 2) throw new Error('This workspace file has a damaged record.');
  try { return JSON.parse(source.subarray(lineEnd + 1, lineEnd + 1 + length).toString('utf8')); }
  catch { throw new Error('This workspace file has a damaged record.'); }
}

function prose(title, lines, body) {
  const summary = lines.filter(Boolean).map(line => `- ${line}`).join('\n');
  return `# ${String(title || 'Record').replace(/\n/g, ' ')}\n\n${summary}\n\n${body ? String(body).trim() + '\n\n' : ''}`;
}
function publicCopy(value) {
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !SECRET.has(key)));
}
function safeId(id) {
  const value = String(id || '');
  return /^[A-Za-z0-9_-]{1,120}$/.test(value) ? value : createHash('sha256').update(value).digest('hex').slice(0, 24);
}
function hostOf(state, kind, row) {
  if (row.host) return row.host;
  if (kind === 'tasks') return state.projects?.find(project => project.id === row.projectId)?.host || 'local';
  if (kind === 'messages') return state.sessions?.find(session => session.id === row.to || session.id === row.from)?.host || state.teams?.find(team => team.id === row.teamId)?.host || 'local';
  if (kind === 'taskEvents') return hostOf(state, 'tasks', state.tasks?.find(task => task.id === row.taskId) || {});
  return 'local';
}
function renderWork(kind, row) {
  if (kind === 'projects') return prose(row.name || 'Project', [`Status: ${row.status || 'active'}`, row.cwd ? `Directory: \`${row.cwd}\`` : ''], row.notes);
  if (kind === 'tasks') return prose(row.title || row.name || 'Task', [`Status: ${row.status || 'todo'}`, row.agentId ? `Agent: \`${row.agentId}\`` : ''], [row.notes, row.blocker ? `Blocker: ${row.blocker}` : ''].filter(Boolean).join('\n\n'));
  if (kind === 'teams') return prose(row.name || 'Team', [row.cwd ? `Directory: \`${row.cwd}\`` : ''], row.mission || row.text || '');
  if (kind === 'workSessions') return prose(row.title || row.name || 'Working session', [`Status: ${row.status || 'active'}`], row.notes || row.summary || '');
  if (kind === 'messages') return prose('Message', [`From: \`${row.from || ''}\``, `To: \`${row.to || ''}\``, `Delivery: ${row.delivery || 'queued'}`], row.text || '');
  if (kind === 'activity') return prose(row.title || 'Activity', [row.host || 'local'], row.text || row.summary || '');
  return prose(row.title || row.name || kind, [`Status: ${row.status || ''}`], row.notes || row.text || '');
}
function renderTurn(turn) {
  return prose('Conductor turn', [`Status: ${turn.status || 'complete'}`, turn.createdAt ? `When: ${turn.createdAt}` : ''], `## You\n\n${turn.prompt || ''}\n\n## Conductor\n\n${turn.answer || ''}\n`);
}
function renderAgent(session) {
  return prose(session.title || 'Agent', [`Provider: ${session.provider || 'shell'}`, `Status: ${session.status || ''}`, session.cwd ? `Directory: \`${session.cwd}\`` : '', session.role ? `Role: ${session.role}` : ''], session.mission || '');
}

function managedFiles(io, directory) {
  const stat = lstatIfPresent(io, directory);
  if (!stat) return [];
  if (!stat.isDirectory()) throw new Error('Workspace record folders must be real directories.');
  return io.readdirSync(directory).filter(name => name.endsWith('.md')).map(name => path.join(directory,name));
}

function readRecord(io, file) {
  const stat = lstatIfPresent(io, file);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Workspace records must be regular files.');
  const markdown = io.readFileSync(file, 'utf8');
  return markdown.includes(marker().toString()) ? extractRecord(markdown) : null;
}

function verifyEnvironment(io, directory, host) {
  for (const name of ['README.md', 'environment.md']) {
    const file = path.join(directory, name);
    const record = readRecord(io, file);
    if (record && record.host !== host) throw new Error('Workspace directory belongs to a different environment.');
    if (!record && io.existsSync(file)) throw new Error('An existing workspace marker cannot be read safely.');
  }
}

function runtimePayload(state) {
  return {
    stateVersion: state.stateVersion,
    hosts: state.hosts,
    workspaceHosts: Object.keys(state.directories),
    sessions: state.sessions,
    lifecycle: state.lifecycle || {},
    preferences: state.preferences || {},
    prompts: state.prompts || {},
    assignments: state.assignments || {},
    historyProvenance: state.historyProvenance || {},
    remoteIndexes: state.remoteIndexes || {},
    taskEventCursors: state.taskEventCursors || {},
    consolidations: state.consolidations || {},
    taskSchemaVersion: state.taskSchemaVersion
  };
}

export function writeWorkspace(root, state, io) {
  const directories = attachDirectories(root, state, io);
  workspaceTransaction(root, io, (plan, archive) => {
    const runtime = path.join(root, 'runtime');
    const stat = lstatIfPresent(io, runtime);
    if (stat && !stat.isDirectory()) throw new Error('The workspace runtime folder must be a real directory.');
    plan(path.join(runtime, 'runtime.json'), JSON.stringify(runtimePayload(state), null, 2));
    const conductors = { ...(state.conductors || {}) };
    if (state.conductor) conductors.local = state.conductor;
    for (const [host, directory] of Object.entries(directories)) {
      verifyEnvironment(io, directory, host);
      const folders = [...WORK.map(folderName), 'agents', 'turns'];
      const existing = folders.flatMap(folder => managedFiles(io, path.join(directory, folder)));
      const put = (file, body) => {
        if (io.existsSync(file) && !readRecord(io, file)) throw new Error('Workspace record destination is already in use.');
        plan(file, body);
      };
      const keep = new Set();
      const note = prose(host === 'local' ? 'Local' : host, [`Directory: \`${directory}\``], 'This directory is the environment. Projects, teams, tasks, messages, working sessions, agents, and the Conductor conversation documented here belong to this directory only.');
      const readme = path.join(directory, 'README.md');
      put(readme, note + embedRecord({ host, directory }));
      keep.add(readme);
      for (const kind of WORK) {
        const folder = folderName(kind);
        for (const row of state[kind] || []) {
          if (!row?.id || hostOf(state, kind, row) !== host) continue;
          const file = path.join(directory, folder, `${safeId(row.id)}.md`);
          put(file, renderWork(kind, row) + embedRecord(row));
          keep.add(file);
        }
      }
      for (const session of state.sessions || []) {
        if (!session?.id || (session.host || 'local') !== host) continue;
        const file = path.join(directory, 'agents', `${safeId(session.id)}.md`);
        put(file, renderAgent(session) + embedRecord(publicCopy(session)));
        keep.add(file);
      }
      const conductor = Object.hasOwn(conductors, host) ? conductors[host] : null;
      if (conductor) {
        const { turns, ...rest } = conductor;
        const file = path.join(directory, 'conductor.md');
        put(file, prose('Conductor', ['Memory and coordination for this directory'], rest.memory || '') + embedRecord(rest));
        keep.add(file);
        for (const turn of turns || []) if (turn?.id) {
          const turnFile = path.join(directory, 'turns', `${safeId(turn.id)}.md`);
          put(turnFile, renderTurn(turn) + embedRecord(turn));
          keep.add(turnFile);
        }
      }
      if (!conductor && readRecord(io, path.join(directory, 'conductor.md'))) plan(path.join(directory, 'conductor.md'));
      for (const file of existing) {
        const row = readRecord(io, file);
        if (row?.host && row.host !== host) throw new Error('Workspace record belongs to a different environment.');
        if (!keep.has(file) && row?.id && path.basename(file) === safeId(row.id)+'.md') plan(file);
      }
    }
    const legacy = path.join(root, 'environments');
    if (lstatIfPresent(io, legacy)?.isDirectory()) archive(legacy, path.join(root, 'environments.migrated-'+randomUUID()));
  });
}

function readRecords(io, dir, host) {
  const rows = managedFiles(io, dir).map(file => readRecord(io, file)).filter(Boolean);
  if (rows.some(row => row.host && row.host !== host)) throw new Error('Workspace record belongs to a different environment.');
  return rows;
}

function folderName(kind) {
  if (kind === 'workSessions') return 'work-sessions';
  if (kind === 'taskEvents') return 'task-events';
  return kind;
}
function loadDirectory(state, io, directory, fallbackHost) {
  if (!directory || !io.existsSync(directory)) return;
  const host = fallbackHost;
  if (!host) return;
  verifyEnvironment(io, directory, host);
  for (const kind of WORK) state[kind].push(...readRecords(io, path.join(directory, folderName(kind)), host));
  const agents = new Map(readRecords(io, path.join(directory, 'agents'), host).map(row => [row.id, row]));
  state.sessions = state.sessions.map(session => {
    const work = agents.get(session.id);
    if (!work) return session;
    return { ...work, ...session, agentToken: session.agentToken, enrollmentKey: session.enrollmentKey, enrollmentFingerprint: session.enrollmentFingerprint };
  });
  const conductorFile = path.join(directory, 'conductor.md');
  const bucket = readRecord(io, conductorFile);
  if (bucket) {
    bucket.turns = readRecords(io, path.join(directory, 'turns'), host).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    Object.defineProperty(state.conductors, host, {value:bucket,enumerable:true,writable:true,configurable:true});
  }
}
export function loadWorkspace(root, io) {
  assertWorkspaceSettled(root, io);
  const runtimeFile = path.join(root, 'runtime', 'runtime.json');
  let runtime;
  try { runtime = JSON.parse(io.readFileSync(runtimeFile, 'utf8')); }
  catch (error) { throw new Error(`Cannot load ${runtimeFile}: ${error.message}. The original file was left untouched.`, { cause: error }); }
  const {workspaceHosts = [], ...payload} = runtime;
  if (!Array.isArray(workspaceHosts) || workspaceHosts.some(host => typeof host !== 'string')) throw new Error('Workspace environment index is invalid.');
  const state = { ...payload, sessions: runtime.sessions || [], hosts: runtime.hosts || [], projects: [], tasks: [], teams: [], workSessions: [], messages: [], activity: [], taskEvents: [], conductors: {} };
  const directories = attachDirectories(root, state, io, workspaceHosts);
  for (const [host, directory] of Object.entries(directories)) loadDirectory(state, io, directory, host);
  const legacy = path.join(root, 'environments');
  if (io.existsSync(legacy)) {
    for (const slug of io.readdirSync(legacy)) {
      const dir = path.join(legacy, slug);
      if (!io.statSync(dir).isDirectory()) continue;
      let host = slug === 'local' ? 'local' : '';
      const markerFile = path.join(dir, 'environment.md');
      if (io.existsSync(markerFile)) { try { host = extractRecord(io.readFileSync(markerFile, 'utf8')).host || host; } catch { host = ''; } }
      if (!host || state.projects.some(project => (project.host || 'local') === host) || Object.hasOwn(state.conductors,host)) continue;
      loadDirectory(state, io, dir, host);
    }
  }
  if (state.conductors.local) state.conductor = state.conductors.local;
  attachDirectories(root, state, io);
  return migrateState(state);
}

export function createWorkspaceStore(root, io, legacy) {
  assertRecoveryUnlocked(root, io);
  assertWorkspaceSettled(root, io);
  const runtimeFile = path.join(root, 'runtime', 'runtime.json');
  const legacyFile = path.join(root, legacy || 'state.json');
  const requireSingleStore = () => {
    assertRecoveryUnlocked(root, io);
    if (io.existsSync(legacyFile)) {
      throw new Error(`Legacy state ${legacyFile} exists alongside the Markdown workspace. An older build may have saved additional work, or migration may be incomplete. Close Super Terminal services, preserve both stores and state.migrated.json, then reconcile their records before reopening. Existing files were left untouched.`);
    }
  };
  const openedStore = state => ({ state, save() {
    // An older app can recreate state.json after this workspace was opened.
    requireSingleStore();
    validateState(state);
    writeWorkspace(root, state, io);
  } });
  const hasRuntime = io.existsSync(runtimeFile);
  if (hasRuntime) requireSingleStore();
  if (!hasRuntime && io.existsSync(legacyFile)) {
    let parsed;
    try { parsed = JSON.parse(io.readFileSync(legacyFile, 'utf8')); }
    catch (error) { throw new Error(`Cannot load ${legacyFile}: ${error.message}. The original file was left untouched.`, { cause: error }); }
    let state;
    try { state = migrateState(parsed); }
    catch (error) { throw new Error(`Cannot load ${legacyFile}: ${error.message}. The original file was left untouched.`, { cause: error }); }
    if (state.conductor) { state.conductors ||= {}; state.conductors.local = state.conductor; }
    // Only the initial migration may write while its legacy source exists.
    validateState(state);
    writeWorkspace(root, state, io);
    const check = loadWorkspace(root, io);
    if (check.sessions.length !== state.sessions.length || check.projects.length !== (state.projects?.length || 0) || (check.conductor?.turns?.length || 0) !== (state.conductor?.turns?.length || 0)) {
      throw new Error(`Cannot load ${legacyFile}: workspace migration did not preserve the records. The original file was left untouched.`);
    }
    io.renameSync(legacyFile, path.join(root, 'state.migrated.json'));
    attachDirectories(root, state, io);
    return openedStore(state);
  }
  const state = hasRuntime ? loadWorkspace(root, io) : migrateState({ sessions: [], hosts: [] });
  attachDirectories(root, state, io);
  return openedStore(state);
}
