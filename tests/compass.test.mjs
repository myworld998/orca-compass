// A synthetic home for the duration of this test process. No account data is used.
import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
os.homedir = () => 'C:\\Users\\Example'
syncBuiltinESMExports()
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import fs from 'node:fs'
import { installedKey } from '../worker.mjs'
import { openSource } from '../source.mjs'
import { createController } from '../controller.mjs'
import { extractGoal, barText } from '../goal.mjs'
import { analyze, summarize } from '../activity.mjs'
import { cleanPath, collectFiles, revealFile } from '../files.mjs'
import { navigationRequest, navigateChat } from '../navigate.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'compass-unit-'))
  const profile = join(root, 'profiles', 'sample')
  mkdirSync(profile, { recursive: true })
  const layout = new DatabaseSync(join(profile, 'profile-state.db'))
  const journal = new DatabaseSync(join(root, 'agent-session-domain.db'))
  let reader
  t.after(() => {
    reader?.close()
    layout.close()
    journal.close()
    rmSync(root, { recursive: true, force: true })
  })
  layout.exec(`CREATE TABLE profile_state_document_parts(domain,part_key PRIMARY KEY,payload);
    CREATE TABLE profile_state_documents(domain PRIMARY KEY,payload);
    INSERT INTO profile_state_documents VALUES ('ui','{"activeView":"terminal"}')`)
  journal.exec(`
    CREATE TABLE journal_chat_state(session_id PRIMARY KEY,epoch,last_sequence);
    CREATE TABLE journal_items(session_id,epoch,item_id,revision,sequence,ordinal,hidden,root,
      subagent_row,kind,message_role,command_entry,context_clear,payload_json,assistant_prose);
    CREATE TABLE journal_submission_attempts(session_id,epoch,item_id,current,admitted_personal);
    INSERT INTO journal_chat_state VALUES ('a','e',0),('b','e',0),('new','e',0);`)
  const write = layout.prepare("INSERT OR REPLACE INTO profile_state_document_parts VALUES('workspaceSession',?,?)")
  const set = (keys, value) => write.run(JSON.stringify(keys), JSON.stringify(value))
  const tab = (id, g) => ({ id: 'tab-' + id, groupId: g, worktreeId: 'w', contentType: 'agent-session',
    entityId: id, executionHostId: 'local', label: '相同标题' })
  set(['activeWorktreeId'], 'w')
  set(['activeWorkspaceExecutionHostId'], 'local')
  set(['activeGroupIdByWorktree', 'w'], 'left')
  set(['activeTabTypeByWorktree', 'w'], 'agent-session')
  set(['unifiedTabs', 'w'], [tab('a','left'), tab('b','left'), tab('new','right')])
  function select(id) {
    set(['tabGroups','w'], [{ id: 'left', activeTabId: 'tab-' + id }, { id: 'right', activeTabId: 'tab-new' }])
  }
  function add(id, n, text, flags = {}) {
    const role = flags.role || 'user'
    const payload = JSON.stringify({ observedAt: 1700000000000+n,body: flags.body || { role, blocks: [{ type: 'text', text }] } })
    const item = id + '-' + n
    journal.prepare("INSERT INTO journal_items VALUES(?,'e',?,0,?,?,?,1,?,?,?,0,?,?,?)")
      .run(id, item, n, n, +!!flags.hidden, +!!flags.subagent, flags.kind || 'message',role, +!!flags.clear, payload, +(role==='assistant'))
    journal.prepare("UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?").run(n,id)
    if (flags.machine) journal.prepare("INSERT INTO journal_submission_attempts VALUES(?,'e',?,1,0)").run(id,item)
  }
  select('a')
  add('a',1,'内部消息',{ hidden: true })
  add('a',2,'其他角色',{ role: 'assistant' })
  add('a',3,'非本人',{ machine: true })
  add('a',4,'支线',{ subagent: true })
  add('a',5,'请帮我规划一场展览。')
  add('b',1,'做一份照片目录')
  reader = openSource(root)
  return { reader, select, add, set, profile, root, layout, journal }
}

