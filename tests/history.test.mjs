import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, symlinkSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';

function fixture(t, rows, metadata, activity) {
  const home=mkdtempSync(join(tmpdir(),'history-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const root=join(home,'.gemini/antigravity-cli/conversations');
  mkdirSync(root,{recursive:true});
  const file=join(root,'10ad60b3-756b-4530-a03c-16f58b53998a.db');
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE gen_metadata(data BLOB); CREATE TABLE steps(step_type INTEGER,metadata BLOB)');
  for (const [g,s] of rows) {
    db.prepare('INSERT INTO gen_metadata VALUES(?)').run(Buffer.from(g,'hex'));
    db.prepare('INSERT INTO steps VALUES(15,?)').run(Buffer.from(s,'hex'));
    db.prepare('INSERT INTO steps VALUES(132,?)').run(Buffer.from(s,'hex'));
  }
  if (metadata) {
    db.exec('CREATE TABLE trajectory_metadata_blob(data BLOB)');
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES(?)').run(metadata(home));
  }
  if (activity) activity(db);
  db.close();
  symlinkSync(file,join(root,'00000000-756b-4530-a03c-16f58b53998a.db'));
  return (...args)=>{
    const before=readFileSync(file);
    const out=execFileSync(process.execPath,['cli.mjs','history',...args],{env:{...process.env,HOME:home},encoding:'utf8'});
    assert.deepEqual(before,readFileSync(file));
    return JSON.parse(out);
  };
}
// 12446 input + 23 output including 21 thinking, 500 cached. Configured temperature 0.5.
const row=['0a17220a109e611817481528f4037a0929000000000000e03f','4a0a109e611817481528f403'];
test('history counts each generation once, separates cache and temperature',t=>{
  const run=fixture(t,[row,row]);
  const r=run('10ad60b3');
  assert.equal(r.sessionTokens,24938);
  assert.equal(r.totalsAgree,true);
  assert.deepEqual(r.generations.configuredTemperatureRows,{'0.5':2});
  assert.equal(r.generations.counters.cacheRead,1000);
  assert.equal(r.generations.counters.thinking,42);
  assert.deepEqual(run('--all'),r);
});
test('history never reports malformed or incomplete coverage as full usage',t=>{
  const r=fixture(t,[row,['0aff',''],['0a0422021001','']])();
  assert.equal(r.sessionTokens,null);
  assert.equal(r.generations.observedTokens,12469);
  assert.equal(r.generations.invalid,1);
  assert.equal(r.generations.status,'partial');
});
test('history rejects conflicting totals',t=>{
  const r=fixture(t,[[row[0],'4a0410011802']])();
  assert.equal(r.sessionTokens,null);
  assert.equal(r.totalsAgree,false);
});
test('history handles absent usage and a step-only fallback',t=>{
  const r=fixture(t,[['',row[1]]])();
  assert.equal(r.sessionTokens,12469);
  assert.equal(r.generations.observedTokens,null);
  assert.equal(r.generations.configuredTemperatureRows,null);
});

function field(tag,body) {
  const b=Buffer.from(body);
  assert.ok(b.length<128);
  return Buffer.concat([Buffer.from([tag,b.length]),b]);
}
test('project history uses workspace URIs and exact paths, never title guesses',t=>{
  const run=fixture(t,[row,row],home=>field(58,'file://'+home+'/agentictt/'));
  const r=run('--project=agentictt');
  assert.equal(r.projects[0].recordedTokens,24938);
  assert.equal(r.projects[0].generations,2);
  assert.deepEqual(run('--projects'),r);
  assert.deepEqual(run('--project=agent').projects,[]);
});
test('legacy workspace and unknown counts',t=>{
  const run=fixture(t,[['','']],home=>field(10,field(10,'file://'+home+'/my%20app')));
  const r=run('--project=my app');
  assert.equal(r.projects[0].recordedTokens,null);
  assert.equal(r.projects[0].counted,0);
});
test('mixed workspace sessions are not counted twice',t=>{
  const run=fixture(t,[row],home=>Buffer.concat([field(58,home+'/cc'),field(58,home+'/agentictt')]));
  assert.deepEqual(run('--projects'),{projects:[],unassignedOrUnreadable:1});
});

test('history counts structured completed calls separately from mentions and injected markers',t=>{
  const r=fixture(t,[row],null,db=>{
    db.exec('ALTER TABLE steps ADD COLUMN status INTEGER; ALTER TABLE steps ADD COLUMN step_payload BLOB');
    const insert=db.prepare('INSERT INTO steps VALUES(?,?,?,?)');
    const call=field(34,Buffer.concat([field(18,'call_mcp_tool'),field(26,'{"ServerName":"agy-core","ToolName":"agy_map"}')]));
    insert.run(132,call,3,null);
    insert.run(132,call,7,null);
    insert.run(101,null,3,Buffer.from('AGY-Core JSON is partial'));
    insert.run(15,null,3,Buffer.from('call_mcp_tool'));
  })();
  assert.deepEqual(r.activity,{toolRows:3,decodedToolNames:2,completedCoreCalls:1,suggestionMarkers:0,prefetchMarkers:1});
});
