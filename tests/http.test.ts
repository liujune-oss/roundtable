import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { networkInterfaces, tmpdir } from 'node:os'
import { get, request } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { roomUpdate } from '../src/roomEvents.ts'

test('本机 API 拒绝跨站、无来源写入和错误输入，允许同源记录及删除', { timeout: 10000 }, async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'roundtable-api-'))
  const mapped = '192.0.2.10:4317'
  mkdirSync(join(base, 'rooms'))
  writeFileSync(join(base, 'rooms', 'mapped-host.txt'), mapped + '\n')
  const server = spawn(process.execPath, ['server/main.ts'], {
    env: { ...process.env, PORT: '0', ROUNDTABLE_DATA: join(base, 'rooms'), ROUNDTABLE_PROJECTS: base },
  })
  t.after(async () => {
    if (server.exitCode === null && !server.signalCode) {
      const finished = once(server, 'exit')
      server.kill()
      await finished
    }
    rmSync(base, { recursive: true, force: true })
  })
  const [output] = await once(server.stdout, 'data')
  const origin = String(output).trim().split(' ').at(-1)!
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const post = (path: string, body: object, source = origin) =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(source && { origin: source }) },
      body: JSON.stringify(body),
    })
  const info = { title: '本地测试', project: base }
  const network = async () => (await (await fetch(origin + '/api/state')).json()).network
  const change = async (mode: string, allowlist = '', previous?: object) => {
    const current = previous ?? (await network())
    return post('network', { previous: current, network: { ...current, mode, allowlist } })
  }
  const initial = await network()
  assert.equal(initial.mode, process.platform === 'win32' ? 'local' : 'all')
  if (initial.mode === 'local') assert.equal((await change('all')).status, 200)
  const viaRouter = (host: string, source?: string) =>
    new Promise<number | undefined>((resolve, reject) => {
      const headers = { Host: host, 'Content-Type': 'application/json', ...(source && { Origin: source }) }
      request(
        origin + (source ? '/api/create' : '/api/state'),
        // A listener change closes idle sockets. Probe the new listener with a fresh connection.
        { method: source ? 'POST' : 'GET', headers, agent: false },
        (res) => {
          res.resume()
          resolve(res.statusCode)
        },
      )
        .on('error', reject)
        .end(source ? JSON.stringify(info) : undefined)
    })
  assert.equal(await viaRouter('example.org:' + new URL(origin).port), 403)
  assert.equal(await viaRouter('192.0.2.11:4317'), 403)
  assert.equal(await viaRouter('192.0.2.10:4318'), 403)
  assert.equal(await viaRouter(mapped), 200)
  assert.equal(await viaRouter(mapped, 'http://' + mapped), 200)
  assert.equal(await viaRouter(mapped, origin), 403)
  assert.equal(await viaRouter(mapped, 'https://example.org'), 403)
  // A failed rename after switching listeners must leave the original endpoint usable.
  const networkFile = join(base, 'rooms', 'network.json')
  if (initial.mode === 'all') {
    mkdirSync(networkFile)
    assert.equal((await change('local')).status, 400)
    rmSync(networkFile, { recursive: true })
    assert.deepEqual(await network(), initial)
    assert.equal(await viaRouter(mapped), 200)
  }
  assert.equal((await change('local')).status, 200)
  assert.equal(await viaRouter(mapped), 403)
  assert.equal((await change('all')).status, 200)
  assert.equal(await viaRouter(mapped), 200)
  const mappingFile = join(base, 'rooms', 'mapped-host.txt')
  const mappingState = async () => (await (await fetch(origin + '/api/state')).json()).mappedHost
  assert.equal(await mappingState(), mapped)
  const update = async (previous: string, mappedHost: unknown) =>
    (await post('mapping', { previous, mappedHost })).status
  for (const value of [
    null,
    undefined,
    'invalid:80',
    '192.0.2.256:80',
    '192.0.2.10:0',
    '192.0.2.10:65536',
    '192.0.2.10:80:80',
  ]) {
    assert.equal(await update(mapped, value), 400)
  }
  assert.equal(readFileSync(mappingFile, 'utf8').trim(), mapped)
  const next = '192.0.2.20:8080'
  const stream = await once(get(origin + '/api/events', { headers: { Host: mapped } }), 'response')
  const closed = once(stream[0].resume(), 'end')
  assert.equal(await update(mapped, next), 200)
  await closed
  assert.equal(await mappingState(), next)
  const savedNetwork = () => JSON.parse(readFileSync(networkFile, 'utf8'))
  assert.equal(savedNetwork().mappedHost, next)
  assert.equal(await viaRouter(mapped), 403)
  assert.equal(await viaRouter(next), 200)
  assert.equal(await update(mapped, ''), 400)
  assert.equal(await update(next, '192.0.2.20:80'), 200)
  assert.equal(await viaRouter('192.0.2.20', 'http://192.0.2.20'), 200)
  assert.equal(await update('192.0.2.20:80', ''), 200)
  assert.equal(await viaRouter('192.0.2.20'), 403)
  assert.equal(await mappingState(), '')
  assert.equal(savedNetwork().mappedHost, '')
  const nic = Object.values(networkInterfaces())
    .flat()
    .find((n) => n?.family === 'IPv4' && !n.internal)
  if (nic) {
    const lan = origin.replace('127.0.0.1', nic.address)
    const response = await fetch(lan + '/api/create', {
      method: 'POST',
      headers: { origin: lan, 'Content-Type': 'application/json' },
      body: JSON.stringify(info),
    })
    assert.equal(response.status, 200)
    const { id } = await response.json()
    assert.equal((await fetch(origin + '/api/rooms/' + id)).status, 200)
    assert.equal((await fetch(lan + '/api/state', { headers: { origin } })).status, 403)
    const events = await once(get(lan + '/api/events'), 'response')
    const ended = once(events[0].resume(), 'end')
    const before = await network()
    const rule = nic.address === '192.0.2.11' ? '192.0.2.12' : '192.0.2.11'
    assert.equal((await change('allowlist', rule)).status, 200)
    await ended
    assert.equal(
      (await fetch(lan + '/api/state', { headers: { 'X-Forwarded-For': '127.0.0.1' } })).status,
      403,
    )
    assert.equal((await fetch(lan + '/')).status, 403)
    assert.equal((await change('all', '', before)).status, 400)
    assert.equal((await change('allowlist', 'invalid')).status, 400)
    assert.equal(savedNetwork().allowlist, rule)
    assert.equal((await change('allowlist', nic.address + '/32')).status, 200)
    assert.equal((await fetch(lan + '/api/state')).status, 200)
    assert.equal((await change('local')).status, 200)
    await assert.rejects(
      fetch(lan + '/api/state', { headers: { connection: 'close' }, signal: AbortSignal.timeout(3000) }),
    )
    assert.equal((await fetch(origin + '/api/rooms/' + id)).status, 200)
    assert.equal((await change('all')).status, 200)
    assert.equal((await fetch(lan + '/api/state')).status, 200)
    assert.equal((await post('delete', { id })).status, 200)
  }
  assert.equal((await post('create', info, 'https://example.com')).status, 403)
  assert.equal((await post('create', info, '')).status, 403)
  assert.equal(
    (await fetch(origin + '/api/state', { headers: { origin: 'https://example.com' } })).status,
    403,
  )
  assert.equal((await post('create', { ...info, project: '../' })).status, 400)
  const { id } = await (await post('create', info)).json()
  assert.ok(id)
  assert.equal((await post('model', { id, member: 'codex', model: '--invalid' })).status, 400)
  assert.equal((await post('model', { id, member: 'host', model: '' })).status, 400)
  assert.equal((await post('model', { id, member: 'antigravity', model: '' })).status, 200)
  assert.equal((await post('send', { id, text: '测试', target: 'all' })).status, 400)
  assert.equal((await post('send', { id, text: '仅发言', target: 'note' })).status, 200)
  const view = await (await fetch(origin + '/api/rooms/' + id)).json()
  assert.equal(view.messages.length, 1)
  assert.equal(view.messages[0].text, '仅发言')
  assert.equal(view.busy, false)
  assert.ok(!('sessions' in view))
  const form = new FormData()
  form.append('file', new Blob(['虚构材料']), '附件 甲.txt')
  form.append('quote', view.messages[0].id)
  const sendFile = (source: string) =>
    fetch(origin + '/api/rooms/' + id + '/attachments', {
      method: 'POST',
      headers: { origin: source },
      body: form,
    })
  assert.equal((await sendFile('https://example.com')).status, 403)
  assert.equal((await post('send', { id, text: '文件', target: 'note', attachments: [{}] })).status, 400)
  const response = await sendFile(origin)
  assert.equal(response.status, 200)
  const { round } = await response.json()
  const record = await (await fetch(origin + '/api/rooms/' + id)).json()
  assert.equal(record.messages.length, 2)
  assert.equal(record.busy, false)
  const note = record.messages[1]
  assert.equal(note.id, round)
  assert.equal(note.target, 'note')
  assert.equal(note.quote, view.messages[0].id)
  assert.equal(note.attachments[0].name, '附件 甲.txt')
  assert.equal(readFileSync(note.attachments[0].path, 'utf8'), '虚构材料')
  assert.equal((await post('delete', { id })).status, 200)
  assert.equal(existsSync(note.attachments[0].path), false)
  assert.equal((await fetch(origin + '/api/rooms/' + id)).status, 400)
})