test('A forwarded message, notice or stopped prompt cannot become the goal', t => {
  const {reader,set,add}=fixture(t)
  set(['activeGroupIdByWorktree','w'],'right')
  let index=0
  for (const marker of [{from:'relay'}, {orcaNotice:true}, {stoppedBeforeStart:true}]) {
    add('new',++index,'',{body:{role:'user',blocks:[{type:'text',text:'automated event'}],...marker}})
    assert.equal(reader.read().status,'empty')
  }
  add('new',++index,'整理布展清单')
  assert.equal(reader.read().original,'整理布展清单')
})

test('Other surfaces and unsupported message shapes do not expose stale content', t => {
  const {reader,layout,journal} = fixture(t)
  assert.equal(reader.read().status,'ready')
  for (const name of ['bots','settings']) {
    layout.prepare("UPDATE profile_state_documents SET payload=? WHERE domain='ui'").run(JSON.stringify({activeView:name}))
    assert.equal(reader.read().status,'inactive')
  }
  layout.prepare("UPDATE profile_state_documents SET payload=? WHERE domain='ui'").run(JSON.stringify({activeView:'terminal'}))
  const put = journal.prepare("UPDATE journal_items SET payload_json=? WHERE item_id='a-5'")
  for (const bad of ['null','{','{}']) {
    put.run(bad)
    assert.equal(reader.read(true).status,'error')
  }
  put.run(JSON.stringify({body:{role:'user',blocks:[null,{type:'text',text:'测试'}]}}))
  assert.equal(reader.read(true).original,'测试')
})

function mock(source, store = new Map()) {
  const published = [], bar = []
  const storage = { get: key => store.get(key), set: (k,v) => store.set(k,v), delete: k => store.delete(k) }
  const c = createController({source, storage, publish: data => published.push(data), updateBar: b => bar.push(b)})
  return { c, published, store, bar, storage }
}

test('First human message survives a long conversation and is anchored to the selected split', t => {
  const { reader, set, add } = fixture(t)
  const a = reader.read()
  assert.equal(a.original, '请帮我规划一场展览。')
  for (let i = 6; i < 155; i++) add('a',i,'新问题')
  assert.deepEqual(reader.read(),a)
  set(['activeGroupIdByWorktree','w'],'right')
  assert.equal(reader.read().status,'empty')
  add('new',1,'首问')
  assert.equal(reader.read().original,'首问')
  set(['activeTabTypeByWorktree','w'],'file')
  assert.equal(reader.read().status,'inactive')
  set(['activeTabTypeByWorktree','w'],'agent-session')
  set(['activeWorkspaceExecutionHostId'],'other')
  assert.equal(reader.read().status,'inactive')
})

test('Two identically named tabs: save, switch, reject stale action, reopen, then reset', async t => {
  const { reader, select } = fixture(t)
  const { c, store, published, bar } = mock(reader)
  const a = await c.snapshot()
  assert.equal(a.goal, '规划一场展览')
  await c.tick()
  assert.equal(published.length,1)
  assert.equal(bar.length,1)
  const pinned = await c.save({key:a.key,goal:'  确认场地  '})
  assert.equal(pinned.state.pinned,true)
  assert.equal(pinned.state.goal,'确认场地')
  assert.deepEqual([...store.values()], ['确认场地'])
  select('b')
  const b = await c.tick()
  assert.notEqual(a.key,b.key)
  assert.equal(b.pinned,false)
  assert.equal((await c.reset({key:a.key})).ok,false)
  assert.equal((await c.save({key:a.key,goal:'覆盖'})).ok,false)
  assert.equal((await c.save({key:b.key,goal:'x'.repeat(401)})).ok,false)
  assert.equal((await c.save({key:b.key,goal:' '})).ok,false)
  select('a')
  const reopened = mock(reader,store).c
  assert.equal((await reopened.snapshot()).goal,'确认场地')
  assert.equal((await reopened.reset({ key:a.key })).state.goal,a.goal)
  assert.ok([...store.keys()].every(key=>key.startsWith('visit.')))
})

test('A clear operation cannot inherit pinned goals', async t => {
  const { reader, add } = fixture(t)
  const { c } = mock(reader)
  const a = await c.snapshot()
  await c.save({key:a.key,goal:'旧目标'})
  add('a',6,'清空',{clear:true})
  const cleared = await c.tick()
  assert.equal(cleared.status,'empty')
  assert.equal(cleared.original,'')
  add('a',7,'重新开始')
  const fresh = await c.tick()
  assert.notEqual(fresh.key,a.key)
  assert.equal(fresh.goal,'重新开始')
})

