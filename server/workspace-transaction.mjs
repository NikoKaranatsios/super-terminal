import path from 'node:path';
import {randomUUID} from 'node:crypto';

const lockPath = root => path.join(root, 'workspace-write.lock');

export function assertWorkspaceSettled(root, io) {
  if (io.existsSync(lockPath(root))) {
    throw new Error('A workspace save is in progress or was interrupted. Keep the write lock and pending recovery files intact.');
  }
}

export function lstatIfPresent(io, file) {
  return io.lstatSync(file, {throwIfNoEntry:false});
}

// Stage next to each destination so every replacement is a rename on the
// same filesystem, even for environments on separate volumes.
export function workspaceTransaction(root, io, prepare) {
  const id = randomUUID();
  const pending = path.join(root, `.pending-${process.pid}-${id}`);
  const lock = lockPath(root);
  const stages = new Map();
  const jobs = [];
  const destinations = new Set();
  let retainLock = false;

  io.mkdirSync(root, {recursive:true,mode:0o700});
  io.writeFileSync(lock, JSON.stringify({pending}), {flag:'wx',mode:0o600,flush:true});
  try {
    io.mkdirSync(pending, {mode:0o700});
    const stageFor = file => {
      const parent = path.dirname(file);
      if (!stages.has(parent)) {
        const folder = path.join(parent, '.st-save-'+id);
        io.mkdirSync(parent, {recursive:true,mode:0o700});
        io.mkdirSync(folder, {mode:0o700});
        stages.set(parent, folder);
      }
      return stages.get(parent);
    };
    const plan = (file, content) => {
      if (destinations.has(file)) throw new Error('Duplicate workspace record destination.');
      destinations.add(file);
      const stat = lstatIfPresent(io, file);
      if (stat && !stat.isFile()) throw new Error('Workspace records must be regular files.');
      if (content !== undefined && stat && io.readFileSync(file, 'utf8') === content) return;
      if (content === undefined && !stat) return;
      const index = jobs.length;
      const stage = stageFor(file);
      const before = stat ? path.join(stage, index+'.before') : null;
      const after = content === undefined ? null : path.join(stage, index+'.after');
      if (before) io.linkSync(file, before);
      if (after) {
        io.writeFileSync(after, content, {flag:'wx',mode:0o600,flush:true});
      }
      jobs.push({file, before, after});
    };
    prepare(plan, (from, to) => jobs.push({file:from, archive:to}));
    io.writeFileSync(path.join(pending,'journal.json'), JSON.stringify({jobs}, null, 2), {mode:0o600,flush:true});
    const applied = [];
    try {
      for (const job of jobs) {
        if (job.archive) io.renameSync(job.file, job.archive);
        else if (job.after) io.renameSync(job.after, job.file);
        else io.unlinkSync(job.file);
        applied.push(job);
      }
      const marker = path.join(pending,'commit-marker.tmp');
      io.writeFileSync(marker, '', {flag:'wx',mode:0o600,flush:true});
      io.renameSync(marker, path.join(pending,'committed'));
    } catch (error) {
      for (const job of applied.reverse()) {
        try {
          if (job.archive) io.renameSync(job.archive, job.file);
          else if (job.before) io.renameSync(job.before, job.file);
          else io.unlinkSync(job.file);
        } catch { retainLock = true; }
      }
      throw error;
    }
  } catch (error) {
    // Preserve the staged candidate and rollback links. The write lock is
    // retained only if the originals could not all be restored.
    if (!retainLock) io.rmSync(lock, {force:true});
    const result = retainLock ? 'Rollback was incomplete. Preserve the write lock and journal for recovery.'
      : 'The original files are intact.';
    throw new Error(`Cannot save workspace: ${error.message}. ${result} Pending file: ${pending}`, {cause:error});
  }
  // A cleanup failure leaves a committed journal and lock for inspection.
  for (const stage of stages.values()) io.rmSync(stage, {recursive:true,force:true});
  io.rmSync(lock, {force:true});
  io.rmSync(pending, {recursive:true,force:true});
}
