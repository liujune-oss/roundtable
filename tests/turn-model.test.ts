import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Meetings } from '../server/meetings.ts'
import { modelLabel, type Message } from '../src/types.ts'

const session = '77777777-4444-4000-8000-333333333333'
const roomId = '11111111-4444-4000-8000-333333333333'
const t0 = Date.parse('2026-10-03T12:00:00Z')
function step(time: number, model?: string) {
  return {
    created_at: new Date(t0 + time).toISOString(),
    source: model ? 'MODEL' : 'USER_EXPLICIT',
    type: model ? 'PLANNER_RESPONSE' : 'USER_INPUT',
    status: 'DONE',
    model,
  }
}

test('同一场会议两次点名按各自执行记录修正，不把会话默认值当成本轮模型', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rt-history-'))
  const orig = process.env.HOME
  process.env.HOME = home
  t.after(() => {
    process.env.HOME = orig
    rmSync(home, { recursive: true, force: true })
  })
  const logs = join(home, '.gemini/antigravity-cli/brain', session, '.system_generated/logs')
  mkdirSync(logs, { recursive: true })
  const turns = [
    step(1000),
    step(2000, 'gemini-4-neon-high'),
    step(21000),
    step(22000, 'transient'),
    { ...step(23000, 'other'), status: 'ERROR' },
    step(24000, 'claude-opus-5-5-medium'),
  ]
  writeFileSync(join(logs, 'transcript.jsonl'), turns.map((x) => JSON.stringify(x)).join('\n'))
  const messages: Message[] = [0, 20000].flatMap((offset, i): Message[] => [
    { id: 'turn' + i, round: 'turn' + i, from: 'host', state: 'done', time: t0 + offset, text: '提问' },
    {
      id: 'reply' + i,
      round: 'turn' + i,
      from: 'antigravity',
      state: 'done',
      time: t0 + offset + 9000,
      text: '原回复',
      requestedModel: '',
      reportedModel: { source: 'session', id: 'gemini-4-neon-high' },
    },
  ])
  writeFileSync(
    join(home, roomId + '.json'),
    JSON.stringify({
      id: roomId,
      project: home,
      title: '测试',
      sessions: { antigravity: { id: session, cursor: 3 } },
      messages,
    }),
  )
  const store = new Meetings(home, async () => {
    throw Error('不得调用客户端')
  })
  const actual = store.view(roomId).messages
  assert.equal(actual[1].reportedModel?.id, 'gemini-4-neon-high')
  assert.equal(actual[3].reportedModel?.id, 'claude-opus-5-5-medium')
  assert.equal(actual[3].reportedModel?.source, 'turn')
  assert.equal(actual[3].text, '原回复')
  assert.equal(
    modelLabel(actual[3], [
      { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)', default: false },
    ]),
    'Claude Opus 5.5 (Medium)',
  )
})

test('旧记录没有可核实的同轮模型时，不显示恢复会话的默认值', () => {
  const m: Message = {
    from: 'antigravity',
    id: 'a',
    round: 't',
    time: 100,
    state: 'done',
    text: '',
    requestedModel: '',
    reportedModel: { source: 'session', id: 'gemini-4-neon-high' },
  }
  assert.equal(modelLabel(m), '本轮模型未核实')
  m.requestedModel = 'pinned'
  assert.equal(modelLabel(m), '指定 pinned')
})

test('不跨轮借用模型，不采用工作区外的路径、失败响应和工具输出', async () => {
  const { readTurns, parseTurns, turnModel } = await import('../server/agy-model.ts')
  const rows = [
    step(0),
    step(5000, 'real-model'),
    { ...step(6000, 'tool-model'), type: 'TOOL' },
    step(10000),
    { ...step(11000, 'failed-model'), status: 'ERROR' },
  ]
  const log = rows.map((s) => JSON.stringify(s)).join('\n')
  const turns = parseTurns(log)
  assert.deepEqual(turnModel(turns, t0 + 121, t0 + 9000), { id: 'real-model', source: 'turn' })
  assert.equal(turnModel(turns, t0 + 9000, t0 + 19000), undefined)
  assert.equal(turnModel(turns, t0, t0 + 12000), undefined)
  assert.equal(turnModel(turns, t0, t0 + 4000), undefined)
  assert.deepEqual(readTurns('../other'), [])
  assert.deepEqual(parseTurns(log + '\n{'), [])
})