test('During storage read, tab switches clear content before a new push', async t => {
  const { reader, select } = fixture(t)
  const { c, storage, published } = mock(reader)
  storage.get = async () => { select('b'); return '甲的目标' }
  const first = await c.snapshot()
  assert.equal(first.original,'')
  storage.get = async () => null
  assert.equal((await c.tick()).original,'做一份照片目录')
  assert.ok(published.every(row => row.goal !== '甲的目标'))
})

test('Errors do not retain or log the last chat and missing profiles are never guessed', async t => {
  const {reader,root} = fixture(t)
  const {c, bar} = mock(reader)
  await c.tick()
  reader.read = () => { throw new Error('private') }
  const failed = await c.tick()
  assert.equal(failed.status,'error')
  assert.equal(failed.original,'')
  assert.ok(!JSON.stringify(failed).includes('private'))
  assert.equal(bar.at(-1).text,'主线')
  mkdirSync(join(root,'profiles','other'))
  new DatabaseSync(join(root,'profiles','other','profile-state.db')).close()
  assert.throws(() => openSource(root), /ambiguous_profile/)
})

test('Extraction keeps a purpose, honors the status bar privacy guard, and handles non-text', () => {
  assert.equal(extractGoal('背景。能不能做一本画册呢，要求简洁，目的是展示春日风光，这样方便翻阅'), '做一本画册，展示春日风光')
  assert.equal(extractGoal(''), '')
  assert.equal(barText({status:'ready',goal:'看看 https://example.org 的说明'}).text, '主线')
  assert.ok(extractGoal('花'.repeat(500)).length < 100)
})

const ai = {role:'assistant'}
test('Away summary freezes the interval, survives reopen, acknowledges and does not count active replies',async t=>{
  const {reader,select,add}=fixture(t)
  add('a',6,'已经确定场地。',ai)
  const {c,store}=mock(reader)
  const start=await c.snapshot()
  assert.equal(start.recap.mode,'recent')
  select('b')
  await c.tick()
  add('a',7,'首批海报已导出。',ai)
  add('a',8,'你想用横版还是竖版？',ai)
  add('a',9,'已标好位置。',{...ai,subagent:true})
  add('a',10,'隐藏的消息。',{...ai,hidden:true})
  select('a')
  const returned=await c.tick()
  assert.equal(returned.recap.mode,'away')
  assert.equal(returned.recap.count,2)
  assert.deepEqual(returned.recap.items.map(v=>v.text),['首批海报已导出。','你想用横版还是竖版？'])
  assert.ok(returned.recap.returnedAt>=returned.recap.leftAt)
  assert.ok(!JSON.stringify([...store]).includes('海报'))
  add('a',11,'刚刚又补了竖版。',ai)
  const reopened=mock(reader,store).c
  assert.deepEqual((await reopened.snapshot()).recap, returned.recap)
  const recent=(await reopened.seen({key:returned.key})).state.recap
  assert.equal(recent.mode,'recent')
  assert.ok(recent.items.some(x=>x.text.includes('刚刚')))
  select('b');await reopened.tick()
  select('a')
  const back=await reopened.tick()
  assert.equal(back.recap.count,0)
  add('a',12,'文件再次归档完成。',ai)
  assert.equal((await reopened.tick()).recap.mode,'recent')
})

test('Memo and V1 pinned goal are separate, survive restart, and do not cross tabs or /clear',async t=>{
  const {reader,select,add}=fixture(t)
  const key=reader.read().key
  const store=new Map([['goal.'+key,'原来的目标']])
  const {c}=mock(reader,store)
  assert.equal((await c.tick()).goal,'原来的目标')
  assert.equal((await c.memo({key,memo:'字'.repeat(1001)})).ok,false)
  assert.equal((await c.memo({key,memo:null})).ok,false)
  const saved=await c.memo({key,memo:'下次先看样片\n不要发布'})
  assert.equal(saved.state.goal,'原来的目标')
  assert.equal(saved.state.memo,'下次先看样片\n不要发布')
  const c2=mock(reader,store).c
  assert.equal((await c2.snapshot()).memo,saved.state.memo)
  select('b')
  assert.equal((await c2.memo({key,memo:'迟到请求'})).ok,false)
  assert.equal((await c2.snapshot()).memo,'')
  select('a')
  assert.equal((await c2.tick()).memo,saved.state.memo)
  assert.equal((await c2.memo({key,memo:''})).state.memo,'')
  assert.equal(store.get('goal.'+key),'原来的目标')
  await c2.memo({key,memo:'原来的便签'})
  add('a',6,'/clear',{clear:true})
  add('a',7,'换个项目')
  const next=await c2.tick()
  assert.notEqual(next.key,key)
  assert.equal(next.memo,'')
  assert.equal(next.pinned,false)
  assert.equal(next.recap.count,0)
})

