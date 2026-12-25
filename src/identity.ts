import {
  selectedModel,
  type Agent,
  type Integrator,
  type Message,
  type ModelCatalog,
  type Quotas,
  type Target,
} from './types.ts'

export const senderId = (m: Message) => m.agentId ?? m.from
export function targetBusy(target: Target, pending: Message[]) {
  if (target === 'note') return false
  if (target === 'everyone' || target === 'both') return pending.length > 0
  if (target === 'consensus') return pending.some((m) => m.consensus)
  return pending.some((m) => senderId(m) === target || m.consensus?.participants.includes(target))
}
export function agentName(agent: Integrator, catalog: ModelCatalog) {
  const option = selectedModel(catalog[agent.harness], agent.model)
  return option?.name || agent.model || '默认模型'
}
export function quotaGroup(agent: Agent, catalog: ModelCatalog) {
  if (agent.harness === 'codex') return 'codex'
  const model = agent.model || selectedModel(catalog.antigravity, '')?.id || ''
  if (/^(gemini|orchestrator)-/i.test(model)) return 'gemini'
  if (/^(claude|gpt)-/i.test(model)) return 'thirdParty'
}

export function compactQuota(agent: Agent, catalog: ModelCatalog, quotas?: Quotas) {
  const group = quotaGroup(agent, catalog)
  const weekly = agent.harness === 'codex'
  const window = group && quotas?.[group]?.find((w) => w.minutes === (weekly ? 10080 : 300))
  return { period: weekly ? '周' : '5小时', window }
}

export function agentSuffix(agent: Agent, agents: Agent[], catalog: ModelCatalog) {
  const name = agentName(agent, catalog)
  const same = agents.filter((a) => agentName(a, catalog) === name)
  return same.length > 1 ? ' · ' + (same.findIndex((a) => a.id === agent.id) + 1) : ''
}
export function agentTitle(agent: Agent, agents: Agent[], catalog: ModelCatalog) {
  return agentName(agent, catalog) + agentSuffix(agent, agents, catalog)
}

export function speakerName(m: Message, catalog?: ModelCatalog, agents?: Agent[]) {
  if (m.from === 'host') return '我'
  if (m.from === 'consensus') return '共识报告'
  const reliable = !(m.from === 'antigravity' && m.reportedModel?.source === 'session')
  const model = (reliable && m.reportedModel?.id) || m.requestedModel
  const active = agents?.find((a) => a.id === senderId(m))
  if (!model && m.state === 'waiting' && active && agents && catalog)
    return agentTitle(active, agents, catalog)
  if (!model) return '模型未核实'
  const label = m.modelName || catalog?.[m.from].find((opt) => opt.id === model)?.name || model
  return m.ordinal ? label + ' · ' + m.ordinal : label
}

export function invitation(message: Message, replies: Message[], catalog: ModelCatalog, agents: Agent[]) {
  if (message.target === 'note') return '仅发言'
  if (message.target === 'consensus') return '达成共识'
  if (message.review && replies[0]) return '请 ' + speakerName(replies[0], catalog, agents) + ' 评价'
  if (replies.length > 1) return '邀请 ' + replies.length + ' 位回答'
  return replies[0] ? '邀请 ' + speakerName(replies[0], catalog, agents) : '已点名'
}

export function targetFor(value: Target | undefined, agents: Agent[]): Target {
  if (!agents.length || value === 'note') return 'note'
  if (value === 'consensus') return agents.length >= 2 ? value : 'note'
  if (!value || value === 'everyone' || value === 'both')
    return agents.length === 1 ? agents[0].id : 'everyone'
  // Never silently broaden a removed member's invitation to the whole room.
  return agents.some((a) => a.id === value) ? value : 'note'
}
export function targetLabel(target: Target, agents: Agent[], catalog: ModelCatalog) {
  if (target === 'note') return '仅发言'
  if (target === 'consensus') return '达成共识'
  if (target === 'everyone' || target === 'both') return '全员回答'
  const agent = agents.find((a) => a.id === target)
  return agent ? agentTitle(agent, agents, catalog) : '已移除'
}
