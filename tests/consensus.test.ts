import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { Meetings } from '../server/meetings.ts'
import { validateIntegrator } from '../server/agents.ts'
import { verdict } from '../server/consensus.ts'
import { type Request, type Reply } from '../server/clients.ts'
import {
  consensusFilename,
  defaultAgents,
  defaultPermissions,
  outputTime,
  type Agent,
  type Stance,
} from '../src/types.ts'
import { targetBusy } from '../src/identity.ts'

const extra: Agent = { id: 'agent-11111111-1111-4111-8111-111111111111', harness: 'codex', model: 'gpt-a' }
const editor = { harness: 'codex', model: 'gpt-a', effort: 'high' } as const
function setup(t: TestContext, three = false) {
  const dir = mkdtempSync(join(tmpdir(), 'rt-discussion-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const jobs: (Request & ReturnType<typeof Promise.withResolvers<Reply>>)[] = []
  const open = () =>
    new Meetings(dir, (req) => {
      const job = Promise.withResolvers<Reply>()
      jobs.push({ ...req, ...job })
      return job.promise
    })
  const store = open()
  const seats = defaultAgents({ codex: 'gpt-a', antigravity: 'gemini-test' })
  seats[1].permissions = { write: true, web: false, shell: false, obsidian: 'off' }
  if (three) seats.push(extra)
  const id = store.create('测试', dir, {}, seats, editor)
  const latest = () => store.view(id).messages.findLast((m) => m.consensus)!
  const answer = (i: number, text: string, session = 'private-session-' + i) =>
    jobs[i].resolve({ text, session })
  return { dir, jobs, store, id, open, latest, answer }
}

test('四阶段保持独立，整合人会话及权限隔离，最终报告进入普通续聊', async (t) => {
  const { store, id, answer, jobs, latest, open } = setup(t)
  store.send(id, '先发言', 'codex')
  answer(0, '公开背景', 'normal-session')
  await tick()
  const source = store.send(id, '历史问题', 'note')
  store.send(id, '决定选项', 'consensus', source)
  assert.equal(jobs.length, 3)
  assert.equal(jobs[1].session, undefined)
  assert.match(jobs[1].prompt, /公开背景/)
  assert.match(jobs[1].prompt, /项目文件只读/)
  assert.deepEqual(jobs[1].permissions, { ...defaultPermissions, write: false, obsidian: 'read' })
  assert.deepEqual(jobs[2].permissions, { write: false, web: false, shell: false, obsidian: 'off' })
  answer(1, '甲独立意见')
  await tick()
  assert.equal(jobs.length, 3)
  store.send(id, '后来补充', 'note')
  answer(2, '乙独立意见')
  await tick()
  for (const i of [3, 4]) {
    assert.match(jobs[i].prompt, /甲独立意见.*乙独立意见/)
    assert.equal(jobs[i].session, 'private-session-' + (i - 2))
  }
  answer(3, '甲交叉意见')
  answer(4, '乙交叉意见')
  await tick()
  assert.equal(jobs.length, 6)
  const edit = jobs[5]
  assert.equal(edit.session, undefined)
  assert.equal(edit.model, editor.model)
  assert.equal(edit.effort, 'high')
  assert.match(edit.prompt, /甲交叉意见.*乙交叉意见/)
  assert.doesNotMatch(edit.prompt, /后来补充|你的席位是|gemini-test/)
  assert.deepEqual(edit.permissions, { write: false, web: false, shell: false, obsidian: 'off' })
  answer(5, '中立候选，声称所有人赞成')
  await tick()
  assert.equal(jobs.length, 8)
  assert.equal(jobs[6].prompt, jobs[7].prompt)
  assert.match(jobs[6].prompt, /中立候选/)
  assert.equal(jobs[6].session, 'private-session-3')
  assert.equal(jobs[7].session, 'private-session-4')
  answer(6, '{"stance":"同意","reason":"甲认可"}')
  answer(7, '```json\n{"stance":"保留意见","reason":"乙要留条件"}\n```')
  await tick()
  assert.equal(latest().consensus?.outcome, '有条件共识')
  assert.match(latest().text, /乙要留条件/)
  assert.equal(store.view(id).busy, false)
  assert.equal(jobs.length, 8)
  assert.ok(!JSON.stringify(store.view(id)).includes('private-session-'))
  const db = open()
  assert.equal(db.view(id).integrator?.effort, 'high')
  db.send(id, '继续', 'codex')
  assert.equal(jobs[8].session, 'normal-session')
  assert.match(jobs[8].prompt, /有条件共识.*乙要留条件.*后来补充/)
  assert.doesNotMatch(jobs[8].prompt, /甲交叉意见|甲独立意见/)
  db.shutdown()
})

async function quickReport(t: TestContext) {
  const fixture = setup(t)
  const { store, id, latest, answer } = fixture
  store.send(id, '选方案', 'consensus', undefined, undefined, undefined, false, undefined, 'quick')
  assert.throws(() => store.adopt(id, latest().id), /可采纳/)
  answer(0, '甲')
  answer(1, '乙')
  await tick()
  answer(2, '候选方案')
  await tick()
  for (const i of [3, 4]) answer(i, '{"stance":"同意","reason":"可行"}')
  await tick()
  return { ...fixture, report: latest() }
}

test('采纳仅保存本场报告一次，不发言、不调用模型，重启后可手动引用', async (t) => {
  const { store, id, jobs, open, dir, report } = await quickReport(t)
  assert.throws(() => store.adopt(id, report.round), /可采纳/)
  assert.throws(() => store.adopt(store.create('另一场', dir), report.id), /可采纳/)
  store.adopt(id, report.id)
  const saved = store.view(id)
  store.adopt(id, report.id)
  assert.equal(store.view(id).updated, saved.updated)
  const db = open()
  const { messages } = db.view(id)
  assert.equal(messages.length, 2)
  assert.ok(messages[1].consensus?.adoptedAt)
  assert.equal(messages[1].text, report.text)
  db.send(id, '补充说明', 'note', report.id)
  assert.equal(db.view(id).messages.at(-1)?.quote, report.id)
  assert.equal(jobs.length, 5)
})

test('保存报告不等于采纳，随后采纳仍只有一份产出物', async (t) => {
  const { store, id, report, open } = await quickReport(t)
  store.saveOutput(id, report.id)
  const db = open()
  const [saved] = db.view(id).messages.filter(outputTime)
  assert.ok(saved.savedAt)
  assert.equal(saved.consensus?.adoptedAt, undefined)
  db.adopt(id, report.id)
  const updated = db.view(id).updated
  db.saveOutput(id, report.id)
  assert.equal(db.view(id).updated, updated)
  const outputs = open().view(id).messages.filter(outputTime)
  assert.equal(outputs.length, 1)
  assert.ok(outputs[0].consensus?.adoptedAt)
})

test('共识报告按议题和本地时间命名，过滤文件名特殊字符并限制长度', () => {
  const time = new Date(2026, 2, 4, 9, 5).getTime()
  assert.equal(
    consensusFilename('  试点 A/B:\n如何分工？', time),
    '共识报告-试点 A B 如何分工-2026-03-04_0905.md',
  )
  assert.equal(consensusFilename('<>:"/\\|?*...', time), '共识报告-2026-03-04_0905.md')
  assert.ok(Buffer.byteLength(consensusFilename('🚀'.repeat(200), time)) < 240)
})

test('删除已采纳报告后保留原文、引用和采纳状态，重启后仍可重新保存', async (t) => {
  const { store, id, open, report, jobs } = await quickReport(t)
  store.adopt(id, report.id)
  store.send(id, '按这个执行', 'note', report.id)
  const adoptedAt = outputTime(report)
  store.removeOutput(id, report.id, adoptedAt)
  const db = open()
  const { messages } = db.view(id)
  assert.equal(messages.length, 3)
  assert.equal(messages[1].text, report.text)
  assert.equal(messages[1].consensus?.adoptedAt, adoptedAt)
  assert.equal(messages[2].quote, report.id)
  assert.equal(messages.filter(outputTime).length, 0)
  db.saveOutput(id, report.id)
  assert.throws(() => db.removeOutput(id, report.id, adoptedAt), /已变更/)
  assert.equal(open().view(id).messages.filter(outputTime).length, 1)
  assert.equal(jobs.length, 5)
})

test('旧版采纳记录按首次采纳时间归入产出物，保留原发言', async (t) => {
  const { store, id, open, report } = await quickReport(t)
  const note = store.send(id, '采纳这份共识报告中的候选方案。', 'note', report.id)
  const db = open()
  const { messages } = db.view(id)
  assert.equal(messages.length, 3)
  assert.equal(messages[2].id, note)
  assert.equal(messages[1].consensus?.adoptedAt, messages[2].time)
  db.removeOutput(id, report.id, messages[2].time)
  assert.equal(open().view(id).messages.filter(outputTime).length, 0)
})

test('三人可选两人，空闲席位仍能点名；停止仅终止本次共识，不接受迟到回复', async (t) => {
  const { store, id, jobs, latest, answer } = setup(t, true)
  const discuss = (ids: unknown) =>
    store.send(id, '共识', 'consensus', undefined, undefined, undefined, false, ids)
  for (const invalid of [[], ['codex'], ['codex', 'codex'], ['codex', 'missing'], null, 'all'])
    assert.throws(() => discuss(invalid))
  assert.equal(store.view(id).messages.length, 0)
  discuss(['codex', extra.id])
  assert.equal(jobs.length, 2)
  const msg = latest()
  assert.equal(targetBusy('antigravity', [msg]), false)
  assert.equal(targetBusy(extra.id, [msg]), true)
  assert.throws(() => store.send(id, '抢占', 'codex'))
  assert.throws(() => store.send(id, '抢占', 'everyone'))
  assert.throws(() => discuss(['antigravity', extra.id]))
  store.send(id, '并行', 'antigravity')
  answer(0, '已经完成')
  await tick()
  store.stop(id, msg.id)
  assert.ok(jobs[1].signal.aborted)
  assert.ok(!jobs[2].signal.aborted)
  answer(1, '过期')
  answer(2, '正常回答')
  await tick()
  assert.equal(jobs.length, 3)
  assert.equal(msg.state, 'stopped')
  assert.deepEqual(
    msg.consensus?.stages[0].map((r) => r.state),
    ['done', 'stopped'],
  )
  assert.ok(!JSON.stringify(msg).includes('过期'))
  assert.equal(store.view(id).busy, false)
})
test('三人中一人失败仍保留其余讨论，错误、无效表态不能算作赞成', async (t) => {
  const { store, id, jobs, latest, answer } = setup(t, true)
  store.send(id, '评估', 'consensus')
  jobs[0].reject(Error('本周额度耗尽'))
  answer(1, '意见一')
  answer(2, '意见二')
  await tick()
  answer(3, '评审一')
  answer(4, '评审二')
  await tick()
  answer(5, '候选')
  await tick()
  answer(6, '同意但未返回所需格式')
  answer(7, '{"stance":"同意","reason":"支持"}')
  await tick()
  assert.equal(jobs.length, 8)
  assert.equal(latest().consensus?.outcome, '结论不完整')
  assert.throws(() => store.adopt(id, latest().id), /可采纳/)
  assert.match(latest().consensus!.stages[0][0].text, /额度耗尽/)
  assert.equal(latest().consensus!.stages[3][0].state, 'error')
  assert.equal(store.view(id).busy, false)
})
test('整合失败即停止表态，重启中断未完流程且不重发', async (t) => {
  const { store, id, jobs, latest, answer, open } = setup(t)
  store.send(id, '一次', 'consensus')
  answer(0, '甲')
  answer(1, '乙')
  await tick()
  answer(2, '甲')
  answer(3, '乙')
  await tick()
  jobs[4].reject(Error('超时'))
  await tick()
  assert.equal(latest().state, 'error')
  assert.match(latest().text, /超时/)
  assert.equal(jobs.length, 5)
  store.send(id, '另一次', 'consensus')
  const db = open()
  assert.equal(db.view(id).busy, false)
  assert.equal(db.view(id).messages.at(-1)?.state, 'stopped')
  assert.equal(jobs.length, 7)
})
test('各席位明确表态后判定，少数反对和无法判断不算共识', () => {
  const cases: [Stance[], string][] = [
    [['同意', '同意', '同意'], '完全共识'],
    [['同意', '保留意见', '同意'], '基本共识'],
    [['同意', '保留意见', '保留意见'], '有条件共识'],
    [['同意', '同意', '反对'], '多数同意，存在分歧'],
    [['同意', '反对'], '未达成共识'],
    [['同意', '无法判断'], '结论不完整'],
  ]
  for (const [votes, expected] of cases) assert.equal(verdict(votes), expected)
})
test('整合人验证模型及深度，不接纳客户端自带的权限或会话', async () => {
  const catalog = async () => ({
    codex: [{ id: 'gpt-a', name: 'GPT', default: true, efforts: ['high'] }],
    antigravity: [],
  })
  assert.deepEqual(
    await validateIntegrator(
      { ...editor, permissions: defaultPermissions, session: 'secret' },
      undefined,
      catalog,
    ),
    editor,
  )
  await assert.rejects(validateIntegrator({ ...editor, effort: 'invalid' }, undefined, catalog))
  await assert.rejects(validateIntegrator({ ...editor, harness: 'antigravity' }, undefined, catalog))
  await assert.rejects(validateIntegrator({ harness: 'other', model: '' }, undefined, catalog))
})
for (const depth of ['quick', 'standard', 'deep'] as const)
  test(depth + ' 按固定深度组织三位成员，整合只发生一次', async (t) => {
    const { store, id, jobs, latest, answer } = setup(t, true)
    store.send(id, '选方案', 'consensus', undefined, undefined, undefined, false, undefined, depth)
    const steps = depth === 'quick' ? 1 : depth === 'standard' ? 2 : 3
    for (let phase = 0; phase < steps; phase++) {
      assert.equal(jobs.length, (phase + 1) * 3)
      for (let i = 0; i < 3; i++) {
        if (phase === 2) assert.match(jobs[3 * phase + i].prompt, /第一轮交叉评审.*内容1-2/)
        answer(3 * phase + i, '内容' + phase + '-' + i)
      }
      await tick()
    }
    const editorIndex = steps * 3
    assert.equal(jobs.length, editorIndex + 1)
    assert.equal(jobs[editorIndex].session, undefined)
    assert.match(jobs[editorIndex].prompt, /独立的方案整合人/)
    answer(editorIndex, '方案')
    await tick()
    for (let i = 1; i <= 3; i++) answer(editorIndex + i, '{"stance":"同意","reason":"可行"}')
    await tick()
    assert.equal(jobs.length, editorIndex + 4)
    assert.equal(latest().consensus?.depth, depth)
    assert.equal(latest().consensus?.outcome, '完全共识')
  })
test('不接受模型指定的额外阶段或任意深度', (t) => {
  const { store, id, jobs } = setup(t)
  assert.throws(() =>
    // @ts-expect-error 非法网络输入
    store.send(id, '错误', 'consensus', undefined, undefined, undefined, false, undefined, 'unlimited'),
  )
  assert.equal(store.view(id).messages.length, 0)
  assert.equal(jobs.length, 0)
})

test('更换独立整合人后同一模型也不能接续上次整合会话；成员不足时不发起', async (t) => {
  const { store, id, jobs, answer } = setup(t)
  const members = store.view(id).agents
  const integrator = { harness: 'antigravity', model: 'gemini-test' } as const
  store.setAgents(id, members, store.view(id).updated, integrator)
  for (let i = 0; i < 2; i++) {
    const start = jobs.length
    store.send(id, '再次整合', 'consensus', undefined, undefined, undefined, false, undefined, 'quick')
    assert.throws(() => store.setAgents(id, members, store.view(id).updated, editor))
    answer(start, '甲')
    answer(start + 1, '乙')
    await tick()
    const job = jobs[start + 2]
    assert.equal(job.member, 'antigravity')
    assert.equal(job.model, 'gemini-test')
    assert.equal(job.session, undefined)
    assert.deepEqual(job.files, [])
    answer(start + 2, '候选')
    await tick()
    for (const j of [3, 4]) answer(start + j, '{"stance":"同意","reason":"可行"}')
    await tick()
    assert.equal(jobs.length, start + 5)
  }
  store.setAgents(id, members.slice(1), store.view(id).updated)
  assert.throws(() => store.send(id, '单人', 'consensus'))
  assert.equal(store.view(id).integrator?.model, 'gemini-test')
})
