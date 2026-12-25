import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { Meetings } from '../server/meetings.ts'
import { knownModels } from '../server/models.ts'
import type { Request, Reply } from '../server/clients.ts'

function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'roundtable-test-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const project = join(base, '项目 with spaces')
  mkdirSync(project)
  const dir = join(base, 'rooms')
  const jobs: (Request & ReturnType<typeof Promise.withResolvers<Reply>>)[] = []
  const runner = (req: Request) => {
    const job = Promise.withResolvers<Reply>()
    jobs.push({ ...req, ...job })
    return job.promise
  }
  const open = () => new Meetings(dir, runner)
  const store = open()
  const id = store.create('产品讨论', project)
  return { store, open, jobs, project, id, dir }
}

test('仅发言累积背景，点名一位且引用，不自动触发其他成员', async (t) => {
  const { store, id, jobs } = fixture(t)
  const quote = store.send(id, '项目代号南山', 'note')
  assert.equal(jobs.length, 0)
  store.send(id, '请检查', 'codex', quote)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].member, 'codex')
  assert.equal(jobs[0].prompt.match(/项目代号南山/g)?.length, 1)
  assert.match(jobs[0].prompt, /本次点名.*"引用":\{"编号":1/)
  jobs[0].resolve({ text: '@Antigravity 请继续回答', session: 'one' })
  await tick()
  assert.equal(jobs.length, 1)
  assert.equal(store.view(id).busy, false)
  assert.ok(!('sessions' in store.view(id)))
})

test('同轮回复单独保存为产出物，不影响其他回答，不新增消息，重启后仍可引用', async (t) => {
  const { store, id, jobs, open, project } = fixture(t)
  store.send(id, '试点怎么做？', 'everyone')
  const [host, first, second] = store.view(id).messages
  assert.throws(() => store.saveOutput(id, host.id), /已完成的回复/)
  assert.throws(() => store.saveOutput(id, first.id), /已完成的回复/)
  jobs[0].resolve({ text: '先小范围试点', session: 'one' })
  await tick()
  assert.throws(() => store.saveOutput(store.create('另一个会议', project), first.id), /已完成的回复/)
  assert.throws(() => store.adopt(id, first.id), /可采纳/)
  store.saveOutput(id, first.id)
  const updated = store.view(id).updated
  store.saveOutput(id, first.id)
  assert.equal(store.view(id).updated, updated)
  assert.equal(store.view(id).busy, true)
  assert.equal(second.savedAt, undefined)
  jobs[1].resolve({ text: '按周复盘', session: 'two' })
  await tick()
  store.saveOutput(id, second.id)
  const db = open()
  const { messages } = db.view(id)
  assert.equal(messages.length, 3)
  assert.deepEqual(messages.filter((m) => m.savedAt).map((m) => m.text), ['先小范围试点', '按周复盘'])
  db.send(id, '采纳第一条建议', 'note', first.id)
  assert.equal(db.view(id).messages.at(-1)?.quote, first.id)
  assert.equal(jobs.length, 2)
})

test('删除产出物只移除选中回复的保存标记，不删除或重排聊天记录', async (t) => {
  const { store, id, jobs, open, project } = fixture(t)
  store.send(id, '如何验收？', 'everyone')
  jobs[0].resolve({ text: '方案甲', session: 'a' })
  jobs[1].resolve({ text: '方案乙', session: 'b' })
  await tick()
  const [host, first, second] = store.view(id).messages
  store.saveOutput(id, first.id)
  store.saveOutput(id, second.id)
  const time = first.savedAt!
  assert.throws(() => store.removeOutput(store.create('另一场', project), first.id, time))
  assert.throws(() => store.removeOutput(id, host.id, 0))
  store.removeOutput(id, first.id, time)
  const db = open()
  const { messages } = db.view(id)
  assert.deepEqual(messages.map((m) => m.id), [host.id, first.id, second.id])
  assert.equal(messages[1].savedAt, undefined)
  assert.equal(messages[1].text, '方案甲')
  assert.ok(messages[2].savedAt)
  db.send(id, '继续', 'note', first.id)
  assert.equal(db.view(id).messages.at(-1)?.quote, first.id)
  assert.equal(jobs.length, 2)
})

test('按会话发送名单，区分同模型席位、默认配置和本轮发言方式', async (t) => {
  const { store, id, jobs } = fixture(t)
  const catalog = knownModels()
  const previous = catalog.codex
  catalog.codex = [{ id: 'gpt-default', name: 'GPT Default', default: true }]
  t.after(() => { catalog.codex = previous })
  const agents = [
    ...store.view(id).agents,
    { id: 'agent-22222222-1111-4000-8000-333333333333', harness: 'codex', model: 'gpt-default' } as const,
  ]
  store.setAgents(id, agents, store.view(id).updated)
  store.send(id, '独立判断', agents[2].id)
  const prompt = jobs[0].prompt
  assert.match(prompt, /你的席位是 3。\n本轮方式：单独点名/)
  assert.match(prompt, /Codex.*gpt-default.*客户端默认.*Antigravity.*CLI 默认（未核实）.*Codex.*gpt-default.*指定/)
  assert.doesNotMatch(prompt, /只由第/)
  jobs[0].resolve({ text: '好的', session: 'third' })
  await tick()
  store.send(id, '大家一起', 'everyone')
  jobs.slice(1).forEach((j, i) => {
    assert.match(j.prompt, /本轮方式：全员回答/)
    if (i === 2) assert.doesNotMatch(j.prompt, /你的席位|当前参会成员|gpt-default|多 Agent 项目会议/)
    else assert.ok(j.prompt.includes('你的席位是 ' + (i + 1)))
  })
  store.stop(id)
})

