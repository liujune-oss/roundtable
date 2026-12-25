import { ConsensusCard } from './consensus'
import { copyText } from './clipboard'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AtSign,
  BookmarkPlus,
  Check,
  ChevronDown,
  CircleStop,
  Copy,
  CornerUpLeft,
  FileText,
  Lightbulb,
  Handshake,
  MessageCircle,
  MessagesSquare,
  ScanSearch,
  X,
} from 'lucide-react'
import { AttachmentCards, quotePreview } from './attachments'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  type AgentId,
  modelHint,
  outputTime,
  type ModelCatalog,
  type ModelOption,
  type Message,
  type Room,
  type Target,
} from './types'

import { ModelAvatar, effortLabel } from './agents'
import { speakerName, agentTitle, invitation, senderId, targetBusy } from './identity'

export function HostAvatar() {
  return (
    <span className="avatar host" aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none">
        <circle cx="16" cy="12" r="5" fill="#805330" />
        <path d="M7 26a9 8 0 0 1 18 0" fill="#805330" />
      </svg>
    </span>
  )
}

export function TargetIcon({ target, name }: { target: Target; name: string }) {
  if (target === 'both' || target === 'everyone') return <MessagesSquare size={16} />
  if (target === 'consensus') return <Handshake size={16} />
  if (target === 'note') return <MessageCircle size={16} />
  return <ModelAvatar name={name} />
}

