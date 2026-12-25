import type { IncomingMessage } from 'node:http'
import { receiveFiles, deleteUploads } from './attachments.ts'
import { checkProject } from './projects.ts'
import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, isAbsolute } from 'node:path'
import {
  maxAgents,
  accountAgent,
  canAdopt,
  outputTime,
  selectedModel,
  defaultAgents,
  defaultPermissions,
  samePermissions,
  type Agent,
  type Integrator,
  type ConsensusDepth,
  type Attachment,
  type AgentId,
  type Member,
  type ModelChoices,
  type Message,
  type Room,
  type RoomInfo,
  type Target,
} from '../src/types.ts'
import { buildPrompt, type MemberSession } from './context.ts'
import { createConsensus, participants, runConsensus, stopConsensus } from './consensus.ts'
import { knownModels } from './models.ts'
import { senderId, targetBusy } from '../src/identity.ts'
import { ClientFailure, type Runner } from './clients.ts'
import { reconcileAgyLabels } from './agy-model.ts'

import { field, InputError, parseImport, parseBrief, importKey } from './briefs.ts'
export { InputError } from './briefs.ts'

type Stored = Room & {
  importKey?: string
  sessions: Partial<Record<AgentId, MemberSession>>
}

function projectPath(value: unknown, home?: string) {
  if (home) checkProject(home, value)
  if (typeof value === 'string' && isAbsolute(value)) {
    try {
      const path = realpathSync(value)
      if (statSync(path).isDirectory() && path !== '/') return path
    } catch {
      /* invalid directory */
    }
  }
  throw new InputError('请选择存在且可访问的本地项目文件夹。')
}

export class Meetings {
  private dir: string
  private run: Runner
  private rooms = new Map<string, Stored>()
  private pending = new Map<string, AbortController>()
  // A reply from A must not invalidate an in-flight invitation to B from another tab.
  private changedAt = new WeakMap<Agent, number>()
  onChange: (importedId?: string) => void = () => {}