test('模拟实际 agy 子进程，最终成功响应覆盖初始化模型，原始输出不进入标签', async (t) => {
  const { runClient } = await import('../server/clients.ts')
  const home = mkdtempSync(join(tmpdir(), 'rt-fake-agy-'))
  const env = { HOME: process.env.HOME, PATH: process.env.PATH }
  t.after(() => {
    Object.assign(process.env, env)
    rmSync(home, { recursive: true, force: true })
  })
  const logs = join(home, '.gemini/antigravity-cli/brain', session, '.system_generated/logs')
  mkdirSync(logs, { recursive: true })
  writeFileSync(
    join(home, 'agy'),
    `#!${process.execPath}
const fs=require('node:fs')
if(process.argv.includes('acp')) process.exit(1)
fs.readFileSync(0)
const created_at=new Date().toISOString()
const steps=[{type:'USER_INPUT',created_at},{type:'PLANNER_RESPONSE',created_at,source:'MODEL',status:'DONE',model:'claude-opus-5-5-medium',content:'private'}]
fs.writeFileSync(${JSON.stringify(join(logs, 'transcript.jsonl'))},steps.map(x=>JSON.stringify(x)).join('\\n'))
console.log(JSON.stringify({event:'init',init:{model:'gemini-4-neon-high'}}))
console.log(JSON.stringify({event:'result',result:{response:'ok',status:'SUCCESS',conversation_id:'${session}'}}))
`,
    { mode: 0o700 },
  )
  process.env.HOME = home
  process.env.PATH = home
  const reply = await runClient({
    member: 'antigravity',
    project: home,
    prompt: 'test',
    signal: new AbortController().signal,
  })
  assert.deepEqual(reply, {
    text: 'ok',
    session,
    reportedModel: { id: 'claude-opus-5-5-medium', source: 'turn' },
  })
})

test('被拒的 agy 轮次按同轮模型显示，保存失败状态且不自动重发', async (t) => {
  const { runClient } = await import('../server/clients.ts')
  const home = mkdtempSync(join(tmpdir(), 'rt-denied-agy-'))
  const env = { HOME: process.env.HOME, PATH: process.env.PATH }
  t.after(() => {
    Object.assign(process.env, env)
    rmSync(home, { recursive: true, force: true })
  })
  const logs = join(home, '.gemini/antigravity-cli/brain', session, '.system_generated/logs')
  mkdirSync(logs, { recursive: true })
  writeFileSync(
    join(home, 'agy'),
    `#!${process.execPath}
const fs=require('node:fs')
fs.readFileSync(0)
const created_at=new Date().toISOString()
const rows=[{type:'USER_INPUT',created_at},{type:'PLANNER_RESPONSE',source:'MODEL',status:'DONE',model:'claude-test',created_at},{type:'GENERIC',status:'ERROR',error:'permission check failed for command "python3 PRIVATE"',created_at}]
fs.writeFileSync(${JSON.stringify(join(logs, 'transcript.jsonl'))},rows.map(r=>JSON.stringify(r)).join('\\n'))
console.log(JSON.stringify({event:'init',init:{model:'initial'}}))
console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'',conversation_id:'${session}',denied_actions:['PRIVATE']}}))
`,
    { mode: 0o700 },
  )
  process.env.HOME = process.env.PATH = home
  const store = new Meetings(join(home, 'rooms'), runClient)
  const id = store.create('隔离测试', home)
  const saved = new Promise<void>((resolve) => {
    store.onChange = () => {
      if (!store.view(id).busy) resolve()
    }
  })
  store.send(id, '只读测试', 'antigravity')
  await saved
  const room = new Meetings(join(home, 'rooms'), runClient).view(id)
  assert.equal(room.messages.length, 2)
  const failure = room.messages[1]
  assert.equal(failure.state, 'error')
  assert.deepEqual(failure.reportedModel, { source: 'turn', id: 'claude-test' })
  assert.match(failure.text, /权限/)
  assert.doesNotMatch(JSON.stringify(room), /PRIVATE|initial/)
})
