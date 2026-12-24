import { type TestContext, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
  statSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { pathToFileURL } from 'node:url'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import type { IncomingMessage } from 'node:http'
import { Meetings } from '../server/meetings.ts'
import { invocation, type Request, type Reply } from '../server/clients.ts'
import { localFile } from '../server/attachments.ts'
import { attachmentLimit } from '../src/types.ts'

function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roundtable-upload-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'room data')
  const project = join(root, '项目')
  mkdirSync(project)
  const path = join(root, '外部 文件.md')
  writeFileSync(path, 'PRIVATE_EXTERNAL_BYTES')
  const jobs: (Request & ReturnType<typeof Promise.withResolvers<Reply>>)[] = []
  const open = () =>
    new Meetings(dir, async (req) => {
      const job = Promise.withResolvers<Reply>()
      jobs.push({ ...req, ...job })
      return job.promise
    })
  const db = open(),
    id = db.create('附件', project)
  return { db, open, dir, project, path, jobs, id }
}
async function input(form: FormData, truncate = false) {
  const payload = new Response(form)
  const bytes = Buffer.from(await payload.arrayBuffer())
  const data = truncate ? bytes.subarray(0, -50) : bytes
  const req = Readable.from([data.subarray(0, 180), data.subarray(180)]) as IncomingMessage
  req.headers = { 'content-type': payload.headers.get('content-type')! }
  return req
}

test('上传副本与本地路径同一条仅发言，重启后按成员增量传递，删除不会动原件', async (t) => {
  const { db, open, id, jobs, path, project } = setup(t)
  const form = new FormData()
  form.append('file', new Blob(['PRIVATE_UPLOADED_BYTES']), '中文 同名.txt')
  form.append('path', path)
  form.append('file', new Blob([new Uint8Array([0, 255, 8])]), '中文 同名.txt')
  const message = await db.attach(id, await input(form))
  const current = open()
  const [note] = current.view(id).messages
  assert.equal(note.target, 'note')
  assert.equal(note.id, message)
  assert.equal(jobs.length, 0)
  assert.equal(current.view(id).busy, false)
  const [a, b, c] = note.attachments!
  assert.equal(b.path, path)
  assert.equal(b.source, 'local')
  assert.equal(a.source, 'upload')
  assert.notEqual(a.path, c.path)
  assert.equal(readFileSync(a.path, 'utf8'), 'PRIVATE_UPLOADED_BYTES')
  assert.deepEqual([...readFileSync(c.path)], [0, 255, 8])
  // Windows reports synthesized mode bits rather than the file's ACL.
  if (process.platform !== 'win32') assert.equal(statSync(a.path).mode & 0o077, 0)
  assert.ok(!a.path.startsWith(project + sep))
  assert.ok(!JSON.stringify(note).includes('PRIVATE_'))
  current.send(id, '检查文件', 'everyone')
  assert.equal(jobs.length, 2)
  for (const job of jobs) {
    assert.deepEqual(job.files, [a.path, b.path, c.path])
    for (const f of note.attachments!) assert.ok(job.prompt.includes(JSON.stringify(f.path)))
    const { args, input } = invocation(job)
    assert.doesNotMatch(input, /PRIVATE_/)
    if (job.member === 'antigravity') {
      const settings = JSON.parse(args[args.indexOf('--settings') + 1])
      assert.deepEqual(
        settings.permissions.allow.filter((rule: string) => rule.startsWith('read_file(')),
        job.files!.map((p) => 'read_file(' + p + ')'),
      )
      assert.ok(!settings.permissions.allow.some((r: string) => r.startsWith('write_file(')))
      assert.equal(settings.allowNonWorkspaceAccess, false)
    } else {
      assert.ok(args.includes('workspace-write'))
      assert.ok(!args.includes('--add-dir'))
    }
    job.resolve({ session: job.member + '-session', text: '回答' })
  }
  await tick()
  current.send(id, '跟进', 'antigravity')
  assert.ok(!jobs[2].prompt.includes(JSON.stringify(a.path)))
  assert.deepEqual(jobs[2].files, [a.path, b.path, c.path])
  jobs[2].resolve({ session: 'antigravity-session', text: '继续' })
  await tick()
  current.send(id, '再次引用', 'codex', message)
  assert.ok(!jobs[3].prompt.includes(JSON.stringify(a.path)))
  assert.ok(jobs[3].files?.includes(a.path))
  current.stop(id)
  current.remove(id)
  assert.equal(existsSync(a.path), false)
  assert.equal(existsSync(c.path), false)
  assert.equal(readFileSync(path, 'utf8'), 'PRIVATE_EXTERNAL_BYTES')
})