test('Pending choices ignore automated messages, support undo, hide after personal answer',async t=>{
  const {reader,select,add}=fixture(t)
  add('a',6,'已对比两版。你希望采用 A 还是 B？',ai)
  add('a',7,'> 你要选择哪种报价？\n代码说明。\n~~~\n你想选哪版？\n~~~',ai)
  add('a',8,'工作进展',{machine:true})
  const {c,store}=mock(reader)
  const {key,decisions}=await c.snapshot()
  assert.deepEqual(decisions.map(d=>d.text),['你希望采用 A 还是 B？'])
  assert.match(decisions[0].context,/已对比/)
  const id=decisions[0].id
  assert.equal((await c.decision({key,id:'other',done:true})).ok,false)
  assert.equal((await c.decision({key,id,done:true})).state.decisions[0].done,true)
  assert.equal((await mock(reader,store).c.snapshot()).decisions[0].done,true)
  assert.equal((await c.decision({key,id,done:false})).state.decisions[0].done,false)
  select('b')
  assert.equal((await c.decision({key,id,done:true})).ok,false)
  select('a')
  add('a',9,'请用 A。')
  assert.equal((await c.tick()).decisions.length,0)
  add('a',10,'',{...ai,kind:'tool-call',body:{name:'functions.request_user_input_async',input:{questions:[{title:'哪一个作为封面？'}]},state:'completed'}})
  const ask=await c.tick()
  assert.equal(ask.decisions[0].text,'哪一个作为封面？')
  add('a',11,'',{...ai,kind:'tool-call',body:{name:'execute',input:{questions:[{title:'不应显示'}]},output:'选哪版？'}})
  assert.equal((await c.tick()).decisions.length,1)
})

test('Collect local links, quoted outputs and file changes without treating paths as executable input', async t=>{
  const {reader,add,select}=fixture(t)
  add('a',6,'[样片](C:/Users/Example/Documents/展览/样片%20A.mp4) ![图](C:/Users/Example/Documents/展览/图.png) [另一处](C:/Users/Example/Documents/展览/图.png) [目录](C:/Users/Example/Documents/展览/)',ai)
  add('a',7,'目标文件 '+String.fromCharCode(96)+'C:\\Users\\Example\\Documents\\展览\\讲稿.docx'+String.fromCharCode(96),ai)
  add('a',8,'',{kind:'diff',body:{path:'C:\\Users\\Example\\Documents\\展览\\图.png',patch:{head:'private'}}})
  add('a',9,'',{kind:'diff',body:{path:'C:\\Users\\Example\\Documents\\展览\\程序.py',patch:{head:'secret'}}})
  add('a',10,'[外链](https://example.com/example.pdf) [跳转](C:/Users/Example/Documents/a.url) [凭据](C:/Users/Example/Documents/.env) [密钥](C:/Users/Example/Documents/credentials.json)',ai)
  const revealed=[]
  const c=createController({source:reader,storage:{get:()=>null,set:()=>{}},reveal:f=>revealed.push(f),publish:()=>{},updateBar:()=>{}})
  const {key,files}=await c.snapshot()
  assert.deepEqual(files.map(f=>f.name).sort(),['样片 A.mp4','图.png','展览','讲稿.docx','程序.py'].sort())
  assert.equal(files.find(f=>f.name==='图.png').source,'回复链接')
  assert.equal(files.find(f=>f.name==='程序.py').source,'改动记录')
  assert.equal((await c.reveal({key,id:'arbitrary',path:'C:\\Users\\Example\\Documents\\a.exe'})).ok,false)
  assert.equal(revealed.length,0)
  assert.equal((await c.reveal({key,id:files[0].id,path:'C:\\Users\\Example\\Documents\\a.exe'})).ok,true)
  assert.equal(revealed[0].path,files[0].path)
  select('b')
  assert.equal((await c.reveal({key,id:files[0].id})).ok,false)
  assert.equal(revealed.length,1)
})

