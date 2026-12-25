import { useState } from 'react'
import { CornerUpLeft, FileText, Files, Trash2 } from 'lucide-react'
import { consensusPlans, outputTime, type Message, type ModelCatalog } from './types'
import { speakerName } from './identity'
import { Dialog, renderMarkdown } from './ui'
import { ReportBody, ReportDownload } from './consensus'
import './outputs.css'

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function OutputDrawer({
  outputs,
  catalog,
  messages,
  close,
  quote,
  remove,
}: {
  outputs: Message[]
  catalog: ModelCatalog
  messages: Message[]
  close: () => void
  quote: (message: Message) => void
  remove: (message: Message) => Promise<void>
}) {
  const [selected, setSelected] = useState<string>()
  const [target, setTarget] = useState<Message>()
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const questions = new Map(messages.filter((m) => m.from === 'host').map((m) => [m.id, m.text]))
  const ordered = outputs.toSorted((a, b) => outputTime(b) - outputTime(a))
  const detail = outputs.find((m) => m.id === selected)
  const kind = (m: Message) => (m.consensus ? '共识报告' : '成员回复')
  const question = (m: Message) => questions.get(m.round) || kind(m)
  async function confirmRemoval() {
    if (!target || removing) return
    setRemoving(true)
    try {
      await remove(target)
      setSelected(undefined)
      setTarget(undefined)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setRemoving(false)
    }
  }
  function actions(m: Message) {
    return (
      <div className="output-actions">
        <ReportDownload message={m} question={question(m)} author={speakerName(m, catalog)} />
        <button onClick={() => quote(m)}>
          <CornerUpLeft size={14} />
          引用
        </button>
        <button
          className="danger"
          aria-haspopup="dialog"
          onClick={() => {
            setError('')
            setTarget(m)
          }}
        >
          <Trash2 size={14} />
          删除
        </button>
      </div>
    )
  }
  return (
    <>
      <Dialog title="产出物" className="outputs-drawer" close={close}>
        {ordered.length === 0 ? (
          <div className="output-empty">
            <Files size={32} />
            <h3>暂无产出物</h3>
            <p>在回复下点击「保存为产出物」，或在共识报告中点击「采纳结论」。</p>
          </div>
        ) : (
          <ul>
            {ordered.map((m) => {
              const c = m.consensus
              const time = outputTime(m)
              return (
                <li key={m.id}>
                  <div className="output-meta">
                    <FileText size={16} /> {kind(m)}
                    <time dateTime={new Date(time).toISOString()}>
                      {dateFormat.format(time)} {c?.adoptedAt === time ? '采纳' : '保存'}
                    </time>
                  </div>
                  <h3 title={question(m)}>{question(m)}</h3>
                  {c ? (
                    <p>
                      {c.outcome} · {consensusPlans[c.depth].name} · {c.participants.length} 位成员
                    </p>
                  ) : (
                    <p>{speakerName(m, catalog)}</p>
                  )}
                  <footer>
                    <button
                      className="output-detail"
                      onClick={() => setSelected(m.id)}
                      aria-haspopup="dialog"
                    >
                      详情
                    </button>
                    {actions(m)}
                  </footer>
                </li>
              )
            })}
          </ul>
        )}
      </Dialog>
      {detail && (
        <Dialog className="output-dialog" title={kind(detail)} close={() => setSelected(undefined)}>
          <h3>{question(detail)}</h3>
          <div className="consensus-meta">
            {detail.consensus ? (
              <>
                {detail.consensus.outcome} · {consensusPlans[detail.consensus.depth].name} · 独立整合{' '}
                {detail.consensus.integrator}
              </>
            ) : (
              speakerName(detail, catalog)
            )}
          </div>
          {detail.consensus ? (
            <ReportBody c={detail.consensus} render={renderMarkdown} />
          ) : (
            renderMarkdown(detail.text)
          )}
          <footer>{actions(detail)}</footer>
        </Dialog>
      )}
      {target && (
        <Dialog title="删除产出物" close={() => setTarget(undefined)}>
          <div className="delete-info">
            <strong>{question(target)}</strong>
            <p>{speakerName(target, catalog)}</p>
            <p>仅从产出物列表移除。原聊天记录、引用和采纳状态都会保留，可从原消息再次保存。</p>
          </div>
          {error && (
            <p role="alert" className="failure">
              {error}
            </p>
          )}
          <footer>
            <button className="outline" disabled={removing} onClick={() => setTarget(undefined)}>
              取消
            </button>
            <button className="remove" disabled={removing} onClick={confirmRemoval}>
              确认删除
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}
