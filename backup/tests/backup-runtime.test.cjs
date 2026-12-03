// Exercises the real snapshot/recovery flow with a filesystem adapter. macOS-specific
// Foundation, Keychain and launchd calls still require the installer's first-run gate.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.resolve(__dirname,'..');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const file = (id,name,content) => ({id,path:name,mimeType:'text/markdown',size:Buffer.byteLength(content),modifiedTime:'2026-12-03T09:00:00Z',content});
function fixture() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'tasks-backup-'));
  const install = path.join(temp,'installed'), destination = path.join(temp,'snapshots-root');
  fs.mkdirSync(install); fs.copyFileSync(path.join(root,'backup-core.js'),path.join(install,'backup-core.js'));
  const config = path.join(install,'config.json');
  fs.writeFileSync(config,JSON.stringify({format:'tasks-mac-backup-config-v1',endpoint:'https://script.google.com/macros/s/test_id/exec',destination,account:'testuser'}));
  const $ = value => typeof value === 'string' ? {
    stringByStandardizingPath:{stringByResolvingSymlinksInPath:path.resolve(value)},
    writeToFileAtomicallyEncodingError:(target)=>{fs.writeFileSync(target,value,{mode:0o600});return true;},
    dataUsingEncoding:()=>Buffer.from(value)
  } : value;
  $.NSUTF8StringEncoding = 4;
  $.NSFileSize = 'size'; $.NSFileModificationDate = 'mtime';
  $.NSString = {stringWithContentsOfFileEncodingError:p=>fs.existsSync(p)?fs.readFileSync(p,'utf8'):null};
  $.NSProcessInfo = {processInfo:{processIdentifier:process.pid}};
  $.NSUUID = {get UUID(){return {UUIDString:crypto.randomUUID()};}};
  $.NSFileManager = {defaultManager:{
    fileExistsAtPath:p=>fs.existsSync(p),
    createDirectoryAtPathWithIntermediateDirectoriesAttributesError:(p,recursive,attrs)=>{try{fs.mkdirSync(p,{recursive,mode:attrs.NSFilePosixPermissions});return true;}catch{return false;}},
    removeItemAtPathError:p=>{fs.rmSync(p,{recursive:true});return true;},
    attributesOfItemAtPathError:p=>{if(!fs.existsSync(p))return null;const s=fs.statSync(p);return {objectForKey:k=>k==='size'?s.size:{timeIntervalSince1970:s.mtimeMs/1000}};},
    contentsOfDirectoryAtPathError:p=>fs.readdirSync(p),
    moveItemAtPathToPathError:(a,b)=>{if(fs.existsSync(b))return false;fs.renameSync(a,b);return true;},
    copyItemAtPathToPathError:(a,b)=>{fs.copyFileSync(a,b,fs.constants.COPYFILE_EXCL);return true;}
  }};
  $.NSData={alloc:{initWithBase64EncodedStringOptions:b64=>{const b=Buffer.from(b64,'base64');return {length:b.length,writeToFileAtomically:p=>{fs.writeFileSync(p,b);return true;}};}}};
  const ctx=vm.createContext({$,ObjC:{import:()=>{},unwrap:x=>x,deepUnwrap:x=>x},console});
  vm.runInContext(fs.readFileSync(path.join(root,'tasks-backup.jxa.js'),'utf8'),ctx);
  ctx.secretFor=()=> 'test-only-secret';
  ctx.command=(exe,args)=>{
    if(exe.endsWith('/shasum'))return {code:0,out:sha(fs.readFileSync(args[2]))+'  '+args[2],err:''};
    if(exe.endsWith('/chmod')){fs.chmodSync(args[1],parseInt(args[0],8));return {code:0,out:'',err:''};}
    if(exe.endsWith('/ps'))return {code:1,out:'',err:''};
    if(exe.endsWith('/open'))return {code:0,out:'',err:''};
    throw Error('Unexpected subprocess '+exe);
  };
  const data={files:[file('file1','Notes/note--file1.md','# Note'),file('file2','Attachments/photo--file2.bin','\x01\x02bytes')],downloads:0,manifestCalls:0,completeCalls:0};
  ctx.request=(_config,_secret,action,payload)=>{
    if(action==='workspaceBackupManifest'){
      data.manifestCalls++;
      const items=(data.endFiles&&data.manifestCalls%2===0)?data.endFiles:data.files;
      return {ok:true,complete:true,format:'tasks-workspace-backup-v1',createdAt:new Date().toISOString(),rootFolderId:'folder1',files:items.map(({content,...f})=>f)};
    }
    if(action==='workspaceBackupFile'){
      data.downloads++;const f=data.files.find(f=>f.id===payload.fileId);const bytes=Buffer.from(f.content);
      return {ok:true,...f,sha256:data.badHash?'f'.repeat(64):sha(bytes),dataBase64:bytes.toString('base64'),size:bytes.length};
    }
    if(action==='sync')return {ok:true,rev:4,records:[{id:'task1',rev:4,data:{id:'task1',kind:'task',title:'Example',note:'Notes'}}]};
    if(action==='workspaceBackupComplete'){data.completeCalls++;if(data.failReport)throw Error('Offline after snapshot');return {ok:true};}
    throw Error('Unexpected API action '+action);
  };
  return {temp,config,destination,ctx,data,run:()=>ctx.run(['run',config]),names:()=>fs.existsSync(path.join(destination,'snapshots'))?fs.readdirSync(path.join(destination,'snapshots')).filter(x=>!x.startsWith('.')).sort():[],cleanup:()=>fs.rmSync(temp,{recursive:true,force:true})};
}