test('Jump binds the full path, source revision and prompt, never a panel path or an Explorer action',async t=>{
  const {reader,add,select}=fixture(t)
  add('a',6,'[图](C:/Users/Example/Documents/a/1.png) [图](C:/Users/Example/Documents/b/1.png)',ai)
  add('a',7,'',{body:{role:'user',from:'an-agent',blocks:[]}})
  add('a',8,'另一轮任务')
  add('a',9,'[图](E:/别处/1.png)',ai)
  const calls=[]
  const c=createController({source:reader,storage:{get:()=>null,set:()=>{}},
    navigate:(target,check)=>{assert.ok(check()); calls.push(target);return 'message'},
    reveal:()=>assert.fail(),publish:()=>{},updateBar:()=>{}})
  const {key,files}=await c.snapshot()
  const [other,a,b]=files
  assert.equal(files.length,3)
  assert.ok(!('ordinal' in a))
  assert.notEqual(a.jumpId,b.jumpId)
  assert.deepEqual(await c.jump({key,id:a.id,jumpId:b.jumpId}),{ok:false})
  assert.deepEqual(await c.jump({key,id:a.id}),{ok:false})
  assert.deepEqual(await c.jump({key,...a,path:'D:\\untrusted.exe'}),{ok:true,landed:'message'})
  assert.equal(calls[0].path,'C:\\Users\\Example\\Documents\\a\\1.png')
  assert.equal(calls[0].index,1)
  assert.equal(calls[0].count,2)
  assert.equal(calls[0].start,1700000000005)
  assert.equal(calls[0].end,1700000000008)
  assert.equal(calls[0].at,1700000000006)
  assert.equal(calls[0].button,'compass-jump-'+key+'-'+a.jumpId)
  assert.ok(!JSON.stringify(navigationRequest(calls[0])).includes('展览'))
  assert.equal(other.canReveal,false)
  assert.equal((await c.jump({key,...other})).ok,true)
  assert.equal(calls[1].index,2)
  add('a',10,'[又一次](C:/Users/Example/Documents/a/1.png)',ai)
  assert.equal((await c.jump({key,...a})).ok,false)
  const newer=(await c.snapshot()).files.find(f=>f.id===a.id)
  assert.notEqual(newer.jumpId,a.jumpId)
  assert.equal((await c.jump({key,...newer})).ok,true)
  assert.equal(calls[2].at,1700000000010)
  select('b')
  assert.equal((await c.jump({key,...newer})).ok,false)
  assert.equal(calls.length,3)
})

test('Diffs use the dated final reply of the source turn even outside the recap window; clear invalidates it',t=>{
  const {reader,add}=fixture(t)
  for (let n=6;n<220;n++) add('a',n,'旧回复',ai)
  add('a',220,'',{kind:'diff',body:{path:'C:/Users/Example/Documents/a/report.md'}})
  add('a',221,'本轮完成',ai)
  add('a',222,'后续工作')
  add('a',223,'另一轮已完成',ai)
  const {key}=reader.read()
  const file=reader.activity(key).files[0]
  const target=reader.target(key,file.jumpId)
  assert.equal(target.diff,true)
  assert.equal(target.reply,1700000000221)
  assert.equal(target.start,1700000000005)
  assert.equal(target.end,1700000000222)
  add('a',224,'',{clear:true,kind:'event'})
  add('a',225,'新的目标')
  assert.notEqual(reader.read().key,key)
  assert.equal(reader.target(key,file.jumpId),undefined)
})

test('Navigation runs outside the poll queue, rejects double clicks and cancels after a switch',async t=>{
  const {reader,add,select}=fixture(t)
  add('a',6,'[稿](C:/Users/Example/Documents/test.pdf)',ai)
  let release,ready
  const started=new Promise(r=>ready=r)
  const pending=new Promise(r=>release=r)
  const checks=[]
  const c=createController({source:reader,storage:{get:()=>null,set:()=>{}},
    navigate:async (_,check)=>{checks.push(check());ready();await pending;checks.push(check());return 'turn'},
    publish:()=>{},updateBar:()=>{}})
  const {key,files}=await c.snapshot()
  const action={key,...files[0]}
  const first=c.jump(action)
  await started
  assert.equal((await c.jump(action)).ok,false)
  select('b')
  assert.notEqual((await c.tick()).key,key)
  release()
  assert.equal((await first).ok,false)
  assert.deepEqual(checks,[true,false])
  assert.equal(await navigateChat({},()=>false),undefined)
})

