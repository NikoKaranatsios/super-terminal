import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../server/core.mjs';
import { ensureEnvironmentDirectories } from '../server/markdown-store.mjs';
import { migrateState,diagnostics } from '../server/state-schema.mjs';

function storedFiles(root) {
  return Object.fromEntries(fs.readdirSync(root,{recursive:true}).sort().filter(file=>fs.statSync(path.join(root,file)).isFile()).map(file=>[file,fs.readFileSync(path.join(root,file),'utf8')]));
}

test('a legacy store recreated after migration cannot silently hide newer conversations',t=>{
  for(const contents of [JSON.stringify({sessions:[],hosts:[],conductor:{turns:[{id:'recent',prompt:'New request',answer:'New response'}]}}),'unreadable legacy state']){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'super-terminal-conflict-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({sessions:[],hosts:[],teams:[{id:'saved-team',name:'Saved team',roster:[{role:'Core',provider:'codex',task:'Fixture task'}]}]}));
    createStore(dir);
    assert.equal(createStore(dir).state.teams[0].roster[0].role,'Core','ordinary migration and reopen retain the saved roster');
    fs.writeFileSync(path.join(dir,'state.json'),contents);
    const before=storedFiles(dir);
    assert.throws(()=>createStore(dir),error=>{
      assert.match(error.message,/legacy state.*Markdown workspace/i);
      assert.match(error.message,/reconcile/i);
      assert.match(error.message,/left untouched/);
      assert.doesNotMatch(error.message,/New request|New response|unreadable legacy state/);
      return true;
    });
    assert.deepEqual(storedFiles(dir),before,'both stores and the migration backup remain byte-for-byte intact');
  }
});

test('workspace saves refuse legacy state that appears after opening',t=>{
  for(const initial of ['unsaved','saved','migrated']){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'super-terminal-conflict-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    if(initial==='migrated')fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({sessions:[],hosts:[]}));
    const store=createStore(dir);
    if(initial==='saved')store.save();
    store.state.projects=[{id:'new-project',name:'Pending project'}];
    fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({sessions:[],hosts:[],conductor:{turns:[{id:'recent',prompt:'Retain this conversation'}]}}));
    const before=storedFiles(dir);
    assert.throws(()=>store.save(),/legacy state.*Markdown workspace/i);
    assert.deepEqual(storedFiles(dir),before,`${initial} store must not write before resolving the conflict`);
  }
});