test('文件不可读、越界文件名、附带点名指令时整批回滚', async (t) => {
  const { db, id, dir, jobs, project } = setup(t)
  for (const bad of ['missing', 'directory', 'target', 'oversize', 'traversal']) {
    const form = new FormData()
    form.append('file', new Blob(['test']), 'valid.txt')
    if (bad === 'missing') form.append('path', 'missing.txt')
    if (bad === 'directory') form.append('path', project)
    if (bad === 'target') form.append('target', 'everyone')
    if (bad === 'oversize') form.append('text', 'x'.repeat(12001))
    if (bad === 'traversal') form.append('file', new Blob(['test']), '../invalid.txt')
    await assert.rejects(db.attach(id, await input(form)))
  }
  for (const name of ['valid.txt', '../invalid.txt']) {
    const partial = new FormData()
    partial.append('file', new Blob(['x'.repeat(500)]), name)
    await assert.rejects(db.attach(id, await input(partial, true)))
  }
  const tooMany = new FormData()
  for (let i = 0; i <= attachmentLimit; i++) tooMany.append('file', new Blob(['x']), 'a.txt')
  await assert.rejects(db.attach(id, await input(tooMany)))
  assert.deepEqual(readdirSync(join(dir, 'attachments', id)), [])
  assert.equal(db.view(id).messages.length, 0)
  assert.equal(jobs.length, 0)
})
test('历史引用补齐被截掉的附件一次，文件移走后只更新不可用状态', async (t) => {
  const { db, id, jobs, path } = setup(t)
  const form = new FormData()
  form.append('path', path)
  const source = await db.attach(id, await input(form))
  for (let i = 0; i < 3; i++) db.send(id, '背景'.repeat(5500), 'note')
  db.send(id, '第一次', 'codex')
  assert.deepEqual(jobs[0].files, [])
  jobs[0].resolve({ text: '收到', session: 'abc' })
  await tick()
  db.send(id, '补充引用', 'note', source)
  db.send(id, '再看', 'codex')
  assert.deepEqual(jobs[1].files, [path])
  assert.equal(jobs[1].prompt.split(JSON.stringify(path)).length, 2)
  jobs[1].resolve({ text: '已看', session: 'abc' })
  await tick()
  unlinkSync(path)
  db.send(id, '还在吗', 'codex', source)
  assert.deepEqual(jobs[2].files, [])
  assert.match(jobs[2].prompt, /不可用附件.*外部 文件.md/)
  assert.ok(!jobs[2].prompt.includes(JSON.stringify(path)))
  db.stop(id)
})

test('按项目解析路径，引用内容已移动或换成链接时不向 CLI 追加授权', async (t) => {
  const { db, id, project, path, jobs } = setup(t)
  const local = join(project, '资料.txt')
  writeFileSync(local, 'old')
  assert.equal(localFile('资料.txt', project).path, local)
  assert.equal(localFile(pathToFileURL(path).href, project).path, path)
  const form = new FormData()
  form.append('path', '资料.txt')
  await db.attach(id, await input(form))
  unlinkSync(local)
  symlinkSync(path, local)
  db.send(id, '检查', 'antigravity')
  assert.match(jobs[0].prompt, /文件不可用/)
  assert.deepEqual(jobs[0].files, [])
  db.stop(id)
})
test('回答期间上传的资料下一轮生效，其他会议和未确认草稿不共享', async (t) => {
  const { db, id, project, jobs, path } = setup(t)
  db.send(id, '第一轮', 'everyone')
  const form = new FormData()
  form.set('text', '补充背景')
  form.set('path', path)
  await db.attach(id, await input(form))
  assert.equal(jobs.length, 2)
  for (const j of jobs) {
    assert.ok(!j.prompt.includes(JSON.stringify(path)))
    j.resolve({ text: '回复', session: j.member })
  }
  await tick()
  db.send(id, '第二轮', 'codex')
  assert.ok(jobs[2].prompt.includes(JSON.stringify(path)))
  const second = db.create('另一场', project)
  db.send(second, '检查', 'codex')
  assert.ok(!jobs[3].prompt.includes(JSON.stringify(path)))
  const draft = db.importDraft({
    project,
    title: '待确认',
    sections: { goal: '测试', background: '背景' },
    opening: '问题',
    threadId: '12345678-abcd-4000-8000-123456789000',
  })
  const req = await input(form)
  assert.throws(() => db.attach(draft.id, req), /确认简报/)
  db.shutdown()
})

test('会议记录写入失败不留下文件或消息，重试只记一次', async (t) => {
  const { db, id, dir, jobs } = setup(t)
  const temp = join(dir, id + '.json.tmp')
  mkdirSync(temp)
  const form = new FormData()
  form.append('file', new Blob(['content']), '文件.txt')
  const before = db.view(id).updated
  await assert.rejects(db.attach(id, await input(form)))
  assert.equal(db.view(id).updated, before)
  assert.equal(db.view(id).messages.length, 0)
  assert.deepEqual(readdirSync(join(dir, 'attachments', id)), [])
  rmSync(temp, { recursive: true })
  await db.attach(id, await input(form))
  assert.equal(db.view(id).messages.length, 1)
  assert.equal(jobs.length, 0)
})