test('Navigation sends only data via stdin and answers every check or terminates the helper',async t=>{
  if (process.platform!=='win32') return t.skip('Windows helper')
  const target={button:'compass-jump-'+'0'.repeat(40)+'-'+'1'.repeat(24),
    path:'C:\\Users\\Example\\Documents\\展示, 2026 & $(x).png',workspace:'C:\\Users\\Example\\Documents',index:1,count:1,at:1700000000001}
  let checks=0,limit=1,kills=0
  const mockSpawn=t.mock.method(childProcess,'spawn',(exe,args,opts)=>{
    assert.equal(opts.windowsHide,true)
    assert.equal(opts.shell,false)
    assert.match(exe,/\\PowerShell\\7\\pwsh\.exe$/i)
    assert.equal(args.at(-1), join(import.meta.dirname, '..', 'navigate.ps1'))
    assert.ok(!args.join(' ').includes('展示'))
    const child=new EventEmitter()
    child.stdin=new PassThrough()
    child.stdout=new PassThrough()
    child.kill=()=>{kills++;child.stdout.end();child.emit('close',1)}
    child.stdin.on('data',data=>{
      const line=String(data).trim()
      if(line==='ok') checks++
      else assert.equal(JSON.parse(line).path,target.path)
      queueMicrotask(()=>{
        if(checks<limit) child.stdout.write('check\r\n')
        else {child.stdout.end('message\r\n');child.emit('close',0)}
      })
    })
    return child
  })
  syncBuiltinESMExports()
  try {
    assert.equal(await navigateChat(target,()=>true),'message')
    let ticks=0
    checks=0
    assert.equal(await navigateChat(target,()=>++ticks===1),undefined)
    assert.equal(kills,1)
    checks=0
    limit=33
    assert.equal(await navigateChat(target,()=>true),undefined)
    assert.equal(kills,2)
    assert.equal(checks,32)
    assert.equal(await navigateChat(target,()=>true,AbortSignal.abort()),undefined)
    assert.equal(mockSpawn.mock.calls.length,3)
  } finally {mockSpawn.mock.restore();syncBuiltinESMExports()}
})

test('Reject device names, traversal, credentials, alternate streams and network locations',()=>{
  for (const path of ['\\\\server\\share\\a.pdf','file://server/a.pdf','C:/Users/Example/Documents/../a.txt',
    'C:/Users/Example/Documents/%2e%2e/a.pdf','C:/Windows/demo.txt','C:/Users/Example/Documents/a:b.docx','C:/Users/Example/Documents/CON.pdf',
    'C:/Users/Example/Documents/wechat-offline-viewer/export.pdf','C:/Users/Example/Documents/f/.env.local','C:/Users/Example/Documents/.local/task.md',
    'C:/Users/Example/Documents/accounts/account_keys.json','C:/Users/Example/Documents/id_rsa.private.key','C:/Users/Example/Documents/%00.pdf'])
      assert.equal(cleanPath(path),'',path)
  const f=collectFiles([{type:'diff',path:'src/example.py',at:0}], 'C:/Users/Example/Documents/project')
  assert.equal(f[0].path,'C:\\Users\\Example\\Documents\\project\\src\\example.py')
  assert.equal(collectFiles([{type:'reply',text:'[示例](C:/Users/Example/Documents/launch.exe)'}]).length,0)
})