test('评价保留原问题和历史模型，普通引用不强制评价，错误对象不触发调用', async (t) => {
  const { store, id, jobs, open } = fixture(t)
  store.send(id, '原问题：如何验收？', 'everyone')
  jobs[0].resolve({ text: '我的答案', session: 'first' })
  jobs[1].resolve({
    text: '方案内容'.repeat(1100) + '末尾的结论',
    session: 'second',
    reportedModel: { id: 'gemini-original', source: 'turn' },
  })
  await tick()
  const quote = store.view(id).messages.at(-1)!
  store.selectModel(id, 'antigravity', 'claude-new')
  const review = (target: 'codex' | 'antigravity' | 'everyone', ref = quote.id) =>
    store.send(id, '只谈风险', target, ref, undefined, undefined, true)
  assert.throws(() => review('antigravity'), /评价者/)
  assert.throws(() => review('everyone'), /评价者/)
  assert.throws(() => review('codex', quote.round), /评价者/)
  assert.equal(jobs.length, 2)
  review('codex')
  assert.equal(jobs[2].session, 'first')
  assert.match(jobs[2].prompt, /Antigravity.*claude-new/)
  assert.match(jobs[2].prompt, /本轮你是评价者/)
  assert.doesNotMatch(jobs[2].prompt, /原问题：如何验收？|我的答案|当前参会成员/)
  assert.equal(jobs[2].prompt.match(/末尾的结论/g)?.length, 1)
  assert.match(jobs[2].prompt, /"编号":3.*gemini-original.*末尾的结论/)
  assert.match(jobs[2].prompt, /本次点名.*只谈风险.*"编号":3.*"原问题编号":1/)
  jobs[2].resolve({ text: '评完了', session: 'first' })
  await tick()
  const db = open()
  assert.equal(db.view(id).messages.at(-2)?.review, true)
  db.send(id, '把答案翻译成英文', 'codex', quote.id)
  assert.doesNotMatch(jobs[3].prompt, /本轮你是评价者|方案内容|如何验收|新增的公开记录|参会名单更新/)
  assert.match(jobs[3].prompt, /"引用":\{"编号":3/)
  db.stop(id)
})

test('首次评价只补一份原问题和回答，重启后重复评价和嵌套引用只发编号', async (t) => {
  const { store, id, jobs, open } = fixture(t)
  store.send(id, '选哪个方案', 'codex')
  jobs[0].resolve({ text: '首选蓝色', session: 'first' })
  await tick()
  const answer = store.view(id).messages[1].id
  const first = store.send(id, '请点评', 'antigravity', answer, undefined, undefined, true)
  for (const body of ['选哪个方案', '首选蓝色']) assert.equal(jobs[1].prompt.split(body).length, 2)
  assert.match(jobs[1].prompt, /"编号":2,"原问题编号":1/)
  jobs[1].resolve({ text: '对比度不够', session: 'second' })
  await tick()
  const db = open()
  db.send(id, '再谈可行性', 'antigravity', answer, undefined, undefined, true)
  assert.equal(jobs[2].session, 'second')
  assert.doesNotMatch(jobs[2].prompt, /选哪个方案|首选蓝色|对比度不够|当前参会成员|新增的公开记录/)
  assert.match(jobs[2].prompt, /本轮你是评价者[\s\S]*"编号":2,"原问题编号":1/)
  jobs[2].resolve({ text: '可行', session: 'second' })
  await tick()
  db.send(id, '接着讨论', 'codex', first)
  assert.equal(jobs[3].prompt.match(/请点评/g)?.length, 1)
  assert.doesNotMatch(jobs[3].prompt, /选哪个方案|首选蓝色/)
  assert.match(jobs[3].prompt, /对比度不够.*再谈可行性/)
  db.stop(id)
})

test('未落入历史窗口的回答不会误记为已发送，再次引用截断内容只提醒一次范围', async (t) => {
  const { store, id, jobs } = fixture(t)
  store.send(id, '很早的问题', 'codex')
  jobs[0].resolve({ text: '长回答开头' + '甲'.repeat(33000), session: 'first' })
  await tick()
  const answer = store.view(id).messages[1].id
  store.send(id, '其他问题', 'antigravity')
  assert.doesNotMatch(jobs[1].prompt, /长回答开头|很早的问题/)
  jobs[1].resolve({ text: '明白', session: 'second' })
  await tick()
  store.send(id, '评价旧回答', 'antigravity', answer, undefined, undefined, true)
  assert.match(jobs[2].prompt, /很早的问题.*长回答开头.*已截断/)
  jobs[2].resolve({ text: '仅看开头', session: 'second' })
  await tick()
  store.send(id, '继续评价', 'antigravity', answer, undefined, undefined, true)
  assert.doesNotMatch(jobs[3].prompt, /很早的问题|长回答开头/)
  assert.match(jobs[3].prompt, /"已截断":true/)
  store.stop(id)
})

test('全员写入任务附上分工提示，续聊保持权限，只有当前点名授予具体任务', async (t) => {
  const { store, open, id, jobs } = fixture(t)
  store.send(id, '写入记录', 'note')
  assert.equal(jobs.length, 0)
  store.send(id, '请整理计划', 'everyone')
  assert.equal(jobs.length, 2)
  for (const [i, job] of jobs.entries()) {
    assert.ok(job.prompt.includes('你的席位是 ' + (i + 1)))
    assert.match(job.prompt, /只由第 1 位写入/)
    job.resolve({ session: 'some-session-' + i, text: '收到' })
  }
  await tick()
  const db = open()
  db.send(id, '请修改说明', 'antigravity')
  assert.equal(jobs[2].session, 'some-session-1')
  assert.doesNotMatch(jobs[2].prompt, /当前参会成员|全员回答|vault_get_document_map|写入记录|只由第/)
  assert.match(jobs[2].prompt, /单独点名.*\n.*禁止删除文件/)
  for (const job of jobs.slice(0, 2)) {
    assert.match(job.prompt, /联网搜索公开资料/)
    assert.match(job.prompt, /Shell 只读搜索/)
    if (job.member === 'antigravity') {
      assert.match(job.prompt, /vault_get_document_map.*targetType.*read_file/)
      assert.match(job.prompt, /单条.*jq/)
    }
    assert.match(job.prompt, /Obsidian MCP.*笔记/)
    assert.match(job.prompt, /只有主持人本轮明确要求写入笔记.*ifNoneMatch.*ifMatch.*禁止删除、清空、移动笔记/)
    assert.match(job.prompt, /本次点名的明确任务在当前项目目录内创建和修改文件/)
    assert.match(job.prompt, /禁止删除文件/)
    assert.doesNotMatch(job.prompt, /禁止更改文件|本次仅供讨论/)
  }
  db.shutdown()
})

test('两位同时开始，彼此看不到本轮答案，轮中笔记在下次点名送达', async (t) => {
  const { store, id, jobs, open } = fixture(t)
  store.send(id, '共同背景', 'note')
  store.send(id, '第一问', 'both')
  assert.deepEqual(
    jobs.map((j) => j.member),
    ['codex', 'antigravity'],
  )
  assert.throws(() => store.send(id, '重复点名', 'both'), /上一轮/)
  jobs[1].resolve({ text: '乙回复', session: 'session-b' })
  await tick()
  assert.equal(store.view(id).busy, true)
  store.send(id, '轮中笔记', 'note')
  for (const job of jobs) {
    assert.match(job.prompt, /共同背景/)
    assert.match(job.prompt, /第一问/)
    assert.doesNotMatch(job.prompt, /乙回复|轮中笔记/)
  }
  jobs[0].resolve({ text: '甲回复', session: 'session-a' })
  await tick()
  const reopened = open()
  assert.equal(reopened.view(id).messages.length, 5)
  reopened.send(id, '第二问', 'both')
  assert.equal(jobs[2].session, 'session-a')
  assert.equal(jobs[3].session, 'session-b')
  assert.match(jobs[2].prompt, /乙回复.*轮中笔记/)
  assert.match(jobs[3].prompt, /甲回复.*轮中笔记/)
  assert.doesNotMatch(jobs[2].prompt, /第一问/)
  reopened.shutdown()
})

test('单独点名可并行，先答完的成员可立即再问，晚到的回答在续聊时只补一次', async (t) => {
  const { store, id, jobs, open } = fixture(t)
  const a = store.send(id, '甲的问题', 'codex')
  const b = store.send(id, '乙的问题', 'antigravity', undefined, store.view(id).updated)
  assert.throws(() => store.send(id, '重复', 'codex'), /正在回答/)
  assert.throws(() => store.send(id, '重复', 'antigravity'), /正在回答/)
  assert.throws(() => store.send(id, '全体', 'everyone'), /全员/)
  assert.equal(store.view(id).messages.length, 4)
  assert.doesNotMatch(jobs[0].prompt, /乙的问题/)
  assert.match(jobs[1].prompt, /甲的问题.*\n本次点名.*乙的问题/)
  store.send(id, '补充材料', 'note')
  assert.equal(jobs.length, 2)
  jobs[1].resolve({ text: '乙的答案', session: 'session-b' })
  await tick()
  assert.equal(store.view(id).busy, true)
  assert.throws(() => store.send(id, '全体', 'everyone'), /全员/)
  store.send(id, '追问乙', 'antigravity')
  assert.equal(jobs[2].session, 'session-b')
  assert.match(jobs[2].prompt, /补充材料/)
  assert.doesNotMatch(jobs[2].prompt, /甲的问题|乙的答案/)
  jobs[0].resolve({ text: '甲的回答', session: 'session-a' })
  jobs[2].resolve({ text: '乙的补充', session: 'session-b' })
  await tick()
  const db = open()
  const room = db.view(id)
  assert.deepEqual(
    room.messages.slice(0, 4).map((m) => m.round),
    [a, a, b, b],
  )
  assert.equal(room.busy, false)
  db.send(id, '共同讨论', 'everyone')
  assert.match(jobs[3].prompt, /乙的问题.*乙的答案.*补充材料.*追问乙.*乙的补充/)
  assert.equal(jobs[4].prompt.match(/甲的回答/g)?.length, 1)
  assert.doesNotMatch(jobs[4].prompt, /甲的问题|乙的问题|补充材料|追问乙/)
  jobs[4].resolve({ text: '答完', session: 'session-b' })
  await tick()
  db.send(id, '乙再说说', 'antigravity')
  assert.doesNotMatch(jobs[5].prompt, /甲的回答/)
  db.shutdown()
})

test('两个页面同时点名不同成员不冲突，旧页面不能重复点名或绕过成员变更', async (t) => {
  const { store, id, jobs } = fixture(t)
  const first = store.view(id)
  store.send(id, '甲', 'codex', undefined, first.updated)
  store.send(id, '乙', 'antigravity', undefined, first.updated)
  jobs[0].resolve({ text: '答甲', session: 'a' })
  await tick()
  const afterA = store.view(id).updated
  jobs[1].resolve({ text: '答乙', session: 'b' })
  await tick()
  assert.throws(() => store.send(id, '过期重发', 'codex', undefined, first.updated), /核对成员/)
  assert.throws(() => store.send(id, '过期全员', 'everyone', undefined, afterA), /核对成员/)
  store.send(id, '追问甲', 'codex', undefined, afterA)
  assert.match(jobs[2].prompt, /答乙/)
  store.stop(id)
  const beforeEdit = store.view(id)
  store.setAgents(id, beforeEdit.agents, beforeEdit.updated)
  assert.throws(() => store.send(id, '旧配置', 'antigravity', undefined, beforeEdit.updated), /核对成员/)
  assert.equal(jobs.length, 3)
})

test('相同模型的三个成员按成员 ID 独立点名、停止、失败和释放', async (t) => {
  const { store, id, jobs } = fixture(t)
  const agents = [1, 2, 3].map((n) => ({
    id: `agent-22222222-1111-4000-8000-33333333333${n}` as const,
    harness: 'codex' as const,
    model: 'gpt-test',
  }))
  store.setAgents(id, agents, store.view(id).updated)
  for (const a of agents) store.send(id, '单独提问', a.id)
  assert.equal(jobs.length, 3)
  store.stop(id, store.view(id).messages[3].id)
  assert.deepEqual(
    jobs.map((j) => j.signal.aborted),
    [false, true, false],
  )
  store.send(id, '另一个问题', agents[1].id)
  jobs[1].resolve({ text: '过期回复', session: 'discard' })
  jobs[0].reject(Error('额度耗尽'))
  await tick()
  assert.throws(() => store.send(id, '重复', agents[1].id), /正在回答/)
  assert.throws(() => store.send(id, '全体', 'everyone'), /全员/)
  store.send(id, '恢复后重试', agents[0].id)
  assert.doesNotMatch(jobs[4].prompt, /过期回复|额度耗尽/)
  store.stop(id)
  assert.ok(jobs.slice(2).every((j) => j.signal.aborted))
  assert.equal(store.view(id).busy, false)
  store.send(id, '全体', 'everyone')
  assert.equal(jobs.length, 8)
  store.shutdown()
})

test('只停止一位、忽略迟到回复并隔离另一位的错误', async (t) => {
  const { store, id, jobs } = fixture(t)
  store.send(id, '测试', 'both')
  store.stop(id, store.view(id).messages[1].id)
  assert.equal(jobs[0].signal.aborted, true)
  assert.equal(jobs[1].signal.aborted, false)
  assert.equal(store.view(id).busy, true)
  jobs[0].resolve({ text: '不应发布', session: 'discard' })
  jobs[1].reject(Error('需要登录'))
  await tick()
  assert.deepEqual(
    store.view(id).messages.map((m) => m.state),
    ['done', 'stopped', 'error'],
  )
  store.send(id, '再来', 'both')
  assert.doesNotMatch(jobs[2].prompt, /不应发布|需要登录/)
  store.stop(id)
  assert.ok(jobs[2].signal.aborted && jobs[3].signal.aborted)
  assert.equal(store.view(id).busy, false)
})

test('异常退出后不重发，清理未完成的会话并保留成功的会话', async (t) => {
  const { store, id, jobs, open } = fixture(t)
  store.send(id, '第一轮', 'both')
  jobs[0].resolve({ text: '回答甲', session: 'a' })
  await tick()
  const next = open()
  assert.equal(next.view(id).busy, false)
  assert.equal(next.view(id).messages[2].state, 'stopped')
  assert.equal(jobs.length, 2)
  next.send(id, '重启', 'both')
  assert.equal(jobs[2].session, 'a')
  assert.equal(jobs[3].session, undefined)
  assert.match(jobs[3].prompt, /第一轮.*回答甲/)
  next.shutdown()
})

test('项目、会议和引用严格隔离，允许改名和删除', async (t) => {
  const { store, id, project, open, jobs } = fixture(t)
  assert.throws(() => store.create('无效', '../relative'))
  assert.throws(() => store.send(id, ' ', 'note'))
  const msg = store.send(id, '甲的记录', 'note')
  const b = store.create('同项目另一场', project)
  assert.throws(() => store.send(b, '越界', 'note', msg))
  assert.throws(() => store.edit(id, '迁移', tmpdir()))
  store.edit(b, '改名', project)
  store.send(b, '新议题', 'codex')
  assert.doesNotMatch(jobs[0].prompt, /甲的记录/)
  assert.throws(() => store.remove(b))
  store.stop(b)
  store.remove(id)
  assert.deepEqual(
    open()
      .list()
      .map((r) => r.title),
    ['改名'],
  )
})

test('每场会议独立保存模型，切换不改历史，恢复默认不沿用指定模型', async (t) => {
  const { store, open, project, id, jobs } = fixture(t)
  const second = store.create('独立会议', project)
  store.selectModel(id, 'codex', 'model-one')
  store.selectModel(id, 'antigravity', 'model-two')
  const saved = open()
  assert.deepEqual(saved.view(id).models, { codex: 'model-one', antigravity: 'model-two' })
  assert.deepEqual(saved.view(second).models, {})
  assert.equal(jobs.length, 0)
  saved.send(id, '双人问题', 'both')
  assert.equal(jobs[0].model, 'model-one')
  assert.equal(jobs[1].model, 'model-two')
  assert.throws(() => saved.selectModel(id, 'codex', 'model-three'), /本轮/)
  jobs[0].resolve({
    session: 'session-a',
    text: '第一条回复',
    reportedModel: { source: 'session', id: 'reported-a' },
  })
  jobs[1].resolve({
    session: 'session-b',
    text: '第二条回复',
    reportedModel: { source: 'cli', id: 'model-two' },
  })
  await tick()
  saved.selectModel(id, 'codex', 'model-three')
  saved.send(id, '第二轮', 'codex')
  assert.equal(jobs[2].model, 'model-three')
  assert.equal(jobs[2].session, 'session-a')
  jobs[2].resolve({ session: 'session-a', text: '第三条回复' })
  await tick()
  const prior = saved.view(id).messages[1]
  assert.equal(prior.requestedModel, 'model-one')
  assert.deepEqual(prior.reportedModel, { source: 'session', id: 'reported-a' })
  saved.selectModel(id, 'codex', '')
  saved.send(id, '恢复默认', 'both')
  assert.equal(jobs[3].model, undefined)
  assert.equal(jobs[3].session, undefined)
  assert.match(jobs[3].prompt, /第一条回复.*第三条回复/)
  assert.equal(jobs[4].model, 'model-two')
  assert.equal(jobs[4].session, 'session-b')
  saved.shutdown()
})

function handoff(project: string) {
  return {
    title: '一致性评审',
    project,
    threadId: 'abc08752-abcd-4abc-8abc-123456781234',
    sections: {
      goal: '决定刷新时机',
      background: '单机应用',
      proposals: '每次都检查',
      assumptions: '可能存在网络问题',
    },
    opening: '先讨论什么？',
  }
}

test('导入只生成草稿，重试不覆盖编辑，确认和来源追溯不唤起模型', (t) => {
  const { store, project, jobs, open } = fixture(t)
  const input = handoff(project)
  const { id, reused } = store.importDraft(input)
  assert.equal(reused, false)
  assert.equal(store.view(id).draft, true)
  assert.equal(store.view(id).brief?.threadId, input.threadId)
  assert.equal(store.view(id).messages.length, 0)
  assert.ok(!JSON.stringify(store.list()).includes(input.threadId))
  for (const target of ['note', 'both', 'codex', 'antigravity'] as const)
    assert.throws(() => store.send(id, '越过确认', target), /确认简报/)
  const changes = { ...input.sections, goal: '讨论性能' }
  store.updateBrief(id, 1, changes, '新的开场', false)
  assert.throws(() => store.updateBrief(id, 1, input.sections, input.opening, true), /简报已更新/)
  const reopened = open()
  assert.deepEqual(reopened.importDraft(input), { id, reused: true, confirmed: false })
  assert.equal(reopened.view(id).brief?.sections.goal, '讨论性能')
  reopened.updateBrief(id, 2, changes, '新的开场', true)
  assert.equal(reopened.view(id).draft, false)
  assert.deepEqual(reopened.importDraft(input), { id, reused: true, confirmed: true })
  assert.throws(() => reopened.updateBrief(id, 3, input.sections, input.opening, false), /不能退回/)
  assert.throws(() => reopened.edit(id, '换项目', tmpdir()), /不能更换/)
  assert.equal(jobs.length, 0)
  assert.notEqual(reopened.importDraft({ ...input, threadId: '11111111-abcd-4abc-8abc-123456781234' }).id, id)
})

test('独立会话只共享已确认简报，修订在各自下次点名时送达且不包含本地来源', async (t) => {
  const { store, project, jobs } = fixture(t)
  const input = handoff(project)
  const { id } = store.importDraft(input)
  store.updateBrief(id, 1, { ...input.sections, goal: '最终目标' }, input.opening, true)
  store.send(id, '会前补充', 'note')
  store.send(id, '同一问题', 'both')
  assert.equal(jobs.length, 2)
  for (const job of jobs) {
    assert.equal(job.session, undefined)
    assert.ok(!job.prompt.includes(input.threadId))
    assert.doesNotMatch(job.prompt, /决定刷新时机/)
    assert.match(job.prompt, /最终目标[\s\S]*Codex 建议[\s\S]*待验证假设[\s\S]*会前补充/)
  }
  assert.throws(() => store.updateBrief(id, 2, input.sections, input.opening, true), /等待本轮/)
  jobs[0].resolve({ text: '甲', session: 'one' })
  jobs[1].resolve({ text: '乙', session: 'two' })
  await tick()
  store.send(id, '跟进', 'codex')
  assert.equal(jobs[2].session, 'one')
  assert.doesNotMatch(jobs[2].prompt, /最终目标/)
  jobs[2].resolve({ text: '补充说明', session: 'one' })
  await tick()
  store.updateBrief(id, 2, { ...input.sections, goal: '补充目标' }, input.opening, true)
  assert.equal(jobs.length, 3)
  store.send(id, '检查', 'both')
  assert.match(jobs[3].prompt, /补充目标/)
  assert.match(jobs[4].prompt, /补充目标/)
  for (const job of jobs.slice(3, 5)) assert.doesNotMatch(job.prompt, /Codex 建议|待验证假设/)
  store.stop(id)
  store.send(id, '恢复', 'codex')
  assert.equal(jobs[5].session, undefined)
  assert.match(jobs[5].prompt, /补充目标/)
  store.shutdown()
})

test('导入拒绝原始对话、无关属性、伪造字段和超长简报', (t) => {
  const { store, project } = fixture(t)
  const input = handoff(project)
  for (const patch of [
    { threadId: 'none' },
    { messages: ['私聊'] },
    { sections: { ...input.sections, transcript: '原文' } },
    { sections: { ...input.sections, goal: '' } },
    { sections: { ...input.sections, facts: '测'.repeat(4001) } },
    { opening: '' },
    { project: 'relative' },
    { sessions: { codex: { id: input.threadId } } },
  ])
    assert.throws(() => store.importDraft({ ...input, ...patch }))
  assert.equal(store.list().length, 1)
})

test('删除只移除指定会议，内容更新后旧的删除确认失效，重启后保持其余记录', (t) => {
  const { store, id, project, open } = fixture(t)
  store.send(id, '当前会议的消息', 'note')
  const other = store.create('产品讨论', project)
  const snapshot = store.view(other)
  store.send(other, '其他页面的新消息', 'note')
  assert.throws(() => store.remove(other, snapshot.updated), /重新确认/)
  assert.equal(store.view(other).count, 1)
  store.remove(other, store.view(other).updated)
  const next = open()
  assert.throws(() => next.view(other), /不存在/)
  assert.equal(next.view(id).messages[0].text, '当前会议的消息')
  next.remove(id, next.view(id).updated)
  assert.deepEqual(open().list(), [])
})

test('删除导入草稿会解除本地重复导入关联，保留其他会议且不调用客户端', (t) => {
  const { store, project, id, open, jobs } = fixture(t)
  const input = handoff(project)
  const draft = store.importDraft(input)
  store.remove(draft.id, store.view(draft.id).updated)
  const db = open()
  assert.deepEqual(
    db.list().map((r) => r.id),
    [id],
  )
  const fresh = db.importDraft(input)
  assert.equal(fresh.reused, false)
  assert.notEqual(fresh.id, draft.id)
  assert.equal(jobs.length, 0)
})

test('三人并行与同 Harness 的独立续聊、引用、移除及重启恢复', async (t) => {
  const { store, id, open, jobs } = fixture(t)
  const first = store.view(id)
  const extra = {
    id: 'agent-22222222-1111-4000-8000-333333333333',
    model: 'gemini-fast',
    harness: 'antigravity',
  } as const
  const all = [...first.agents, extra]
  store.setAgents(id, all, first.updated)
  assert.throws(() => store.setAgents(id, all, first.updated), /会议已更新/)
  assert.throws(() => store.send(id, '旧页面', 'everyone', undefined, first.updated), /核对成员/)
  assert.throws(() => store.setAgents(id, [...all, extra], store.view(id).updated), /3 位/)
  store.send(id, '会前背景', 'note')
  store.send(id, '共同回答', 'everyone')
  assert.equal(jobs.length, 3)
  assert.deepEqual(
    jobs.map((j) => j.member),
    ['codex', 'antigravity', 'antigravity'],
  )
  assert.equal(jobs[2].model, 'gemini-fast')
  for (const job of jobs) {
    assert.match(job.prompt, /会前背景/)
    assert.match(job.prompt, /共同回答/)
    assert.equal(job.session, undefined)
  }
  assert.throws(() => store.setAgents(id, [], store.view(id).updated), /本轮/)
  jobs.forEach((job, i) =>
    job.resolve({
      session: 'session-' + i,
      text: '回复' + i,
      reportedModel: { id: ['gpt-test', 'claude-test', 'gemini-fast'][i], source: 'cli' },
    }),
  )
  await tick()
  const db = open()
  const room = db.view(id)
  assert.deepEqual(room.agents, all)
  const msg = room.messages.at(-1)!
  assert.equal(msg.agentId, extra.id)
  db.send(id, '只请你回答', 'antigravity', msg.id)
  assert.equal(jobs.length, 4)
  assert.equal(jobs[3].session, 'session-1')
  assert.match(jobs[3].prompt, /gemini-fast.*回复2/)
  assert.doesNotMatch(jobs[3].prompt, /回复1/)
  jobs[3].resolve({ session: 'session-1', text: '跟进' })
  await tick()
  db.send(id, '另一位', extra.id)
  assert.equal(jobs.length, 5)
  assert.equal(jobs[4].session, 'session-2')
  assert.match(jobs[4].prompt, /回复1.*\n?.*跟进/)
  db.stop(id)
  db.setAgents(id, first.agents, db.view(id).updated)
  assert.throws(() => db.send(id, '错误目标', extra.id), /发言人/)
  assert.equal(
    open()
      .view(id)
      .messages.find((m) => m.id === msg.id)?.text,
    '回复2',
  )
  db.setAgents(id, [], db.view(id).updated)
  assert.throws(() => db.send(id, '全部', 'everyone'), /发言人/)
  db.send(id, '仍可记录', 'note')
  assert.equal(jobs.length, 5)
})

test('同一 Harness 三个相同模型的成员可独立停止与移除，不串用会话', async (t) => {
  const { store, id, jobs } = fixture(t)
  const agents = [1, 2, 3].map((n) => ({
    id: `agent-22222222-1111-4000-8000-33333333333${n}` as const,
    model: 'gpt-test',
    harness: 'codex' as const,
  }))
  store.setAgents(id, agents, store.view(id).updated)
  store.send(id, '第一轮', 'everyone')
  const messages = store.view(id).messages.slice(1)
  assert.deepEqual(
    messages.map((m) => m.ordinal),
    [1, 2, 3],
  )
  store.stop(id, messages[1].id)
  assert.deepEqual(
    jobs.map((j) => j.signal.aborted),
    [false, true, false],
  )
  jobs.forEach((j, i) => j.resolve({ session: 'ctx-' + i, text: '完成' }))
  await tick()
  store.setAgents(id, agents.slice(1), store.view(id).updated)
  store.send(id, '继续', 'everyone')
  assert.deepEqual(
    jobs.slice(3).map((j) => j.session),
    [undefined, 'ctx-2'],
  )
  store.shutdown()
})

test('v0.3 旧会议兼容原会话和模型，换 Harness 后新身份不接续旧上下文', async (t) => {
  const { id, dir, open, store, jobs } = fixture(t)
  writeFileSync(
    join(dir, id + '.json'),
    JSON.stringify({
      id,
      title: '旧版',
      project: store.view(id).project,
      models: { antigravity: 'gemini-1' },
      updated: 1,
      busy: false,
      sessions: {
        codex: { id: 'old-codex', cursor: 1 },
        antigravity: { id: 'old-agy', cursor: 1, pinned: true },
      },
      messages: [
        { from: 'host', state: 'done', time: 1, id: 'old', round: 'old', text: '公开内容' },
        {
          from: 'antigravity',
          state: 'done',
          time: 2,
          id: 'answer',
          round: 'old',
          text: '旧回复',
          requestedModel: 'gemini-1',
        },
      ],
    }),
  )
  const db = open()
  const agents = db.view(id).agents
  assert.deepEqual(
    agents.map((a) => a.model),
    ['', 'gemini-1'],
  )
  db.send(id, '续聊', 'everyone')
  assert.deepEqual(
    jobs.map((j) => j.session),
    ['old-codex', 'old-agy'],
  )
  jobs.forEach((j) => j.resolve({ session: j.session!, text: '回答' }))
  await tick()
  const replacement = {
    id: 'agent-33333333-3333-4333-8333-123456789012',
    model: 'gpt-new',
    harness: 'codex',
  } as const
  db.setAgents(id, [agents[0], replacement], db.view(id).updated)
  db.send(id, '第二轮', 'everyone')
  assert.equal(jobs[2].session, 'old-codex')
  assert.equal(jobs[3].session, undefined)
  assert.match(jobs[3].prompt, /公开内容.*旧回复/)
  assert.equal(db.view(id).messages[1].requestedModel, 'gemini-1')
  db.stop(id)
})

test('同模型不同成员独立保存深度，修改和恢复默认均可续聊，历史记录不回填', async (t) => {
  const { store, id, open, jobs } = fixture(t)
  const model = 'gpt-effort-test'
  const catalog = knownModels()
  const previous = catalog.codex
  catalog.codex = [
    { id: model, name: 'Test', default: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  ]
  t.after(() => {
    catalog.codex = previous
  })
  const agents = ['low', 'high'].map((effort, i) => ({
    id: `agent-22222222-1111-4000-8000-33333333333${i}` as const,
    harness: 'codex' as const,
    model,
    effort,
  }))
  store.setAgents(id, agents, store.view(id).updated)
  assert.equal(jobs.length, 0)
  const db = open()
  assert.deepEqual(db.view(id).agents, agents)
  db.send(id, '一起回答', 'everyone')
  assert.deepEqual(
    jobs.map((j) => j.effort),
    ['low', 'high'],
  )
  jobs.forEach((j, i) => j.resolve({ text: '已回答', session: 'session-' + i }))
  await tick()
  db.setAgents(
    id,
    [
      { ...agents[0], effort: 'high' },
      { ...agents[1], effort: undefined },
    ],
    db.view(id).updated,
  )
  assert.equal(jobs.length, 2)
  const reloaded = open()
  reloaded.send(id, '继续', 'everyone')
  assert.deepEqual(
    jobs.slice(2).map((j) => [j.effort, j.session]),
    [
      ['high', 'session-0'],
      ['medium', 'session-1'],
    ],
  )
  assert.deepEqual(
    reloaded
      .view(id)
      .messages.filter((m) => m.from === 'codex')
      .map((m) => m.requestedEffort),
    ['low', 'high', 'high', undefined],
  )
  reloaded.shutdown()
})

test('权限按同模型成员独立保存，变化后仅重开这位成员的会话，保留公开记录', async (t) => {
  const { store, id, open, jobs } = fixture(t)
  const agents = [1, 2].map((i) => ({
    id: `agent-33333333-1111-4000-8000-33333333333${i}` as const,
    model: 'gpt-test',
    harness: 'codex' as const,
  }))
  store.setAgents(id, agents, store.view(id).updated)
  store.send(id, '首轮材料', 'everyone')
  jobs.forEach((job, i) => job.resolve({ text: '答复', session: 'session-' + i }))
  await tick()
  const limited = { write: false, shell: false, web: false, obsidian: 'off' as const }
  store.setAgents(id, [{ ...agents[0], permissions: limited }, agents[1]], store.view(id).updated)
  assert.equal(jobs.length, 2)
  const db = open()
  assert.deepEqual(db.view(id).agents[0].permissions, limited)
  db.send(id, '继续讨论', 'everyone')
  assert.deepEqual(jobs[2].permissions, limited)
  assert.equal(jobs[2].session, undefined)
  assert.match(jobs[2].prompt, /首轮材料/)
  assert.match(jobs[2].prompt, /项目文件只读/)
  assert.match(jobs[2].prompt, /禁止使用 Shell/)
  assert.match(jobs[2].prompt, /禁止联网搜索/)
  assert.match(jobs[2].prompt, /禁止访问 Obsidian/)
  assert.doesNotMatch(jobs[2].prompt, /vault_write|可按需联网搜索/)
  assert.equal(jobs[3].session, 'session-1')
  assert.match(jobs[3].prompt, /项目文件只由第 2 位写入/)
  assert.match(jobs[3].prompt, /笔记只由第 2 位写入/)
  assert.doesNotMatch(jobs[3].prompt, /首轮材料/)
  assert.throws(() => db.setAgents(id, agents, db.view(id).updated), /本轮/)
  db.shutdown()
})
test('调整模型时保留成员权限，项目和笔记按各自写入权限分工', (t) => {
  const { store, id, jobs } = fixture(t)
  const [a, b] = store.view(id).agents
  const limited = { write: false, shell: true, web: true, obsidian: 'write' as const }
  store.setAgents(
    id,
    [
      { ...a, permissions: limited },
      { ...b, permissions: { ...limited, write: true, obsidian: 'read' } },
    ],
    store.view(id).updated,
  )
  store.selectModel(id, 'codex', 'other')
  assert.deepEqual(store.view(id).agents[0].permissions, limited)
  store.send(id, '记录', 'everyone')
  for (const job of jobs) {
    assert.match(job.prompt, /项目文件只由第 2 位写入/)
    assert.match(job.prompt, /笔记只由第 1 位写入/)
  }
  assert.doesNotMatch(jobs[1].prompt, /vault_write/)
  store.shutdown()
})

test('全员回答时一位额度耗尽立即显示错误，其他成员完成后解除等待且不重发', async (t) => {
  const { store, id, jobs, open } = fixture(t)
  store.send(id, '全员测试', 'everyone')
  jobs[1].reject(Error('额度已用完或请求受限，请稍后再试。'))
  await tick()
  const partial = store.view(id)
  assert.deepEqual(
    partial.messages.map((m) => m.state),
    ['done', 'waiting', 'error'],
  )
  assert.equal(partial.busy, true)
  assert.match(partial.messages[2].text, /额度/)
  jobs[0].resolve({ text: '独立回复', session: 'session-codex' })
  await tick()
  const db = open()
  assert.equal(db.view(id).busy, false)
  assert.deepEqual(
    db.view(id).messages.map((m) => m.state),
    ['done', 'done', 'error'],
  )
  assert.equal(jobs.length, 2)
  db.send(id, '继续', 'codex')
  assert.equal(jobs[2].session, 'session-codex')
  assert.doesNotMatch(jobs[2].prompt, /额度/)
  db.shutdown()
})
