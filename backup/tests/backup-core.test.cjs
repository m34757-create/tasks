const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../backup-core.js');

const file = (extras = {}) => ({id:'file_1',path:'Notes/Review--file_1.md',mimeType:'text/markdown',size:4,modifiedTime:'2026-12-03T08:30:00Z',...extras});
const manifest = (files = [file()]) => ({ok:true,complete:true,format:core.FORMAT,createdAt:'2026-12-03T09:00:00Z',rootFolderId:'root_1',files});
const hash = 'a'.repeat(64);

test('only the existing HTTPS Apps Script exec endpoint is accepted', () => {
  assert.equal(core.endpoint('https://script.google.com/macros/s/example_ID/exec'), 'https://script.google.com/macros/s/example_ID/exec');
  for (const url of ['http://script.google.com/macros/s/example/exec', 'https://script.google.com.evil.test/macros/s/a/exec', 'https://script.google.com/macros/s/a/dev', 'https://script.google.com/macros/s/a/exec?secret=x']) assert.throws(() => core.endpoint(url));
});

test('partial inventories never qualify as backups', () => {
  assert.equal(core.manifest(manifest()).files.length, 1);
  for (const patch of [{complete:false},{complete:undefined},{format:'other'},{ok:false},{createdAt:'bad date'}]) assert.throws(() => core.manifest({...manifest(),...patch}));
});

test('file names cannot escape the recovery folder or collide on macOS', () => {
  for (const path of ['/etc/passwd','../note.md','Notes/../../file','Notes\\file','Notes/./file','Notes//file','Notes/file\nmd','Notes/fi\0le','Notes/a:b']) assert.throws(() => core.manifest(manifest([file({path})])));
  assert.throws(() => core.manifest(manifest([file(),file({id:'file_2',path:'notes/review--FILE_1.MD'})])));
  assert.throws(() => core.manifest(manifest([file({path:'Notes/café.md'}),file({id:'file_2',path:'Notes/cafe\u0301.md'})])));
  assert.throws(() => core.manifest(manifest([file({path:'Notes/'+ '文'.repeat(80) + '.md'})])));
  assert.throws(() => core.manifest(manifest([file({path:'Notes/bad\ud800.md'})])));
  assert.equal(core.clipUtf8('文'.repeat(100), 9),'文文文');
  assert.equal(core.clipUtf8('é'.repeat(100), 9),'ééé');
});

test('duplicate Drive IDs and silently oversized inventories are rejected', () => {
  assert.throws(() => core.manifest(manifest([file(),file({path:'Other.md'})])));
  assert.throws(() => core.manifest(manifest(Array.from({length:5001},(_,i)=>file({id:'f'+i,path:'f'+i})))));
});

test('inventory comparison ignores enumeration order but detects deletion and edits', () => {
  const a = manifest([file(),file({id:'file_2',path:'Attachments/image.png'})]);
  const b = manifest([...a.files].reverse());
  assert.equal(core.unchanged(a,b),true);
  assert.throws(() => core.unchanged(a,manifest([file()])));
  assert.throws(() => core.unchanged(a,{...b,rootFolderId:'other'}));
  assert.throws(() => core.unchanged(a,manifest([file({modifiedTime:'2026-12-03T09:01:00Z'}),a.files[1]])));
});

test('download identity, modification time, base64 and byte count are verified', () => {
  const response = {ok:true,id:'file_1',path:file().path,modifiedTime:file().modifiedTime,dataBase64:Buffer.from('note').toString('base64'),size:4,sha256:hash};
  assert.equal(core.fileResponse(file(),response),response);
  for(const patch of [{id:'other'},{path:'other.md'},{modifiedTime:'2026-12-03T09:01:00Z'},{dataBase64:'bm90ZQ'},{dataBase64:'<html>'},{size:3},{size:30*1024*1024},{sha256:'bad'}]) assert.throws(()=>core.fileResponse(file(),{...response,...patch}));
  assert.equal(core.fileResponse(file(),{...response,dataBase64:'',size:0}).size,0);
});

test('task export keeps recoverable fields and strips local sync internals', () => {
  const data = {id:'task_1',kind:'task',title:'A task',note:'## Details',attachments:[{id:'image'}],_dirty:true,_base:{title:'old'}};
  const result = core.taskExport({ok:true,rev:8,records:[{id:'task_1',rev:8,data}]});
  assert.equal(result.serverRevision,8);
  assert.deepEqual(result.records,[{id:'task_1',kind:'task',title:'A task',note:'## Details',attachments:[{id:'image'}]}]);
  assert.equal(data._dirty,true);
  assert.throws(()=>core.taskExport({ok:true,rev:8,records:[{id:'wrong',data}]}));
  assert.throws(()=>core.taskExport({ok:true,rev:8,records:[{id:'task_1',data},{id:'task_1',data}]}));
});

test('optional list notes are preserved in the canonical task backup', () => {
  const data = {id:'list-note-today',kind:'listnote',title:'Today notes',note:'# Details',driveNote:{enabled:true,fileId:'drive_file_1'}};
  const result = core.taskExport({ok:true,rev:9,records:[{id:data.id,rev:9,data}]});
  assert.deepEqual(result.records,[data]);
});

test('settings and future record kinds are backed up without a lossy UI whitelist', () => {
  const data = [{id:'tasks-tag-catalog',kind:'settings',tags:['Important','Critical']},{id:'new-feature-1',kind:'future-kind',details:{custom:true},_futureMetadata:{version:2}}];
  const result = core.taskExport({ok:true,rev:10,records:data.map(item=>({id:item.id,rev:10,data:item}))});
  assert.deepEqual(result.records,data);
  assert.throws(()=>core.taskExport({ok:true,rev:10,records:[{id:'bad',data:{id:'bad',kind:{bad:true}}}]}));
});

test('restoration requires complete snapshots and cryptographic object references', () => {
  const value = {format:core.FORMAT,complete:true,createdAt:'2026-12-03T09:00:00Z',files:[{...file(),sha256:hash,size:4}],tasksSha256:hash};
  assert.equal(core.snapshot(value),value);
  assert.throws(()=>core.snapshot({...value,complete:false}));
  assert.throws(()=>core.snapshot({...value,tasksSha256:'../elsewhere'}));
  assert.throws(()=>core.snapshot({...value,files:[{...value.files[0],sha256:'../elsewhere'}]}));
});

test('LaunchAgent XML escapes special characters in the users path', () => {
  assert.equal(core.xml('/Users/A & B/"Tasks" <backup>'),'/Users/A &amp; B/&quot;Tasks&quot; &lt;backup&gt;');
});