test('An explicit Folder click must request a visible Explorer selection',async t=>{
  const file='C:\\Users\\Example\\Documents\\a,b.png'
  const [item]=collectFiles([{type:'diff',path:file,at:0}])
  assert.equal(item.canReveal,true)
  if(process.platform!=='win32') return t.skip('Windows Explorer only')
  const stat=t.mock.method(fs,'lstatSync',()=>({isSymbolicLink:()=>false,isFile:()=>true}))
  const real=t.mock.method(fs.realpathSync,'native',p=>p)
  const calls=[]
  const mockSpawn=t.mock.method(childProcess,'spawn',(exe,args,options)=>{
    calls.push({exe,args,options})
    const child=new EventEmitter()
    child.unref=()=>{}
    queueMicrotask(()=>child.emit('spawn'))
    return child
  })
  syncBuiltinESMExports()
  try {
    await revealFile(item)
    assert.equal(calls.length,1)
    assert.equal(calls[0].exe,join(process.env.SystemRoot,'explorer.exe'))
    assert.deepEqual(calls[0].args,['/select,"'+file+'"'])
    assert.equal(calls[0].options.shell,false)
    assert.equal(calls[0].options.windowsVerbatimArguments,true)
    assert.equal(calls[0].options.windowsHide,false)
  } finally {
    mockSpawn.mock.restore()
    stat.mock.restore()
    real.mock.restore()
    syncBuiltinESMExports()
  }
})

test('A hidden answer, new epoch and malformed items never import another chat history', async t=>{
  const {reader,add,journal}=fixture(t)
  add('a',6,'已经完成。你想查看哪一版？',ai)
  add('a',7,'不可以',{hidden:true})
  const {c}=mock(reader)
  const s=await c.snapshot()
  assert.equal(s.decisions.length,1)
  journal.prepare("UPDATE journal_items SET payload_json='{' WHERE ordinal=6 AND session_id='a'").run()
  assert.equal((await c.snapshot()).decisions.length,0)
  journal.prepare("UPDATE journal_chat_state SET epoch='e2' WHERE session_id='a'").run()
  assert.equal((await c.tick()).status,'empty')
})

test('Summaries strip formatting, skip boilerplate and preserve failures beside successes',()=>{
  const event=(seq,text)=>({type:'reply',seq,at:seq,id:'m'+seq,text})
  const list=[event(1,'之前的结论。'),event(2,'你好，**导出完成**。'),event(3,'我准备继续。\\n测试失败，仍需修复。'.replace('\\n','\n')),event(4,'导出完成。')]
  const r=summarize(analyze(list,4),{start:1,end:4,leftAt:2,returnedAt:5})
  assert.equal(r.count,3)
  assert.deepEqual(r.items.map(s=>s.text),['测试失败，仍需修复。','导出完成。'])
})

test('A memo request during a tab change is checked after awaiting disk access', async t=>{
  const {reader,select}=fixture(t)
  const {c,storage,store}=mock(reader)
  const start=await c.snapshot()
  storage.get=async()=>{ select('b'); return null }
  const outcome=await c.memo({key:start.key,memo:'不可进乙'})
  assert.equal(outcome.ok,false)
  assert.equal([...store.keys()].filter(k=>k.startsWith('memo.')).length,0)
})

test('Manual away works with no tab switch, survives restart, and rejects duplicate and stale requests', async t=>{
  const {reader,add,select}=fixture(t)
  const {c,store}=mock(reader)
  const {key}=await c.snapshot()
  assert.equal((await c.away({key,away:false})).ok,false)
  assert.equal((await c.away({key,away:'true'})).ok,false)
  const mark=await c.away({key,away:true})
  assert.equal(mark.state.recap.manual,true)
  add('a',6,'已核对 12 张照片。',ai)
  const c2=mock(reader,store).c
  assert.deepEqual((await c2.snapshot()).recap,mark.state.recap)
  assert.equal((await c2.away({key,away:true})).ok,false)
  assert.equal((await c2.seen({key})).ok,false)
  add('a',7,'展览导览已完成。',ai)
  const back=await c2.away({key,away:false})
  assert.equal(back.ok,true)
  assert.equal(back.state.recap.count,2)
  assert.equal((await c2.away({key,away:false})).ok,false)
  assert.equal((await c2.seen({key})).state.recap.mode,'recent')
  assert.equal(store.has('visit.'+key),false)
  await c2.away({key,away:true})
  add('a',8,'已完成排序。',ai)
  await c2.tick()
  select('b')
  assert.equal((await c2.away({key,away:false})).ok,false)
  add('a',9,'已导出照片。',ai)
  select('a')
  const auto=await c2.tick()
  assert.equal(auto.recap.count,2)
  assert.deepEqual(auto.recap.items.map(x=>x.text),['已完成排序。','已导出照片。'])
})

