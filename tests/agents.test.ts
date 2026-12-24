import assert from 'node:assert/strict'
import test from 'node:test'
import { validateAgents } from '../server/agents.ts'
import { agentTitle, speakerName, invitation, targetFor, targetLabel } from '../src/identity.ts'
import { compatibleEffort, defaultAgents, type Agent, type ModelCatalog, type Message } from '../src/types.ts'

const third: Agent = {
  id: 'agent-22222222-1234-4000-8000-111111111111',
  harness: 'antigravity',
  model: 'gemini-fast',
}
const original = defaultAgents()
const catalog: ModelCatalog = {
  codex: [
    {
      id: 'gpt-test',
      name: 'GPT Test',
      default: true,
      efforts: ['low', 'high', 'persistent'],
      defaultEffort: 'low',
    },
    { id: 'gpt-other', name: 'Other', default: false, efforts: ['high'] },
  ],
  antigravity: [
    { id: 'claude-x', name: 'Claude X', default: true },
    { id: 'gemini-fast', name: 'Gemini Fast', default: false },
  ],
}
const check = (roster: unknown) => validateAgents(roster, original, async () => catalog)

test('新增校验 Harness、对应模型和唯一 ID，禁止超过 3 位', async () => {
  assert.deepEqual(await check([...original, third]), [...original, third])
  for (const invalid of [
    { ...third, harness: 'invalid' },
    { ...third, model: '' },
    { ...third, model: 'gpt-test' },
    { ...third, id: '__proto__' },
    { ...third, model: '--invalid' },
    null,
  ])
    await assert.rejects(check([...original, invalid]))
  await assert.rejects(check([...original, third, third]), /最多/)
  await assert.rejects(check([third, third]), /重复/)
  await assert.rejects(check([{ ...original[0], harness: 'antigravity', model: 'claude-x' }]), /Harness/)
  assert.deepEqual(await check([]), [])
})
test('历史发言、主持人邀请和重名区分使用模型名称，删除后不会转为群发', () => {
  const roster = [...original, third]
  const host: Message = {
    id: '1',
    text: '',
    round: '1',
    state: 'done',
    from: 'host',
    time: 0,
    target: third.id,
  }
  const msg: Message = {
    id: '2',
    text: '',
    round: '1',
    state: 'done',
    from: third.harness,
    time: 1,
    agentId: third.id,
    reportedModel: { source: 'turn', id: third.model },
    requestedModel: 'previous',
  }
  assert.equal(speakerName(msg, catalog, original), 'Gemini Fast')
  assert.equal(invitation(host, [msg], catalog, original), '邀请 Gemini Fast')
  assert.equal(targetFor(third.id, original), 'note')
  assert.equal(targetFor('everyone', []), 'note')
  assert.equal(targetFor('everyone', [third]), third.id)
  assert.equal(targetLabel(third.id, roster, catalog), 'Gemini Fast')
  const same = { ...third, model: 'claude-x' }
  assert.equal(agentTitle(same, [...original, same], catalog), 'Claude X · 2')
  assert.equal(speakerName({ ...msg, ordinal: 2 }, catalog, original), 'Gemini Fast · 2')
  assert.equal(
    speakerName({ ...msg, modelName: 'Gemini Fast' }, { codex: [], antigravity: [] }),
    'Gemini Fast',
  )
})

test('GPT 预置和新增成员的思考深度分别校验，拒绝跨模型和非法输入', async () => {
  const first = { ...original[0], effort: 'low' }
  const extra = { ...third, harness: 'codex', model: 'gpt-test', effort: 'persistent' }
  assert.deepEqual(await check([first, extra]), [first, extra])
  for (const effort of [true, 42, null, '', 'unknown', 'high"', '--model'])
    await assert.rejects(check([{ ...first, effort }]), /思考深度/)
  await assert.rejects(check([{ ...third, effort: 'high' }]), /思考深度/)
  await assert.rejects(
    validateAgents([{ ...first, model: 'gpt-other' }], [first], async () => catalog),
    /思考深度/,
  )
  assert.equal(compatibleEffort(catalog.codex, 'gpt-other', 'persistent'), undefined)
  assert.equal(compatibleEffort(catalog.codex, 'gpt-other', 'high'), 'high')
  assert.equal(compatibleEffort(catalog.codex, '', 'low'), 'low')
  assert.deepEqual(await validateAgents(original, [first, original[1]], async () => catalog), original)
})

test('成员权限按字段校验，旧客户端提交模型不丢失已有权限', async () => {
  const permissions = { write: false, web: false, shell: true, obsidian: 'read' as const }
  const a = { ...original[0], permissions }
  assert.deepEqual(await check([a]), [a])
  assert.deepEqual(await validateAgents([{ ...original[0], model: 'gpt-test' }], [a], async () => catalog), [
    { ...a, model: 'gpt-test' },
  ])
  for (const invalid of [
    null,
    [],
    false,
    {},
    { ...permissions, write: 'false' },
    { ...permissions, web: 1 },
    { ...permissions, shell: null },
    { ...permissions, obsidian: 'delete' },
    { ...permissions, admin: true },
  ]) {
    await assert.rejects(check([{ ...a, permissions: invalid }]), /权限/)
  }
})
