import { copyText } from './clipboard'
import { useState } from 'react'
import { ArrowRight, Check, ChevronRight, Clipboard, FileText, LockKeyhole, Pencil } from 'lucide-react'
import { briefFields, briefKeys, type Brief } from './types'
import { Dialog } from './ui'
import './brief.css'

function Source({ brief }: { brief: Brief }) {
  const [copied, setCopied] = useState(false)
  const [visible, setVisible] = useState(false)
  return (
    <div className="brief-source">
      <span>来自 Codex 私聊</span>
      <span>·</span>
      <time>
        {new Date(brief.importedAt).toLocaleString('zh-CN', {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })}
      </time>
      <button onClick={() => setVisible(!visible)} aria-expanded={visible}>
        来源 ID <ChevronRight size={13} />
      </button>
      {visible && (
        <div>
          <code>{brief.threadId}</code>
          <button
            aria-label="复制来源会话 ID"
            onClick={() =>
              copyText(brief.threadId).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? <Check /> : <Clipboard />}
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      )}
    </div>
  )
}

function Detail({ brief }: { brief: Brief }) {
  return (
    <div className="brief-body">
      <Source brief={brief} />
      {briefKeys.map(
        (k) =>
          brief.sections[k] && (
            <section key={k} className={k === 'goal' ? 'brief-goal' : ''}>
              <h3>{briefFields[k]}</h3>
              <div>{brief.sections[k]}</div>
            </section>
          ),
      )}
      {!brief.confirmedAt && (
        <section className="brief-opening">
          <h3>开场问题</h3>
          <div>{brief.opening}</div>
        </section>
      )}
    </div>
  )
}

export function BriefPanel({
  brief,
  project,
  busy,
  save,
}: {
  brief: Brief
  project: string
  busy: boolean
  save: (value: Brief, confirm: boolean) => Promise<void>
}) {
  const [editing, setEditing] = useState<Brief>()
  const [expanded, setExpanded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  function edit() {
    setError('')
    setEditing(brief)
  }
  async function submit(value: Brief, confirm: boolean) {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await save(value, confirm)
      setEditing(undefined)
      setExpanded(false)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const editButton = (
    <button className="outline" onClick={edit} disabled={busy || saving}>
      <Pencil />
      编辑简报
    </button>
  )
  const warning = error && (
    <div className="failure" role="alert">
      {error}
    </div>
  )
  return (
    <>
      {!brief.confirmedAt ? (
        <>
          <div className="review-scroll">
            <div className="brief-page">
              <header>
                <span>
                  <FileText />
                </span>
                <h2>会议简报</h2>
                <small>待确认</small>
              </header>
              <Detail brief={brief} />
            </div>
          </div>
          <div className="review-actions">
            <div>
              <section>
                <span title={project}>
                  <LockKeyhole size={14} />
                  仅保存在本机 · {project.split('/').at(-1)}
                </span>
                <small>确认后可修改开场问题，点击发送才会邀请 AI。</small>
                {!editing && warning}
              </section>
              {editButton}
              <button className="primary" disabled={saving || busy} onClick={() => submit(brief, true)}>
                确认简报
                <ArrowRight />
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="pinned">
          <button onClick={() => setExpanded(true)}>
            <FileText />
            会议简报<span>{brief.sections.goal}</span>
            <ChevronRight />
          </button>
        </div>
      )}
      {expanded && !editing && (
        <Dialog title="会议简报" close={() => setExpanded(false)}>
          <Detail brief={brief} />
          <footer>
            {editButton}
            <button className="primary" onClick={() => setExpanded(false)}>
              返回会议
            </button>
          </footer>
        </Dialog>
      )}
      {editing && (
        <Dialog
          title="编辑简报"
          close={() => {
            setEditing(undefined)
            setError('')
          }}
        >
          <form
            className="brief-edit"
            onSubmit={(e) => {
              e.preventDefault()
              void submit(editing, !!editing.confirmedAt)
            }}
          >
            <p>
              {editing.confirmedAt
                ? '确认更新后，成员将在下次被点名时收到修订内容。'
                : '请检查事实、建议和假设，移除不希望共享的内容。'}
            </p>
            {briefKeys.map((k) => (
              <label key={k}>
                {briefFields[k]}
                <textarea
                  required={k === 'goal' || k === 'background'}
                  rows={k === 'goal' ? 2 : 3}
                  maxLength={4000}
                  value={editing.sections[k]}
                  onChange={(e) =>
                    setEditing({ ...editing, sections: { ...editing.sections, [k]: e.target.value } })
                  }
                />
              </label>
            ))}
            {!editing.confirmedAt && (
              <label>
                开场问题
                <textarea
                  required
                  rows={3}
                  maxLength={3000}
                  value={editing.opening}
                  onChange={(e) => setEditing({ ...editing, opening: e.target.value })}
                />
              </label>
            )}
            <footer>
              {warning}
              <button
                className="outline"
                type="button"
                disabled={saving}
                onClick={() => {
                  setEditing(undefined)
                  setError('')
                }}
              >
                取消
              </button>
              <button className="primary" disabled={busy || saving}>
                {editing.confirmedAt ? '确认更新' : '保存草稿'}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  )
}