test('a deleted Drive file remains recoverable from an earlier verified snapshot',t=>{
  const f=fixture();t.after(f.cleanup);
  assert.match(f.run(),/2 Drive files/);
  const first=f.names()[0];
  const initialDownloads=f.data.downloads;
  f.data.files=f.data.files.slice(0,1);
  assert.match(f.run(),/1 Drive files/);
  assert.equal(f.data.downloads,initialDownloads,'unchanged local bytes were verified and reused');
  const recovered=f.ctx.run(['restore',f.config,first,f.temp]);
  assert.equal(fs.readFileSync(path.join(recovered,'Drive files/Notes/note--file1.md'),'utf8'),'# Note');
  assert.equal(fs.readFileSync(path.join(recovered,'Drive files/Attachments/photo--file2.bin'),'utf8'),'\x01\x02bytes');
  assert.equal(JSON.parse(fs.readFileSync(path.join(recovered,'tasks.json'),'utf8')).records[0].title,'Example');
  assert.equal(f.names().length,2);
  assert.throws(()=>f.ctx.run(['restore',f.config,first,f.temp]),/already exists/);
});

test('a corrupt download cannot produce a completed snapshot or successful report',t=>{
  const f=fixture();t.after(f.cleanup);f.data.badHash=true;
  assert.throws(f.run,/checksum/);
  assert.equal(f.names().length,0);assert.equal(f.data.completeCalls,0);
  const status=JSON.parse(fs.readFileSync(path.join(f.destination,'status.json'),'utf8'));
  assert.equal(status.state,'error');assert.equal(status.lastSuccess,null);
  assert.equal(fs.existsSync(path.join(f.destination,'.backup-lock')),false);
});

test('a changing inventory leaves previous snapshots intact and never publishes the partial one',t=>{
  const f=fixture();t.after(f.cleanup);f.run();
  const names=f.names();
  f.data.endFiles=[...f.data.files,file('file3','Notes/new--file3.md','New')];
  assert.throws(f.run,/changed during backup/);
  assert.deepEqual(f.names(),names);assert.equal(f.data.completeCalls,1);
  const status=JSON.parse(fs.readFileSync(path.join(f.destination,'status.json'),'utf8'));
  assert.equal(status.state,'error');assert.ok(status.lastSuccess);
});

test('locally corrupted cached bytes are downloaded and verified again',t=>{
  const f=fixture();t.after(f.cleanup);f.run();
  const before=f.data.downloads;
  const objectPath=path.join(f.destination,'objects',sha(Buffer.from('# Note')));
  fs.chmodSync(objectPath,0o600);fs.writeFileSync(objectPath,'bad');
  f.run();assert.equal(f.data.downloads,before+1);
  assert.equal(fs.readFileSync(objectPath,'utf8'),'# Note');
});

test('a failed completion report does not invalidate a complete local backup',t=>{
  const f=fixture();t.after(f.cleanup);f.data.failReport=true;
  assert.match(f.run(),/could not be notified/);assert.equal(f.names().length,1);
  const status=JSON.parse(fs.readFileSync(path.join(f.destination,'status.json'),'utf8'));
  assert.equal(status.state,'ok');assert.ok(status.lastSuccess);assert.ok(status.notice);
});

test('deep Drive paths remain recoverable within macOS path limits',t=>{
  const f=fixture();t.after(f.cleanup);
  const longPath=Array.from({length:9},(_,i)=>'folder'+i+'-'+ 'x'.repeat(110)).join('/')+'/file1 — Details.md';
  f.data.files=[file('file1',longPath,'Deeply nested note')];
  f.run();
  const recovered=f.ctx.run(['restore',f.config,f.names()[0],f.temp]);
  const map=JSON.parse(fs.readFileSync(path.join(recovered,'recovery-map.json'),'utf8'));
  assert.equal(map[0].originalPath,longPath);
  assert.match(map[0].recoveredPath,/^Long paths\/000001-/);
  const recoveredFile=path.join(recovered,map[0].recoveredPath);
  assert.ok(Buffer.byteLength(recoveredFile.normalize('NFD'))<1000);
  assert.equal(fs.readFileSync(recoveredFile,'utf8'),'Deeply nested note');
  assert.equal(sha(fs.readFileSync(recoveredFile)),map[0].sha256);
});