  readonly home?: string
  constructor(dir: string, run: Runner, home?: string) {
    this.home = home
    this.dir = dir
    this.run = home
      ? async (request) => {
          checkProject(home, request.project)
          return run(request)
        }
      : run
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const file of readdirSync(dir).filter((s) => /^[0-9a-f-]{36}\.json$/.test(s))) {
      const room: Stored = JSON.parse(readFileSync(join(dir, file), 'utf8'))
      if (room.id + '.json' !== file) throw Error('会议文件 ID 不匹配')
      room.agents ??= defaultAgents(room.models)
      if (home) room.agents = room.agents.map(accountAgent)
      delete room.models
      reconcileAgyLabels(room.messages, room.sessions.antigravity?.id)
      // v0.20 recorded adoption as a host note. Keep that history intact.
      const reports = new Map(room.messages.filter(canAdopt).map((m) => [m.id, m.consensus]))
      for (const m of room.messages) {
        if (
          m.from === 'host' &&
          m.target === 'note' &&
          m.quote &&
          m.text === '采纳这份共识报告中的候选方案。'
        ) {
          const report = reports.get(m.quote)
          if (report) report.adoptedAt ??= m.time
        }
      }
      this.rooms.set(room.id, room)
      if (room.busy) {
        for (const msg of room.messages) {
          if (msg.state !== 'waiting' || msg.from === 'host') continue
          msg.state = 'stopped'
          if (msg.from === 'consensus') stopConsensus(msg.consensus!)
          else delete room.sessions[msg.agentId ?? msg.from]
        }
        this.save(room)
      }
    }
  }

  private save(room: Stored, change: Agent[] | 'import' = room.agents) {
    const before = room.updated
    room.busy = room.messages.some((m) => m.state === 'waiting')
    room.updated = Math.max(Date.now(), room.updated + 1)
    const file = join(this.dir, room.id + '.json')
    writeFileSync(file + '.tmp', JSON.stringify(room), { mode: 0o600, flush: true })
    renameSync(file + '.tmp', file)
    for (const agent of room.agents) {
      if (change === 'import' || change.includes(agent)) this.changedAt.set(agent, room.updated)
      else if (!this.changedAt.has(agent)) this.changedAt.set(agent, before)
    }
    this.onChange(change === 'import' ? room.id : undefined)
  }
  private get(id: string) {
    const room = this.rooms.get(id)
    if (!room) throw new InputError('会议不存在或已被删除。')
    return room
  }
  list(): RoomInfo[] {
    return Array.from(
      this.rooms.values(),
      ({ messages, sessions, models, agents, integrator, brief, importKey, ...info }) => ({
        draft: !!brief && !brief.confirmedAt,
        ...info,
        count: messages.length,
      }),
    ).sort((a, b) => b.updated - a.updated)
  }
  view(id: string): Room {
    const { sessions, importKey, ...room } = this.get(id)
    const models: ModelChoices = {}
    for (const a of room.agents) if (a.id === a.harness && a.model) models[a.harness] = a.model
    return { ...room, models, draft: !!room.brief && !room.brief.confirmedAt, count: room.messages.length }
  }
  adopt(id: string, message: string) {
    this.updateOutput(id, message, 'adopt')
  }
  saveOutput(id: string, message: string) {
    this.updateOutput(id, message, 'save')
  }
  removeOutput(id: string, message: string, savedAt: number) {
    this.updateOutput(id, message, 'remove', savedAt)
  }
  private updateOutput(id: string, message: string, action: 'save' | 'adopt' | 'remove', expected?: number) {
    const room = this.get(id)
    const reply = room.messages.find((m) => m.id === message)
    const before = room.updated
    const previous = reply?.savedAt
    const now = Math.max(Date.now(), before + 1)
    if (action === 'adopt') {
      if (!reply || !canAdopt(reply)) throw new InputError('请选择本场会议中可采纳的共识报告。')
      if (reply.consensus.adoptedAt) return
      reply.consensus.adoptedAt = now
      reply.savedAt = now
    } else if (action === 'remove') {
      if (!reply || !expected || outputTime(reply) !== expected)
        throw new InputError('产出物已变更或已删除，请重新确认。')
      if (reply.consensus?.adoptedAt) reply.savedAt = 0
      else delete reply.savedAt
    } else {
      if (!reply || reply.from === 'host' || reply.state !== 'done' || !reply.text.trim())
        throw new InputError('请选择本场会议中已完成的回复。')
      if (outputTime(reply)) return
      reply.savedAt = now
    }
    try {
      this.save(room, [])
    } catch (error) {
      if (action === 'adopt') delete reply.consensus!.adoptedAt
      reply.savedAt = previous
      room.updated = before
      throw error
    }
  }
  create(
    title: string,
    project: string,
    models: ModelChoices = {},
    agents = defaultAgents(models),
    integrator?: Integrator,
  ) {
    return this.add(title, project, agents, { integrator })
  }
  importDraft(input: unknown) {
    const data = parseImport(input)
    data.project = projectPath(data.project, this.home)
    const key = importKey(data)
    const existing = Array.from(this.rooms.values()).find((r) => r.importKey === key)
    if (existing) {
      if (!existing.brief?.confirmedAt) this.onChange(existing.id)
      return { id: existing.id, reused: true, confirmed: !!existing.brief?.confirmedAt }
    }
    const { threadId, sections, opening } = data
    const id = this.add(data.title, data.project, defaultAgents(), {
      importKey: key,
      brief: { sections, opening, threadId, version: 1, importedAt: Date.now() },
    })
    return { id, reused: false, confirmed: false }
  }
  updateBrief(id: string, version: number, sections: unknown, opening: unknown, confirm: boolean) {
    const room = this.get(id)
    const brief = room.brief
    if (!brief || brief.version !== version) throw new InputError('简报已更新，请重新打开后再编辑。')
    if (room.busy) throw new InputError('请等待本轮回答结束。')
    if (typeof confirm !== 'boolean' || (brief.confirmedAt && !confirm))
      throw new InputError('已确认的简报不能退回草稿。')
    const data = parseBrief(sections, opening)
    if (confirm && projectPath(room.project, this.home) !== room.project)
      throw new InputError('请重新检查项目目录。')
    room.brief = { ...brief, ...data, version: version + 1, confirmedAt: confirm ? Date.now() : undefined }
    this.save(room)
  }
  private add(
    title: string,
    project: string,
    agents: Agent[],
    extra?: Pick<Stored, 'brief' | 'importKey' | 'integrator'>,
  ) {
    if (agents.length > maxAgents) throw new InputError('每场会议最多 3 位 Agent。')
    const room: Stored = {
      ...extra,
      id: randomUUID(),
      title: field(title, 60),
      project: projectPath(project, this.home),
      sessions: {},
      agents: this.home ? agents.map(accountAgent) : agents.map((a) => ({ ...a })),
      messages: [],
      updated: Date.now(),
      busy: false,
      count: 0,
    }
    this.rooms.set(room.id, room)
    this.save(room, extra?.brief ? 'import' : undefined)
    return room.id
  }
  setAgents(id: string, agents: Agent[], updated: number, integrator?: Integrator) {
    const room = this.get(id)
    if (room.busy) throw new InputError('请等待本轮结束后再修改成员。')
    if (room.updated !== updated) throw new InputError('会议已更新，请重新打开成员管理。')
    if (this.home) agents = agents.map(accountAgent)
    if (agents.length > maxAgents || new Set(agents.map((a) => a.id)).size !== agents.length)
      throw new InputError('最多添加 3 位独立成员。')
    for (const agent of agents) {
      const old = room.agents.find((a) => a.id === agent.id)
      if (old && old.harness !== agent.harness) throw new InputError('成员的 Harness 不可直接更改。')
      if (!old && room.messages.some((m) => senderId(m) === agent.id))
        throw new InputError('请使用新的成员标识。')
    }
    // A resumed CLI may retain old tool grants. Rebuild only the affected member from public history.
    for (const a of room.agents) {
      const next = agents.find((kept) => kept.id === a.id)
      if (!next || !samePermissions(a.permissions, next.permissions)) delete room.sessions[a.id]
    }
    if (integrator) room.integrator = integrator
    room.agents = agents.map((a) => ({ ...a }))
    this.save(room)
  }
  selectModel(id: string, member: Member, model: string) {
    const room = this.get(id)
    if (!room.agents.some((a) => a.id === member)) throw new InputError('成员已移除。')
    this.setAgents(
      id,
      room.agents.map((a) => (a.id === member && a.model !== model ? { ...a, model, effort: undefined } : a)),
      room.updated,
    )
  }
  edit(id: string, title: string, project: string) {
    const room = this.get(id)
    if (project !== room.project) {
      if (room.messages.length || room.brief?.confirmedAt)
        throw new InputError('已开始的会议不能更换项目，请新建会议。')
      room.project = projectPath(project, this.home)
    }
    room.title = field(title, 60)
    this.save(room)
  }
  remove(id: string, updated?: number) {
    const room = this.get(id)
    if (room.busy) throw new InputError('请先停止正在进行的回答。')
    if (updated !== undefined && updated !== room.updated)
      throw new InputError('会议已变更，请重新确认删除。')
    deleteUploads(this.dir, id)
    unlinkSync(join(this.dir, id + '.json'))
    this.rooms.delete(id)
    this.onChange()
  }
  attach(id: string, req: IncomingMessage) {
    const room = this.get(id)
    if (room.brief && !room.brief.confirmedAt) throw new InputError('请先确认简报。')
    const project = room.project
    if (this.home) checkProject(this.home, project)
    return receiveFiles(
      req,
      this.dir,
      id,
      project,
      (files, text, quote) => {
        if (this.get(id).project !== project) throw new InputError('会议项目已更改，请重新选择文件。')
        return this.send(id, text, 'note', quote, undefined, files)
      },
      this.home,
    )
  }
  send(
    id: string,
    text: string,
    target: Target,
    quote?: string,
    updated?: number,
    attachments?: Attachment[],
    review = false,
    participantIds?: unknown,
    depth: ConsensusDepth = 'standard',
  ) {
    const room = this.get(id)
    if (room.brief && !room.brief.confirmedAt) throw new InputError('请先确认简报，再开始发言。')
    if (attachments?.length && target !== 'note') throw new InputError('附件只能以仅发言模式发送。')
    const all = target === 'everyone' || (target === 'both' && room.agents.length === 2)
    const consensus = target === 'consensus'
    const invited = consensus
      ? participants(room.agents, participantIds)
      : room.agents.filter((a) => all || a.id === target)
    if (target !== 'note' && !invited.length) throw new InputError('请先添加或重新选择发言人。')
    if (updated !== undefined && target !== 'note') {
      const earliest = all || consensus ? room.updated : (this.changedAt.get(invited[0]) ?? room.updated)
      if (!Number.isSafeInteger(updated) || updated < earliest || updated > room.updated)
        throw new InputError('会议已更新，请核对成员后重试。')
    }
    const pending = room.busy ? room.messages.filter((m) => m.state === 'waiting') : []
    if (consensus && invited.some((a) => targetBusy(a.id, pending)))
      throw new InputError('参与共识的成员正在回答，请重新选择。')
    if (targetBusy(target, pending))
      throw new InputError(
        all ? '请等待或停止上一轮回答，再邀请全员。' : '该成员正在回答，请点名其他成员或仅发言。',
      )
    const deferred = pending.map((m) => m.id)
    const cited =
      quote === undefined ? undefined : room.messages.find((m) => m.id === quote && m.state === 'done')
    if (quote !== undefined && !cited) throw new InputError('引用的消息不可用。')
    if (
      typeof review !== 'boolean' ||
      (review &&
        (!cited ||
          cited.from === 'host' ||
          all ||
          consensus ||
          target === 'note' ||
          senderId(cited) === target))
    )
      throw new InputError('请引用另一位成员已完成的回答并单独点名评价者。')
    if (target !== 'note' && projectPath(room.project, this.home) !== room.project)
      throw new InputError('项目路径已发生变化。')
    const round = randomUUID()
    const host: Message = {
      id: round,
      round,
      text:
        attachments?.length && !text.trim()
          ? attachments.length === 1
            ? attachments[0].name
            : '分享了 ' + attachments.length + ' 个文件'
          : field(text, 12000),
      attachments,
      time: Date.now(),
      state: 'done',
      from: 'host',
      target,
      quote,
      review: review || undefined,
    }
    // Freeze the public transcript before either client starts. Notes added mid-turn wait for the next invitation.
    const discussion = consensus ? createConsensus(room, invited, depth) : undefined
    const history = room.messages.slice()
    room.messages.push(host)
    const options = knownModels()
    const chosen = (a: Agent) => a.model || options[a.harness].find((x) => x.default)?.id
    const report: Message | undefined = consensus
      ? {
          id: randomUUID(),
          from: 'consensus',
          round,
          text: '',
          time: host.time,
          state: 'waiting',
          consensus: discussion,
        }
      : undefined
    if (report) room.messages.push(report)
    const jobs = (consensus ? [] : invited).map((agent) => {
      const same = room.agents.filter((a) => a.harness === agent.harness && chosen(a) === chosen(agent))
      const msg: Message = {
        id: randomUUID(),
        round,
        text: '',
        time: Date.now(),
        from: agent.harness,
        agentId: agent.id,
        ordinal: same.length > 1 ? same.indexOf(agent) + 1 : undefined,
        requestedModel: agent.model,
        requestedEffort: agent.effort,
        state: 'waiting',
      }
      room.messages.push(msg)
      const controller = new AbortController()
      this.pending.set(msg.id, controller)
      return { agent, msg, controller, replyNumber: room.messages.length }
    })
    const { busy, updated: before } = room
    try {
      this.save(room, target === 'note' ? room.agents : invited)
    } catch (error) {
      room.messages.length = history.length
      room.busy = busy
      room.updated = before
      for (const { msg } of jobs) this.pending.delete(msg.id)
      throw error
    }
    if (report) {
      const controller = new AbortController()
      this.pending.set(report.id, controller)
      void runConsensus(this.run, room, history, host, invited, report, controller.signal, () =>
        this.save(room, invited),
      )
        .then(
          (text) => {
            if (controller.signal.aborted) return
            report.state = 'done'
            report.text = text
          },
          (error) => {
            if (controller.signal.aborted) return
            controller.abort()
            stopConsensus(report.consensus!)
            report.state = 'error'
            report.consensus!.outcome = '结论不完整'
            report.text = error instanceof Error ? error.message : '讨论失败。'
          },
        )
        .finally(() => {
          this.pending.delete(report.id)
          if (report.state !== 'stopped') {
            report.time = Date.now()
            this.save(room, invited)
          }
        })
      return round
    }
    for (const { agent, msg, controller, replyNumber } of jobs) {
      const saved = room.sessions[agent.id]
      // A resumed Codex thread can inherit the last explicit effort. Restore the model default on reset.
      const effort =
        agent.effort ?? (saved?.effort ? selectedModel(options.codex, agent.model)?.defaultEffort : undefined)
      const reset = (saved?.pinned && !msg.requestedModel) || (saved?.effort && !effort)
      const prev = reset ? undefined : saved
      const { prompt, files, context } = buildPrompt(
        agent,
        history,
        prev,
        host,
        room.agents,
        replyNumber,
        room.brief,
      )
      const request = {
        member: agent.harness,
        permissions: agent.permissions ?? defaultPermissions,
        model: msg.requestedModel || undefined,
        effort,
        project: room.project,
        session: prev?.id,
        prompt,
        files,
        signal: controller.signal,
      }
      void this.run(request)
        .then(
          (result) => {
            if (controller.signal.aborted) return
            msg.text = result.text
            msg.reportedModel = result.reportedModel
            msg.state = 'done'
            room.sessions[agent.id] = {
              id: result.session,
              cursor: history.length + 1,
              context,
              deferred: deferred.length ? deferred : undefined,
              pinned: !!msg.requestedModel,
              effort: msg.requestedEffort,
              briefVersion: room.brief?.version,
            }
          },
          (err) => {
            if (controller.signal.aborted) return
            if (err instanceof ClientFailure) msg.reportedModel = err.reportedModel
            msg.state = 'error'
            msg.text = err instanceof Error ? err.message : '回答失败，请重新点名。'
            delete room.sessions[agent.id]
          },
        )
        .finally(() => {
          this.pending.delete(msg.id)
          if (!controller.signal.aborted) {
            const model = msg.reportedModel?.id || msg.requestedModel
            msg.modelName = options[agent.harness].find((o) => o.id === model)?.name
            msg.time = Date.now()
            this.save(room, [agent])
          }
        })
    }
    return round
  }
  stop(id: string, message?: string) {
    const room = this.get(id)
    const stopped = new Set<AgentId>()
    for (const msg of room.messages) {
      if (msg.state !== 'waiting' || msg.from === 'host' || (message && msg.id !== message)) continue
      this.pending.get(msg.id)?.abort()
      this.pending.delete(msg.id)
      if (msg.from === 'consensus') {
        stopConsensus(msg.consensus!)
        for (const participant of msg.consensus!.participants) stopped.add(participant)
      } else {
        stopped.add(msg.agentId ?? msg.from)
        delete room.sessions[msg.agentId ?? msg.from]
      }
      msg.state = 'stopped'
    }
    this.save(
      room,
      room.agents.filter((a) => stopped.has(a.id)),
    )
  }
  shutdown() {
    for (const room of this.rooms.values()) if (room.busy) this.stop(room.id)
  }
}
