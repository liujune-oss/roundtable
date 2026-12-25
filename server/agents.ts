import {
  members,
  maxAgents,
  selectedModel,
  type Agent,
  type Integrator,
  type ModelCatalog,
} from '../src/types.ts'
import { InputError } from './briefs.ts'
import { catalog, modelId } from './models.ts'

// Existing entries keep their stable IDs, including the two pre-v0.4 seats.
// Only preconfigured seats may follow a CLI default.
export async function validateAgents(
  input: unknown,
  previous: Agent[],
  lookup: () => Promise<ModelCatalog> = catalog,
): Promise<Agent[]> {
  if (!Array.isArray(input) || input.length > maxAgents) throw new InputError('每场会议最多 3 位 Agent。')
  const result: Agent[] = []
  for (const row of input) {
    if (!row || typeof row !== 'object') throw new InputError('成员格式错误。')
    const { id, harness, model, effort } = row
    if (!members.includes(harness)) throw new InputError('请选择 Codex 或 Antigravity。')
    const before = previous.find((a) => a.id === id)
    if (
      typeof id !== 'string' ||
      (!before && !/^agent-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) ||
      result.some((a) => a.id === id)
    )
      throw new InputError('成员标识无效或重复。')
    if (before && before.harness !== harness) throw new InputError('更换 Harness 需要创建新成员。')
    if (!modelId(model) && !(model === '' && id === harness)) throw new InputError('请为成员选择具体模型。')
    const agent: Agent = { id: id as Agent['id'], harness, model }
    if (effort !== undefined && (harness !== 'codex' || typeof effort !== 'string' || !effort))
      throw new InputError('思考深度无效。')
    const changed = before?.model !== model
    if ((model && changed) || (effort && (changed || before?.effort !== effort))) {
      const option = selectedModel((await lookup())[agent.harness], model)
      if (!option) throw new InputError('所选模型不在该 Harness 的列表中，请刷新后重选。')
      if (effort && !option.efforts?.includes(effort))
        throw new InputError('当前模型不支持该思考深度，请刷新后重选。')
    }
    // An older client editing the model must not silently grant more permissions.
    const policy = row.permissions === undefined ? before?.permissions : row.permissions
    if (policy !== undefined) {
      if (
        !policy ||
        typeof policy !== 'object' ||
        Array.isArray(policy) ||
        Object.keys(policy).length !== 4 ||
        typeof policy.write !== 'boolean' ||
        typeof policy.shell !== 'boolean' ||
        typeof policy.web !== 'boolean' ||
        !['off', 'read', 'write'].includes(policy.obsidian)
      )
        throw new InputError('成员权限无效，请重新选择。')
      agent.permissions = { ...policy }
    }
    if (effort) agent.effort = effort
    result.push(agent)
  }
  return result
}

// An integrator has a model choice, never a participant ID or tool grants.
export async function validateIntegrator(
  input: unknown,
  previous?: Integrator,
  lookup: () => Promise<ModelCatalog> = catalog,
) {
  if (input === undefined) return previous
  if (!input || typeof input !== 'object') throw new InputError('方案整合 Agent 设置无效。')
  const { harness, model, effort } = input as Integrator
  if (!members.includes(harness)) throw new InputError('请选择整合人使用的客户端。')
  const [validated] = await validateAgents(
    [{ id: harness, harness, model, effort }],
    [{ id: harness, harness, model: '', ...(previous?.harness === harness ? previous : {}) }],
    lookup,
  )
  return { harness: validated.harness, model: validated.model, effort: validated.effort }
}
