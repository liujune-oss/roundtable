import { createHash } from 'node:crypto'
import { briefKeys, briefFields, type Sections } from '../src/types.ts'

export class InputError extends Error {}

export function field(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new InputError('内容不能为空，最多可输入 ' + max + ' 个字符。')
  return value.trim()
}

function fields(value: unknown, allowed: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw new InputError('仅接受结构化的简报字段，不接受对话原文或附加配置。')
  return value as Record<string, unknown>
}

export function parseBrief(sections: unknown, opening: unknown) {
  const values = fields(sections, briefKeys)
  const normalized = {} as Sections
  for (const key of briefKeys) {
    const text = values[key] ?? ''
    if (typeof text !== 'string' || text.length > 4000)
      throw new InputError(briefFields[key] + ' 应为不超过 4000 字的文本。')
    normalized[key] = text.trim()
  }
  if (!normalized.goal || !normalized.background) throw new InputError('请填写会议目标和讨论背景。')
  if (Object.values(normalized).join('').length > 16000) throw new InputError('请把简报精简到 16000 字以内。')
  return { sections: normalized, opening: field(opening, 3000) }
}

export function parseImport(input: unknown) {
  const { title, project, threadId, sections, opening } = fields(input, [
    'title',
    'project',
    'threadId',
    'sections',
    'opening',
  ])
  if (typeof threadId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(threadId))
    throw new InputError('缺少有效的 Codex 来源会话 ID。')
  return {
    title: field(title, 60),
    project: field(project, 4096),
    threadId: threadId.toLowerCase(),
    ...parseBrief(sections, opening),
  }
}

export function importKey(value: ReturnType<typeof parseImport>) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