test('legacy migration is repeat-safe and preserves histories, extension fields and references',()=>{
  const legacy={sessions:[{id:'agent',scope:{workSessionId:'work',projectId:'project'}}],hosts:[],workSessions:[{id:'work',projects:[{id:'project',goals:[{id:'goal',notes:'Keep handoff'}]}]}],conductor:{turns:[{prompt:'Private prompt',answer:'Private answer'}]},extension:{preserved:true}};
  const next=migrateState(legacy);assert.deepEqual(migrateState(next),next);assert.deepEqual({...next,stateVersion:undefined},{...legacy,stateVersion:undefined});assert.equal(legacy.stateVersion,undefined);
});
test('minimal legacy state without a projects array migrates and reopens without losing the conversation',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'super-terminal-legacy-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source={sessions:[],hosts:[],conductor:{turns:[{id:'fixture',prompt:'Keep this request',answer:'Retain this answer'}]}};
  fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify(source));
  createStore(dir);
  const reopened=createStore(dir);assert.deepEqual(reopened.state.projects,[]);assert.equal(reopened.state.conductor.turns[0].prompt,'Keep this request');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'state.migrated.json'))),source);
});
test('malformed nested data and future versions fail specifically without overwriting files',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'super-terminal-state-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const patch of [{workSessions:[{projects:'broken'}]},{conductor:{turns:[{trace:{}}]}},{preferences:{fontSize:'big'}},{stateVersion:99}]){
    const source=JSON.stringify({sessions:[],hosts:[],...patch});fs.writeFileSync(path.join(dir,'state.json'),source);
    assert.throws(()=>createStore(dir),/original file was left untouched/);assert.equal(fs.readFileSync(path.join(dir,'state.json'),'utf8'),source);
  }
});
test('invalid saves and failed replacement leave the previous state and recovery data intact',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'super-terminal-state-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const original=createStore(dir);original.save();const runtime=path.join(dir,'runtime','runtime.json');const before=fs.readFileSync(runtime,'utf8');
  original.state.messages={};assert.throws(()=>original.save(),/state.messages must be an array/);assert.equal(fs.readFileSync(runtime,'utf8'),before);
  const io=new Proxy(fs,{get(target,key){return key==='renameSync'?()=>{throw new Error('Fixture replacement failed');}:target[key];}});
  const store=createStore(dir,{io});store.state.sessions.push({id:'new',agentToken:'secret-token'});assert.throws(()=>store.save(),/Pending file:/);
  assert.equal(fs.readFileSync(runtime,'utf8'),before);
  const pending=fs.readdirSync(dir).find(file=>file.startsWith('.pending-'));
  const {jobs}=JSON.parse(fs.readFileSync(path.join(dir,pending,'journal.json'),'utf8'));
  const staged=jobs.filter(job=>job.after).map(job=>[job.file,fs.readFileSync(job.after,'utf8')]);
  assert.ok(staged.some(([,body])=>body.includes('"id": "new"')));
  assert.equal(staged.filter(([,body])=>body.includes('secret-token')).every(([file])=>file===runtime), true);
  const markdown=fs.readdirSync(dir,{recursive:true}).filter(file=>String(file).endsWith('.md')).map(file=>fs.readFileSync(path.join(dir,file),'utf8')).join('\n');
  assert.doesNotMatch(markdown,/secret-token/);
});
test('diagnostics expose counts and categories, excluding credentials, paths and conversation bodies',()=>{
  const state={stateVersion:1,sessions:[{id:'private-id',token:'private-token',cwd:'/private/path'}],messages:[{text:'private-body'}],conductor:{turns:[{prompt:'private-prompt'}],loop:{state:'paused'}}};
  const result=diagnostics(state,{version:'fixture',protocol:2,resources:{terminalAttachments:2,secret:'private-secret'},sources:[{kind:'remote',host:'private-host',error:'private-error',healthy:false,stale:true}]});
  assert.doesNotMatch(JSON.stringify(result),/private-/);assert.equal(result.counts.sessions,1);assert.equal(result.sources[0].stale,true);
});

test('equal environment names and legacy aliases cannot delete another environment', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'st-workspace-paths-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const data=path.join(root,'data'), config=path.join(data,'directories.json');
  const connections=[{target:'alpha',name:'Local'},{target:'beta',name:'local'}];
  const directories=ensureEnvironmentDirectories(data,root,connections);
  assert.equal(new Set(Object.values(directories).map(value=>value.toLowerCase())).size,3);
  assert.deepEqual(ensureEnvironmentDirectories(data,root,connections.map(row=>({...row,name:'Renamed'}))),directories);
  const store=createStore(data);
  store.state.projects=[
    {id:'desktop',host:'local',name:'Desktop project'},
    {id:'remote',host:'alpha',name:'SSH project'}
  ];
  store.save();
  const unrelated=path.join(directories.local,'projects','unrelated.md');
  fs.writeFileSync(unrelated,'An ordinary Markdown file');
  store.state.projects=store.state.projects.filter(row=>row.host!=='alpha');
  store.save();
  assert.equal(fs.readFileSync(unrelated,'utf8'),'An ordinary Markdown file');
  assert.deepEqual(createStore(data).state.projects.map(row=>row.id),['desktop']);

  const alias=path.join(root,'linked-environment');
  fs.symlinkSync(directories.local,alias);
  for(const duplicate of [directories.local,directories.local.toLowerCase(),alias,path.join(directories.local,'nested')]){
    fs.writeFileSync(config,JSON.stringify({...directories,alpha:duplicate}));
    const before=fs.readFileSync(path.join(directories.local,'projects','desktop.md'));
    assert.throws(()=>store.save(),/directory collision/);
    assert.throws(()=>createStore(data),/directory collision/);
    assert.deepEqual(fs.readFileSync(path.join(directories.local,'projects','desktop.md')),before);
  }

  fs.writeFileSync(config,JSON.stringify({local:directories.beta,beta:directories.local,alpha:directories.alpha}));
  assert.throws(()=>createStore(data),/different environment/);
  assert.throws(()=>store.save(),/different environment/);
});

