import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { Accounts } from '../server/accounts.ts'
import { Meetings } from '../server/meetings.ts'
import { defaultPermissions } from '../src/types.ts'

test(
  '账号启用后按会话隔离项目、会议、事件、附件和管理接口，重置密码撤销旧会话',
  { timeout: 20000 },
  async (t) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'rt-users-')))
    const data = join(base, 'data')
    const projects = join(base, 'projects')
    const mapping = '192.0.2.10:4317'
    mkdirSync(data)
    writeFileSync(
      join(data, 'network.json'),
      JSON.stringify({ mode: 'allowlist', allowlist: '127.0.0.1', mappedHost: mapping }),
    )
    const server = spawn(process.execPath, ['server/main.ts'], {
      env: {
        ...process.env,
        PORT: '0',
        ROUNDTABLE_DATA: data,
        ROUNDTABLE_PROJECTS: projects,
        HOME: base,
        PATH: base,
      },
    })
    t.after(async () => {
      const done = once(server, 'exit')
      server.kill()
      await done
      rmSync(base, { recursive: true, force: true })
    })
    const origin = String((await once(server.stdout, 'data'))[0])
      .trim()
      .split(' ')
      .at(-1)!
    function client() {
      let cookie = ''
      return async (path: string, payload?: object, signal?: AbortSignal) => {
        const form = payload instanceof FormData
        const res = await fetch(origin + '/api/' + path, {
          signal,
          method: payload ? 'POST' : 'GET',
          headers: { origin, cookie, ...(form ? {} : { 'content-type': 'application/json' }) },
          body: form ? payload : JSON.stringify(payload),
        })
        cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie
        return res
      }
    }
    const main = client(),
      alice = client(),
      bob = client(),
      anon = client()
    const password = randomUUID()
    const mappedSetup = request(origin + '/api/setup', {
      method: 'POST',
      headers: { host: mapping, origin: 'http://' + mapping, 'content-type': 'application/json' },
    })
    const mappedResult = once(mappedSetup, 'response')
    mappedSetup.end(JSON.stringify({ name: 'admin', password }))
    assert.equal((await mappedResult)[0].resume().statusCode, 403)
    const original = await (await main('create', { title: '已有会议', project: base })).json()
    assert.equal((await anon('setup', { name: 'admin', password: 'short' })).status, 400)
    const setup = await main('setup', { name: 'admin', password })
    assert.equal(setup.status, 200)
    assert.match(setup.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict/)
    assert.equal((await anon('setup', { name: 'other', password })).status, 403)
    assert.equal((await anon('login', { name: 'admin', password: 'incorrect' })).status, 400)
    for (const path of ['state', 'events', 'rooms/' + original.id, 'models', 'quotas', 'health'])
      assert.equal((await anon(path)).status, 401)
    assert.equal((await anon('send', { id: original.id, text: '失败', target: 'note' })).status, 401)
    assert.equal((await main('rooms/' + original.id)).status, 200)
    assert.equal((await main('accounts', { name: '../outside', password })).status, 400)
    for (const [name, call] of [
      ['alice', alice],
      ['bob', bob],
    ] as const) {
      assert.equal((await main('accounts', { name, password })).status, 200)
      assert.equal((await call('login', { name, password })).status, 200)
      const state = await (await call('state')).json()
      assert.deepEqual(state.rooms, [])
      assert.deepEqual(state.projects, [join(projects, 'roundtable-users', name, '默认项目')])
      assert.equal(state.network, undefined)
      assert.equal((await call('rooms/' + original.id)).status, 400)
      for (const path of ['accounts', 'network', 'mapping', 'import'])
        assert.equal((await call(path, {})).status, 403)
    }
    assert.ok(!readFileSync(join(data, 'accounts.json'), 'utf8').includes(password))
    const outside = join(base, 'owner-project')
    assert.equal((await (await main('projects', { name: outside })).json()).path, outside)
    const home = join(projects, 'roundtable-users', 'alice')
    for (const name of ['..', '../bob', 'a/b', 'a\\b', base, 'con', '.git', 'x:y'])
      assert.equal((await alice('projects', { name })).status, 400)
    const project = (await (await alice('projects', { name: '项目甲' })).json()).path
    assert.equal(project, join(home, '项目甲'))
    const link = join(home, '别名')
    symlinkSync(base, link, 'junction')
    for (const path of [base, join(home, '../bob/默认项目'), link, home]) {
      assert.equal((await alice('create', { title: '拒绝', project: path })).status, 400)
    }
    const stream = await alice('events?follow=1', undefined, AbortSignal.timeout(8000))
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
    assert.match((await reader.read()).value!, /connected/)
    const entry = {
      project: base,
      title: '仅主账号',
      threadId: randomUUID(),
      opening: '问题',
      sections: { goal: '检查隔离', background: '测试' },
    }
    const info = JSON.parse(readFileSync(join(data, 'accounts.json'), 'utf8'))
    const imported = await fetch(origin + '/api/import', {
      method: 'POST',
      body: JSON.stringify(entry),
      headers: {
        origin,
        'content-type': 'application/json',
        'x-roundtable-import': 'codex-v1',
        'x-roundtable-key': info.importKey,
      },
    })
    assert.equal(imported.status, 200)
    assert.equal((await imported.json()).notified, false)
    const { id } = await (await alice('create', { project, title: '会议甲' })).json()
    assert.match((await reader.read()).value!, /^data: changed/)
    assert.equal((await alice('edit', { id, project: base, title: '原项目' })).status, 400)
    const room = await (await alice('rooms/' + id)).json()
    assert.equal(room.agents[0].permissions.obsidian, 'off')
    assert.equal(room.agents[0].permissions.shell, false)
    assert.equal((await bob('rooms/' + id)).status, 400)
    for (const path of ['delete', 'stop', 'output/remove', 'agents', 'send'])
      assert.equal((await bob(path, { id, target: 'note', text: '跨账号' })).status, 400)
    writeFileSync(join(base, 'private.txt'), 'private')
    writeFileSync(join(project, 'note.txt'), 'local')
    const attach = (path: string) => {
      const form = new FormData()
      form.set('path', path)
      return alice('rooms/' + id + '/attachments', form)
    }
    assert.equal((await attach(join(base, 'private.txt'))).status, 400)
    assert.equal((await attach(join(link, 'private.txt'))).status, 400)
    assert.equal((await attach('note.txt')).status, 200)
    const upload = new FormData()
    upload.set('file', new Blob(['hello']), '资料.txt')
    assert.equal((await alice('rooms/' + id + '/attachments', upload)).status, 200)
    const copy = (await (await alice('rooms/' + id)).json()).messages.at(-1).attachments[0].path
    assert.ok(copy.startsWith(join(data, 'users', 'alice', 'attachments')))
    assert.equal((await main('accounts', { name: 'alice', password: randomUUID(), reset: true })).status, 200)
    assert.equal((await alice('state')).status, 401)
    assert.equal((await alice('login', { name: 'alice', password })).status, 400)
    assert.equal((await bob('state')).status, 200)
    assert.equal((await bob('logout', {})).status, 200)
    assert.equal((await bob('state')).status, 401)
    const restored = new Accounts(data)
    assert.equal(await restored.login('admin', password, 'local'), 'admin')
    assert.equal(
      new Meetings(
        join(data, 'users', 'alice'),
        async () => {
          throw Error()
        },
        home,
      ).view(id).messages.length,
      2,
    )
  },
)

test('同事不能通过成员权限请求重新打开 Shell 或笔记，主账号不受影响', async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'rt-restricted-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  for (const limited of [false, true]) {
    const dir = join(base, limited ? 'member' : 'owner')
    const db = new Meetings(
      dir,
      async (req) => {
        assert.deepEqual(
          req.permissions,
          limited ? { ...defaultPermissions, shell: false, obsidian: 'off' } : defaultPermissions,
        )
        return { text: 'ok', session: 'test' }
      },
      limited ? base : undefined,
    )
    const id = db.create('权限', dir)
    const room = db.view(id)
    db.setAgents(
      id,
      room.agents.map((a) => ({ ...a, permissions: defaultPermissions })),
      room.updated,
    )
    db.send(id, '测试', 'codex')
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(db.view(id).messages.at(-1)?.text, 'ok')
  }
})