test('Invalid persisted visit data never hides recent replies',async t=>{
  const {reader,add}=fixture(t)
  add('a',6,'展板已完成。',ai)
  const {key}=reader.read()
  for (const visit of [{start:9,leftAt:9},{start:2,leftAt:1,returnedAt:2,end:0},
      {start:2,leftAt:3,manual:true,end:4,returnedAt:6},{start:1,leftAt:5,manual:'no'}]) {
    const {c}=mock(reader,new Map([['visit.'+key,visit]]))
    assert.equal((await c.snapshot()).recap.mode,'recent')
  }
})

test('A tab switch during the return write does not silently acknowledge the pending interval',async t=>{
  const {reader,add,select}=fixture(t)
  const {c,storage,store}=mock(reader)
  const {key}=await c.snapshot()
  select('b')
  await c.tick()
  add('a',6,'导览文档已完成。',ai)
  select('a')
  const write=storage.set
  storage.set=(k,v)=>{
    if(k==='visit.'+key && v.returnedAt) select('b')
    return write(k,v)
  }
  assert.equal((await c.tick()).status,'inactive')
  assert.equal(store.get('visit.'+key).returnedAt,undefined)
  storage.set=write
  add('a',7,'封面图也已完成。',ai)
  await c.tick()
  select('a')
  assert.equal((await c.tick()).recap.count,2)
})

test('A cancellation or hidden item evicts a cached decision at the next tick',async t=>{
  const {reader,add,journal}=fixture(t)
  add('a',6,'',{...ai,kind:'tool-call',body:{name:'request_user_input_async',
    input:{questions:[{title:'确认打印？'}]},state:'pending'}})
  const {c}=mock(reader)
  assert.equal((await c.snapshot()).decisions.length,1)
  journal.exec("UPDATE journal_items SET sequence=7,payload_json=json_set(payload_json,'$.body.state','cancelled') WHERE item_id='a-6';UPDATE journal_chat_state SET last_sequence=7 WHERE session_id='a'")
  assert.equal((await c.tick()).decisions.length,0)
  add('a',8,'你要用哪一版？',ai)
  assert.equal((await c.tick()).decisions.length,1)
  journal.exec("UPDATE journal_items SET sequence=9,hidden=1 WHERE item_id='a-8';UPDATE journal_chat_state SET last_sequence=9 WHERE session_id='a'")
  assert.equal((await c.tick()).decisions.length,0)
})

test('Spaced secrets stay private, wrapped local paths work and question context keeps its place',()=>{
  for(const s of ['My Secrets/a.pdf','API Key.json','客户 密码表.xlsx','账号 token.txt','account keys.csv'])
    assert.equal(cleanPath('C:/Users/Example/Documents/'+s),'')
  const t='文档 (C:/Users/Example/Documents/2026,Q4.pdf) 已完成。'
  assert.equal(collectFiles([{type:'reply',text:t}])[0].name,'2026,Q4.pdf')
  const r=analyze([{type:'reply',id:'a',seq:1,text:'开头内容。'.repeat(90)+
    '横版已经导出。你   选哪一个？\n文件 C:\\Users\\Example\\Documents\\My Secrets\\secret plan.pdf。'}],1)
  assert.match(r.decisions[0].context,/横版已经导出。你 选哪一个/)
  assert.doesNotMatch(JSON.stringify(r),/Secrets|secret plan/)
})

test('Status action addresses the current publisher and rejects untrusted path fragments',()=>{
  const hash='1'.repeat(64)
  assert.equal(installedKey('C:/App/plugins/example.compass/'+hash+'/worker.mjs'),'example.compass')
  assert.equal(installedKey('C:\\App\\plugins\\local.compass\\'+hash+'\\worker.mjs'),'local.compass')
  assert.equal(installedKey('C:/App/plugins/fork-name.compass/worker.mjs'),'fork-name.compass')
  assert.equal(installedKey('C:/App/plugins/bad name.compass/worker.mjs'),'local.compass')
  assert.equal(installedKey('C:/App/plugins/other/worker.mjs'),'local.compass')
})

test('No developer-specific workspace can be revealed',()=>{
  const [other,home]=collectFiles([{type:'reply',text:'[a](D:/projects/a.pdf) [b](C:/Users/Example/Documents/b.pdf)'}])
  assert.equal(other.canReveal,false)
  assert.equal(home.canReveal,true)
})