test('replacement and deletion failures roll back all persisted records', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'st-workspace-rollback-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=createStore(root);
  store.state.projects=[{id:'one',name:'Previous',host:'local'},{id:'two',name:'Remove on save',host:'local'}];
  store.save();
  const pathFor=id=>path.join(root,'workspaces','local','projects',id+'.md');
  const targets=[path.join(root,'runtime','runtime.json'),pathFor('one'),pathFor('two')];
  const before=targets.map(file=>fs.readFileSync(file));
  for(const failure of ['renameSync','unlinkSync']){
    let changes=0;
    const io=new Proxy(fs,{get(target,key){
      if(!['renameSync','unlinkSync'].includes(key))return target[key];
      return (...args)=>{
        const destination = key==='renameSync'?args[1]:args[0];
        if(key===failure && destination===pathFor(failure==='renameSync'?'one':'two')){
          assert.ok(changes>0);
          throw new Error('Injected partial save failure');
        }
        changes++;
        return target[key](...args);
      };
    }});
    const candidate=createStore(root,{io});
    candidate.state.preferences={fontSize:15};
    candidate.state.projects=[{id:'one',name:'New',host:'local'}];
    assert.throws(()=>candidate.save(),/original files are intact/);
    assert.deepEqual(targets.map(file=>fs.readFileSync(file)),before);
    assert.equal(createStore(root).state.projects.length,2);
  }
});

test('rollback failure leaves a write lock and the original recovery copy',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'st-workspace-rollback-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const original=createStore(root);
  original.save();
  const runtime=path.join(root,'runtime','runtime.json');
  const before=fs.readFileSync(runtime);
  const io=new Proxy(fs,{get(target,key){
    if(key!=='renameSync')return target[key];
    return (from,to)=>{
      if(to.endsWith('new.md') || from.endsWith('.before'))throw new Error('Injected failure');
      target.renameSync(from,to);
    };
  }});
  const candidate=createStore(root,{io});
  candidate.state.projects=[{id:'new',name:'New',host:'local'}];
  candidate.state.preferences={fontSize:15};
  assert.throws(()=>candidate.save(),/Rollback was incomplete/);
  assert.throws(()=>createStore(root),/save is in progress or was interrupted/);
  const lock=JSON.parse(fs.readFileSync(path.join(root,'workspace-write.lock'),'utf8'));
  const {jobs}=JSON.parse(fs.readFileSync(path.join(lock.pending,'journal.json'),'utf8'));
  assert.deepEqual(fs.readFileSync(jobs.find(job=>job.file===runtime).before),before);
});

test('a commit-marker flush failure and incomplete rollback leave no committed marker', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'st-workspace-marker-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const original = createStore(root);
  original.state.projects = [{id:'one',name:'Before',host:'local'}];
  original.save();
  const runtime = path.join(root,'runtime','runtime.json');
  const project = path.join(root,'workspaces','local','projects','one.md');
  const beforeRuntime = fs.readFileSync(runtime);
  const beforeProject = fs.readFileSync(project);
  const io = {
    ...fs,
    writeFileSync(file, content, options) {
      if (['committed','commit-marker.tmp'].includes(path.basename(file))) {
        assert.equal(options.flush, true);
        fs.writeFileSync(file, content, {...options,flush:false});
        throw new Error('Injected marker flush failure');
      }
      fs.writeFileSync(file, content, options);
    },
    renameSync(from, to) {
      if (to === runtime && from.endsWith('.before')) throw new Error('Injected rollback failure');
      fs.renameSync(from, to);
    }
  };
  const candidate = createStore(root,{io});
  candidate.state.preferences = {fontSize:15};
  candidate.state.projects[0].name = 'After';
  assert.throws(()=>candidate.save(), /Injected marker flush failure.*Rollback was incomplete/);
  assert.notDeepEqual(fs.readFileSync(runtime),beforeRuntime);
  assert.deepEqual(fs.readFileSync(project),beforeProject);
  const {pending} = JSON.parse(fs.readFileSync(path.join(root,'workspace-write.lock'),'utf8'));
  assert.equal(fs.existsSync(path.join(pending,'committed')),false);
  const {jobs} = JSON.parse(fs.readFileSync(path.join(pending,'journal.json'),'utf8'));
  assert.deepEqual(fs.readFileSync(jobs.find(job=>job.file===runtime).before),beforeRuntime);
  assert.throws(()=>createStore(root),/save is in progress or was interrupted/);
});
