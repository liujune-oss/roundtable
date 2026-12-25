import { useEffect, useState } from 'react'
import { Check, Download, Handshake, MessagesSquare, Square } from 'lucide-react'
import { canAdopt, consensusFilename, consensusPlans, stances, type Message, type Consensus } from './types'
import { ModelAvatar } from './agents'
import './consensus.css'

export function ReportBody({ c, render }: { c: Consensus; render: (text: string) => React.ReactNode }) {
  const plan = consensusPlans[c.depth]
  const candidate = c.stages[plan.stages.length - 2]?.[0]
  const votes = c.stages[plan.stages.length - 1] ?? []
  return (
    candidate && (
      <>
        <div className="consensus-counts">
          {stances.map((s) => {
            const count = votes.filter((v) => v.stance === s).length
            return count > 0 ? (
              <span key={s}>
                {count} 位{s}
              </span>
            ) : null
          })}
        </div>
        <h4>候选方案</h4>
        {render(candidate.text)}
        <h4>
          最终表态 · {votes.filter((v) => v.stance).length} / {c.participants.length}
        </h4>
        {c.stages[0].map((seat, i) => {
          const ballot = votes.find((v) => v.agentId === seat.agentId)
          const name = ballot?.name ?? seat.name
          return (
            <div className="consensus-vote" key={seat.agentId}>
              <ModelAvatar name={name} />
              <span>
                席位 {i + 1} · {name}
              </span>
              <b data-stance={ballot?.stance}>{ballot?.stance ?? '未计票'}</b>
              <p>
                {ballot?.stance
                  ? ballot.text
                  : ballot
                    ? '表态失败或格式无法确认，详见讨论过程。'
                    : '未完成前序阶段。'}
              </p>
            </div>
          )
        })}
      </>
    )
  )
}

export function ReportDownload({
  message,
  question,
  author,
  label = '下载',
}: {
  message: Message
  question: string
  author?: string
  label?: string
}) {
  const [url, setUrl] = useState('')
  const c = message.consensus
  const kind = c ? '共识报告' : '成员回复'
  const byline = c ? consensusPlans[c.depth].name + ' · ' + c.participants.length + ' 位成员' : author
  useEffect(() => {
    const text = ['# ' + kind, question, byline, message.text].join('\n\n')
    const href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
    setUrl(href)
    return () => URL.revokeObjectURL(href)
  }, [message.text, question, kind, byline])
  return (
    <a
      className="report-download"
      href={url || undefined}
      download={c ? consensusFilename(question, message.time) : kind + '-' + message.id.slice(0, 8) + '.md'}
      title="下载 Markdown 文件"
    >
      <Download size={14} />
      {label}
    </a>
  )
}

export function ConsensusCard({
  message,
  question,
  stop,
  continueDiscussion,
  adopt,
  actions,
  render,
}: {
  message: Message
  question: string
  stop: () => void
  continueDiscussion: () => void
  adopt: () => Promise<void>
  actions: React.ReactNode
  render: (text: string) => React.ReactNode
}) {
  const c = message.consensus!
  const plan = consensusPlans[c.depth]
  const running = message.state === 'waiting'
  const done = message.state === 'done'
  const [now, setNow] = useState(Date.now)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  const seconds = Math.max(0, Math.floor(((running ? now : message.time) - c.started) / 1000))
  const stage = c.stages.length - 1
  const rows = c.stages[stage] ?? []
  const status = running ? '正在形成共识' : message.state === 'stopped' ? '讨论已停止' : c.outcome
  const adopted = !!c.adoptedAt
  return (
    <section className="consensus-card" aria-label="共识讨论">
      <div className="consensus-heading">
        <Handshake size={20} />
        <strong>{status}</strong>
        <span>
          {plan.name} · {c.participants.length} 人
        </span>
        {message.state !== 'stopped' && (
          <time>
            {Math.floor(seconds / 60)} 分 {seconds % 60} 秒
          </time>
        )}
      </div>
      <div className="consensus-meta">独立整合 · {c.integrator}　不参与表态</div>
      {running && (
        <>
          <div className="phase-track" aria-hidden="true">
            {plan.stages.map((s, i) => (
              <i key={s} className={i <= stage ? 'started' : ''} />
            ))}
          </div>
          <div className="consensus-current" role="status">
            {stage + 1} / {plan.stages.length}　{plan.stages[stage]}　
            {rows.filter((r) => r.state !== 'waiting').length} / {rows.length}
            <button onClick={stop}>
              <Square size={12} />
              停止讨论
            </button>
          </div>
          <div className="consensus-tasks">
            {rows.map((row) => (
              <span key={row.agentId ?? 'editor'} className={row.state === 'error' ? 'failure' : ''}>
                {row.state === 'waiting' ? (
                  <span className="pulse" />
                ) : row.state === 'done' ? (
                  <Check size={14} />
                ) : (
                  '失败 · '
                )}
                {row.name}
              </span>
            ))}
          </div>
        </>
      )}
      {message.state === 'error' && <p className="failure">{message.text}</p>}
      {done && <ReportBody c={c} render={render} />}
      <details className="consensus-history">
        <summary>查看讨论过程 · {c.stages.length} 个阶段</summary>
        {c.stages.map((step, i) => (
          <section key={i}>
            <h4>
              {i + 1}　{plan.stages[i]}
            </h4>
            {step.map((row) => (
              <details key={row.agentId ?? 'editor'}>
                <summary>
                  {row.agentId ? '席位 ' + (c.participants.indexOf(row.agentId) + 1) : '独立整合'} ·{' '}
                  {row.name}　
                  {row.stance ??
                    { waiting: '思考中', stopped: '已停止', error: '失败', done: '已完成' }[row.state]}
                </summary>
                {row.state === 'error' ? <p className="failure">{row.text}</p> : row.text && render(row.text)}
              </details>
            ))}
          </section>
        ))}
      </details>
      {!running && (
        <footer className="actions">
          {canAdopt(message) && (
            <button
              disabled={saving || adopted}
              title={adopted ? '已采纳此结论' : '保存至产出物，不发送消息'}
              onClick={async () => {
                setSaving(true)
                try {
                  await adopt()
                } finally {
                  setSaving(false)
                }
              }}
            >
              <Check />
              {adopted ? '已采纳' : '采纳结论'}
            </button>
          )}
          <button onClick={continueDiscussion}>
            <MessagesSquare />
            {done ? '继续讨论' : '重新讨论'}
          </button>
          {done && (
            <>
              {actions}
              <ReportDownload message={message} question={question} label="导出 Markdown" />
            </>
          )}
        </footer>
      )}
    </section>
  )
}