export function Dialog({
  title,
  close,
  className,
  children,
}: {
  title: string
  close: () => void
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    el.querySelector('input')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      className={className}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      aria-label={title}
    >
      <div className="modal">
        <div className="modal-title">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

export function Welcome({ fill }: { fill: (text: string) => void }) {
  return (
    <div className="welcome">
      <img src="/meeting.svg" alt="" width="320" height="164" />
      <h1>今天想讨论什么？</h1>
      <p>由你主持，成员只在被点名时回答。</p>
      <div className="ideas">
        <button onClick={() => fill('请帮我梳理以下需求，找出需要优先确认的问题。\n')}>
          <Lightbulb color="#d88916" />
          梳理需求
        </button>
        <button onClick={() => fill('请评审下面的方案，分别指出优点、风险和改进建议。\n')}>
          <FileText color="#7663e7" />
          评审方案
        </button>
        <button onClick={() => fill('请只读分析当前项目的代码，重点关注以下问题。\n')}>
          <ScanSearch color="#288d91" />
          分析代码
        </button>
      </div>
    </div>
  )
}

export function renderMarkdown(text: string) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) =>
            href?.match(/^https?:\/\//) ? (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ alt }) => <span>{alt}</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}

function MessageActions({
  message,
  save,
  toast,
}: {
  message: Message
  save: () => Promise<void>
  toast: (text: string) => void
}) {
  const [saving, setSaving] = useState(false)
  const saved = !!outputTime(message)
  return (
    <span className="copy-save">
      <button
        onClick={() =>
          copyText([message.text, ...(message.attachments ?? []).map((f) => f.path)].join('\n')).then(
            () => toast(message.consensus ? '已复制报告' : '已复制'),
            () => toast('未能访问剪贴板'),
          )
        }
      >
        <Copy />
        {message.consensus ? '复制报告' : '复制'}
      </button>
      {message.from !== 'host' && (
        <button
          disabled={saving || saved}
          onClick={() => {
            setSaving(true)
            void save().finally(() => setSaving(false))
          }}
        >
          {saved ? <Check /> : <BookmarkPlus />}
          {saved ? '已保存为产出物' : '保存为产出物'}
        </button>
      )}
    </span>
  )
}

export function Thread({
  room,
  pending,
  discuss,
  saveOutput,
  catalog,
  quote,
  stop,
  toast,
}: {
  room: Room
  pending: Message[]
  discuss: (m: Message) => void
  saveOutput: (m: Message, action: 'output' | 'adopt') => Promise<void>
  catalog: ModelCatalog
  quote: (msg: Message, next?: AgentId) => void
  stop: (message: string) => void
  toast: (text: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const nearEnd = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (!el || !nearEnd.current) return
    const last = room.messages.at(-1)
    if (last?.consensus && last.state === 'done') {
      document.getElementById('m-' + last.id)?.scrollIntoView({ block: 'start' })
    } else el.scrollTop = el.scrollHeight
  }, [room.messages.length, room.updated])
  const messages = new Map(room.messages.map((msg) => [msg.id, msg]))
  const rounds = Map.groupBy(
    room.messages.filter((m) => m.from !== 'host'),
    (m) => m.round,
  )
  return (
    <div
      className="scroll"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100
      }}
    >
      <div className="thread" role="log">
        {room.messages.map((m, i) => {
          const name = speakerName(m, catalog, room.agents)
          const prev = m.quote && messages.get(m.quote)
          const author = senderId(m)
          const time = new Date(m.time)
          const day = time.toLocaleDateString('zh-CN')
          const actions = <MessageActions message={m} save={() => saveOutput(m, 'output')} toast={toast} />
          return (
            <div key={m.id}>
              {(!i || day !== new Date(room.messages[i - 1].time).toLocaleDateString('zh-CN')) && (
                <div className="date">{day}</div>
              )}
              {m.consensus ? (
                <div id={'m-' + m.id}>
                  <ConsensusCard
                    message={m}
                    question={messages.get(m.round)?.text ?? ''}
                    stop={() => stop(m.id)}
                    continueDiscussion={() => discuss(m)}
                    adopt={() => saveOutput(m, 'adopt')}
                    actions={actions}
                    render={renderMarkdown}
                  />
                </div>
              ) : (
                <article id={'m-' + m.id} className={'post ' + m.from}>
                  {m.from === 'host' ? <HostAvatar /> : <ModelAvatar name={name} />}
                  <div className="post-body">
                    <header>
                      <strong title={m.from === 'host' ? undefined : modelHint(m)}>{name}</strong>
                      {m.requestedEffort && (
                        <span className="badge" title="本轮指定的思考深度">
                          {effortLabel(m.requestedEffort)}
                        </span>
                      )}
                      {m.target && (
                        <span className="badge">
                          {invitation(m, rounds.get(m.round) ?? [], catalog, room.agents)}
                        </span>
                      )}
                      <time>
                        {time.toLocaleTimeString('zh-CN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          hour12: false,
                        })}
                      </time>
                    </header>
                    {prev && (
                      <button
                        className="quoted"
                        onClick={() =>
                          document
                            .getElementById('m-' + prev.id)
                            ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
                        }
                      >
                        {speakerName(prev, catalog, room.agents)}　{quotePreview(prev)}
                      </button>
                    )}
                    {m.state === 'done' && (
                      <>
                        {m.from === 'host' ? (
                          <>
                            <div className="plain">{m.text}</div>
                            {m.attachments?.length ? (
                              <AttachmentCards items={m.attachments} toast={toast} />
                            ) : null}
                          </>
                        ) : (
                          renderMarkdown(m.text)
                        )}
                        <footer className="actions">
                          <button onClick={() => quote(m)}>
                            <CornerUpLeft />
                            引用
                          </button>
                          {m.from !== 'host' &&
                            room.agents
                              .filter((a) => a.id !== author)
                              .map((agent) => (
                                <button
                                  key={agent.id}
                                  disabled={targetBusy(agent.id, pending)}
                                  onClick={() => quote(m, agent.id)}
                                >
                                  <AtSign />请 {agentTitle(agent, room.agents, catalog)} 评价
                                </button>
                              ))}
                          {actions}
                        </footer>
                      </>
                    )}
                    {m.state === 'waiting' && (
                      <div className="waiting">
                        <span className="pulse" />
                        正在思考
                        <button onClick={() => stop(m.id)}>
                          <CircleStop size={15} />
                          停止
                        </button>
                      </div>
                    )}
                    {m.state === 'error' && <div className="failure">{m.text}</div>}
                    {m.state === 'stopped' && <div className="muted">已停止回答</div>}
                    {(m.state === 'stopped' || m.state === 'error') &&
                      room.agents.some((a) => a.id === author) && (
                        <button
                          className="retry"
                          disabled={targetBusy(author as AgentId, pending)}
                          onClick={() => quote(messages.get(m.round)!, author as AgentId)}
                        >
                          重新点名
                        </button>
                      )}
                  </div>
                </article>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ModelPicker({
  allowDefault,
  label,
  value,
  options,
  loading,
  disabled,
  onChange,
}: {
  allowDefault: boolean
  label: string
  value: string
  options: ModelOption[]
  loading: boolean
  disabled: boolean
  onChange: (model: string) => void
}) {
  const preferred = options.find((m) => m.default)
  const current = options.find((m) => m.id === value)
  const fallback = preferred
    ? '默认 · ' + preferred.name
    : loading
      ? '正在获取模型…'
      : options.length
        ? 'CLI 默认'
        : 'CLI 默认 · 列表不可用'
  return (
    <div className="model-picker">
      <select
        aria-label={label + ' 模型'}
        value={value}
        disabled={disabled || (loading && !options.length)}
        title={current?.id || value || (preferred ? 'CLI 默认参考 · ' + preferred.id : fallback)}
        onChange={(e) => onChange(e.target.value)}
      >
        {allowDefault && <option value="">{fallback}</option>}
        {value && !current && (
          <option value={value}>
            {value}
            {!loading && '（未列出）'}
          </option>
        )}
        {options.map((m) => (
          <option key={m.id} value={m.id} title={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <ChevronDown />
    </div>
  )
}
