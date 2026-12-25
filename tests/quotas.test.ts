import test from 'node:test'
import assert from 'node:assert/strict'
import { agyQuota, codexQuota } from '../server/models.ts'
import { compactQuota, quotaGroup } from '../src/identity.ts'
import { defaultAgents } from '../src/types.ts'

test('折叠摘要只取 Codex 周额度和当前 Antigravity 模型组的 5 小时额度', () => {
  const [codex, agy] = defaultAgents()
  const catalog = { codex: [], antigravity: [] }
  const week = { minutes: 10080, remaining: 0 }
  const short = { minutes: 300, remaining: 91 }
  const quotas = { codex: [short, week], gemini: [week, short], thirdParty: [week] }
  assert.deepEqual(compactQuota(codex, catalog, quotas), { period: '周', window: week })
  assert.deepEqual(compactQuota({ ...agy, model: 'gemini-test' }, catalog, quotas), {
    period: '5小时', window: short,
  })
  assert.equal(compactQuota({ ...agy, model: 'claude-test' }, catalog, quotas).window, undefined)
  assert.equal(compactQuota(agy, catalog, quotas).window, undefined)
  assert.equal(compactQuota(codex, catalog, { codex: [short] }).window, undefined)
})

test('Codex 用已用百分比换算剩余，恢复时间从秒转成毫秒，省略账号数据', () => {
  const limits = {
    accountId: 'private',
    primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1800000000 },
    secondary: { usedPercent: 26, windowDurationMins: 300 },
  }
  assert.deepEqual(codexQuota(limits), [
    { minutes: 300, remaining: 74 },
    { minutes: 10080, remaining: 0, resetsAt: 1800000000000 },
  ])
  assert.deepEqual(codexQuota({ primary: null, secondary: { usedPercent: -1, windowDurationMins: 300 } }), [])
  assert.deepEqual(codexQuota(), [])
})

test('Antigravity 保留已耗尽的周额度，隐藏停用窗口，未知组和无效数值不回填', () => {
  const reset_time = '2027-01-10T13:30:00Z'
  const groups = [
    {
      buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time },
        { id: 'gemini-5h', window: '5h', remaining_fraction: 0.005, reset_time: 'invalid' },
      ],
    },
    {
      buckets: [
        { id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time },
        { id: '3p-5h', window: '5h', remaining_fraction: 1, disabled: true },
        { id: 'unknown-weekly', window: 'weekly', remaining_fraction: 1 },
        { id: '3p-daily', window: 'daily', remaining_fraction: 1.5 },
      ],
    },
  ]
  assert.deepEqual(agyQuota(JSON.stringify({ command: { data: { groups, email: 'private' } } })), {
    gemini: [
      { minutes: 300, remaining: 0.5 },
      { minutes: 10080, remaining: 75, resetsAt: Date.parse(reset_time) },
    ],
    thirdParty: [{ minutes: 10080, remaining: 0, resetsAt: Date.parse(reset_time) }],
  })
  assert.deepEqual(agyQuota('{}'), {})
})

test('按客户端和当前模型匹配共享额度，默认模型缺失时不猜分组', () => {
  const [codex, agy] = defaultAgents()
  const catalog = { codex: [], antigravity: [{ id: 'claude-opus', name: 'Claude', default: true }] }
  assert.equal(quotaGroup(codex, catalog), 'codex')
  assert.equal(quotaGroup(agy, catalog), 'thirdParty')
  for (const model of ['gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-pro-orchestrator'])
    assert.equal(quotaGroup({ ...agy, model }, catalog), 'gemini')
  assert.equal(quotaGroup({ ...agy, model: 'unknown' }, catalog), undefined)
  assert.equal(quotaGroup(agy, { codex: [], antigravity: [] }), undefined)
})