test(
  '全局技能脚本通过本机接口送入合法草稿，重复导入复用会议，来源和字段受校验',
  { timeout: 15000 },
  async (t) => {
    const { execFile } = await import('node:child_process')
    const base = mkdtempSync(join(tmpdir(), 'roundtable-skill-'))
    const server = spawn(process.execPath, ['server/main.ts'], {
      env: { ...process.env, PORT: '0', ROUNDTABLE_DATA: join(base, 'rooms'), ROUNDTABLE_PROJECTS: base },
    })
    t.after(async () => {
      const done = once(server, 'exit')
      server.kill()
      await done
      rmSync(base, { recursive: true, force: true })
    })
    const [output] = await once(server.stdout, 'data')
    const origin = String(output).trim().split(' ').at(-1)!
    const port = new URL(origin).port
    const entry = {
      title: '测试会议',
      sections: { background: '本机测试', goal: '只保存草稿' },
      opening: '请评审',
    }
    const threadId = '12345678-abcd-4000-8000-123456789000'
    function run(input: object) {
      return new Promise<string>((resolve, reject) => {
        const child = execFile(
          process.execPath,
          ['skills/roundtable/scripts/import.mjs', '--project', base, '--no-open'],
          {
            env: { ...process.env, CODEX_THREAD_ID: threadId, ROUNDTABLE_PORT: port },
          },
          (error, out, err) => (error ? reject(Error(err)) : resolve(out)),
        )
        child.stdin!.end(JSON.stringify(input))
      })
    }
    const post = (path: string, payload: object) =>
      fetch(origin + '/api/' + path, {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    assert.equal((await post('import', { ...entry, project: base, threadId })).status, 403)
    await assert.rejects(run({ ...entry, messages: ['不应导入'] }), /完整对话/)
    // 已打开的标签页用目标 ID 切换到新简报。
    const { id: original } = await (await post('create', { title: '原会议', project: base })).json()
    const events = await fetch(origin + '/api/events?follow=1', { signal: AbortSignal.timeout(7000) })
    assert.equal(events.status, 200)
    const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    async function nextEvent() {
      while (!buffer.includes('\n\n')) {
        const { done, value } = await reader.read()
        assert.ok(!done)
        buffer += value
      }
      const end = buffer.indexOf('\n\n')
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      return block
    }
    assert.equal(await nextEvent(), 'data: connected')
    const first = JSON.parse(await run(entry))
    assert.equal(first.reused, false)
    assert.equal(first.confirmed, false)
    assert.equal(first.opened, false)
    const id = first.url.split('/').at(-1)
    assert.equal(first.url, origin + '/#/meeting/' + id)
    assert.equal(first.notified, true)
    const received = (await nextEvent()).slice('data: '.length)
    assert.deepEqual(roomUpdate(received, original, false), { action: 'select', id })
    assert.deepEqual(roomUpdate(received, original, true), { action: 'offer', id })
    assert.deepEqual(roomUpdate(received, id, false), { action: 'refresh' })
    assert.equal(JSON.parse(await run(entry)).reused, true)
    assert.equal(await nextEvent(), 'data: imported:' + id)
    const record = async () => await (await fetch(origin + '/api/rooms/' + id)).json()
    const draft = await record()
    assert.equal(draft.brief.threadId, threadId)
    assert.equal(draft.draft, true)
    assert.equal((await post('send', { id, text: '检查', target: 'note' })).status, 400)
    assert.equal(
      (await post('brief', { id, version: 1, sections: entry.sections, opening: '新问题', confirm: true }))
        .status,
      200,
    )
    const ordinary = await nextEvent()
    assert.equal(ordinary, 'data: changed')
    assert.deepEqual(roomUpdate(ordinary.slice('data: '.length), original, false), { action: 'refresh' })
    const second = JSON.parse(await run(entry))
    assert.deepEqual(second, { ...first, reused: true, confirmed: true, notified: false })
    const confirmed = await record()
    assert.equal(confirmed.brief.opening, '新问题')
    assert.equal(confirmed.draft, false)
    assert.equal(confirmed.messages.length, 0)
  },
)

test('服务退出后推送连接不能复用旧服务，即使客户端启用 keep-alive', { timeout: 8000 }, async (t) => {
  const { Agent } = await import('node:http')
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  const base = mkdtempSync(join(tmpdir(), 'roundtable-restart-'))
  const child = spawn(process.execPath, ['server/main.ts'], {
    env: { ...process.env, PORT: '0', ROUNDTABLE_DATA: base, ROUNDTABLE_PROJECTS: base },
  })
  t.after(() => {
    agent.destroy()
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    rmSync(base, { recursive: true, force: true })
  })
  const [output] = await once(child.stdout, 'data')
  const origin = String(output).trim().split(' ').at(-1)!
  const connect = () => once(get(origin + '/api/events?follow=1', { agent }), 'response')
  const [stream] = await connect()
  stream.resume()
  const ended = once(stream, 'end')
  child.kill('SIGTERM')
  await ended
  await assert.rejects(connect(), /ECONNREFUSED|ECONNRESET|socket hang up|EPIPE/)
})
