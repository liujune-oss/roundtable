import test from 'node:test'
import assert from 'node:assert/strict'
import { agyList, modelId, codexOption } from '../server/models.ts'
import { modelLabel, type Message } from '../src/types.ts'

test('解析 agy 模型列表并匹配本机设置，保留不同推理档位', () => {
  const models = agyList(
    'Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\r\ngemini-4-neon-low\tGemini Neon (Low)\n--invalid\tIgnore',
    'Gemini 4 Neon (High)',
  )
  assert.deepEqual(models, [
    { id: 'gemini-4-neon-high', name: 'Gemini Neon (High)', default: true },
    { id: 'gemini-4-neon-low', name: 'Gemini Neon (Low)', default: false },
  ])
  assert.equal(modelId('--extra-option'), undefined)
  assert.equal(modelId('gpt-6.1-terra'), 'gpt-6.1-terra')
})

test('模型来源可区分，旧消息不回填当前模型', () => {
  const m: Message = { from: 'codex', text: '示例', id: 'a', round: 'round', time: 1, state: 'done' }
  assert.equal(modelLabel(m), '')
  m.requestedModel = 'choice'
  assert.equal(modelLabel(m), '指定 choice')
  m.reportedModel = { id: 'returned', source: 'session' }
  assert.equal(modelLabel(m), '会话 returned（指定 choice）')
  m.reportedModel = { id: 'choice', source: 'cli' }
  assert.equal(modelLabel(m), 'choice')
})

test('Codex 档位来自模型列表，默认值必须可选，兼容未提供档位的客户端', () => {
  const model = {
    model: 'gpt-x',
    displayName: 'GPT X',
    isDefault: true,
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: ['low', 'xhigh', 'persistent', 'bad"value'].map((reasoningEffort) => ({
      reasoningEffort,
    })),
  }
  assert.deepEqual(codexOption(model), {
    id: 'gpt-x',
    name: 'GPT X',
    default: true,
    efforts: ['low', 'xhigh', 'persistent'],
    defaultEffort: 'low',
  })
  assert.equal(codexOption({ ...model, hidden: true }), undefined)
  assert.equal(codexOption({ ...model, defaultReasoningEffort: 'high' })?.defaultEffort, undefined)
  assert.deepEqual(codexOption({ id: 'legacy' }), { id: 'legacy', name: 'legacy', default: false })
})
