import { copyText } from './clipboard'
import { useState } from 'react'
import { FileText, Link2, Copy, X } from 'lucide-react'
import type { Attachment, Message } from './types'
import './attachments.css'

export type PendingFile = File | string
export function shortName(value: PendingFile) {
  return typeof value === 'string' ? value.split('/').at(-1) || value : value.name
}
export function quotePreview(message: Message) {
  const names = message.attachments?.map((item) => item.name).join('、')
  return names && names !== message.text ? message.text + ' · ' + names : message.text
}
function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

export function PathForm({
  add,
  close,
  limited,
}: {
  limited: boolean
  add: (files: string[]) => boolean
  close: () => void
}) {
  const [paths, setPaths] = useState('')
  const list = paths
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  return (
    <form
      className="path-entry"
      onSubmit={(e) => {
        e.preventDefault()
        if (list.length && add(list)) close()
      }}
    >
      <label>
        本地文件路径
        <textarea
          autoFocus
          rows={4}
          placeholder={
            limited
              ? '每行一个项目相对路径，例如 docs/需求.md'
              : '每行一个文件，例如\n~/Documents/项目说明.pdf\ndocs/需求.md'
          }
          value={paths}
          onChange={(e) => setPaths(e.target.value)}
        />
      </label>
      <p>
        {limited
          ? '只能引用自己账号目录内的文件，建议填写项目相对路径。'
          : '支持主机绝对路径、~/ 和项目相对路径。'}
        其他设备上的文件请用「上传文件」。
      </p>
      <footer>
        <button type="button" className="outline" onClick={close}>
          取消
        </button>
        <button className="primary" disabled={!list.length}>
          添加到发言
        </button>
      </footer>
    </form>
  )
}

export function PendingFiles({
  files,
  remove,
  sending,
}: {
  files: PendingFile[]
  remove: (index: number) => void
  sending: boolean
}) {
  return (
    <div className="queued-files">
      {files.map((file, i) => (
        <div key={i} className="file-chip" title={typeof file === 'string' ? file : file.name}>
          {typeof file === 'string' ? <Link2 /> : <FileText />}
          <span>{shortName(file)}</span>
          <small>{typeof file === 'string' ? '本地路径' : size(file.size)}</small>
          <button disabled={sending} aria-label={'移除附件 ' + shortName(file)} onClick={() => remove(i)}>
            <X />
          </button>
        </div>
      ))}
    </div>
  )
}

export function AttachmentCards({ items, toast }: { items: Attachment[]; toast: (message: string) => void }) {
  return (
    <div className="attachment-cards">
      {items.map((item, i) => (
        <div className="file-card" key={i}>
          <span className="file-icon">{item.source === 'upload' ? <FileText /> : <Link2 />}</span>
          <div>
            <strong>{item.name}</strong>
            <small>
              {item.source === 'upload' ? '本地副本' : '路径引用'} · {size(item.size)}
            </small>
            <details>
              <summary>查看路径</summary>
              <code>{item.path}</code>
            </details>
          </div>
          <button
            title="复制本地路径"
            aria-label={'复制路径 ' + item.name}
            onClick={() =>
              copyText(item.path).then(
                () => toast('已复制本地路径'),
                () => toast('复制失败，可展开路径手动复制'),
              )
            }
          >
            <Copy />
            复制路径
          </button>
        </div>
      ))}
    </div>
  )
}
