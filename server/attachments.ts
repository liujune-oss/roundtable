import busboy from 'busboy'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, createWriteStream, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { attachmentLimit, uploadLimit, type Attachment } from '../src/types.ts'
import { inside } from './projects.ts'
import { InputError } from './briefs.ts'

function roomFolder(dir: string, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new InputError('会议 ID 无效。')
  return resolve(dir, 'attachments', id)
}

export function deleteUploads(dir: string, id: string) {
  rmSync(roomFolder(dir, id), { recursive: true, force: true })
}

export function localFile(value: string, project: string, home?: string): Attachment {
  const input = value.trim().replace(/^(['"])(.*)\1$/, '$2')
  if (!input || /[\x00-\x1f*]/.test(input)) throw new InputError('请填写有效的本机文件路径。')
  try {
    const full = input.startsWith('file://')
      ? fileURLToPath(input)
      : input.startsWith('~/')
        ? join(homedir(), input.slice(2))
        : resolve(project, input)
    if (home && !inside(home, full)) throw Error()
    const path = realpathSync(full)
    if (home && !inside(home, path)) throw Error()
    const stat = statSync(path)
    if (!stat.isFile() || /[\x00-\x1f*]/.test(path)) throw Error()
    accessSync(path, constants.R_OK)
    return { name: basename(path), path, size: stat.size, source: 'local' }
  } catch {
    if (home) throw new InputError('请选择自己账号目录内的可读文件。')
    throw new InputError('找不到可读文件「' + basename(input) + '」，请检查路径。文件夹不能作为附件。')
  }
}

export function readable(path: string) {
  try {
    if (realpathSync(path) !== path || !statSync(path).isFile()) return false
    accessSync(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

// The client supplies file bytes or a path, never a destination or an invitation.
export async function receiveFiles(
  req: IncomingMessage,
  dir: string,
  id: string,
  project: string,
  commit: (files: Attachment[], text: string, quote?: string) => string,
  home?: string,
) {
  const batch = join(roomFolder(dir, id), randomUUID())
  if (!req.headers['content-type']?.startsWith('multipart/form-data;'))
    throw new InputError('请选择要发送的文件。')
  let parser
  try {
    parser = busboy({
      headers: req.headers,
      defParamCharset: 'utf8',
      preservePath: true,
      limits: {
        files: attachmentLimit,
        fields: attachmentLimit + 2,
        fieldSize: 65536,
        fileSize: uploadLimit + 1,
      },
    })
  } catch {
    throw new InputError('文件上传请求无效。')
  }
  const files: Attachment[] = []
  const tasks: Promise<void>[] = []
  let text = '',
    quote: string | undefined,
    error: Error | undefined
  const reject = (message: string) => {
    error ??= new InputError(message)
  }
  const full = () => {
    reject('每次最多添加 ' + attachmentLimit + ' 个文件。')
  }
  parser.on('filesLimit', full)
  parser.on('fieldsLimit', full)
  parser.on('field', (key, value, info) => {
    if (error) return
    if (info.valueTruncated) return reject('内容过长。')
    if (key === 'text') text = value
    else if (key === 'quote') quote = value
    else if (key === 'path') {
      if (files.length >= attachmentLimit) return full()
      try {
        files.push(localFile(value, project, home))
      } catch (e) {
        error = e as Error
      }
    } else reject('附件只能以仅发言模式发送。')
  })
  parser.on('file', (key, stream, info) => {
    // A cancelled upload also errors on file streams we only drain after a failed validation.
    stream.on('error', () => reject('上传中断，请重试。'))
    const name = info.filename?.normalize('NFC') ?? ''
    if (
      key !== 'file' ||
      !name ||
      name === '.' ||
      name === '..' ||
      /[\\/\x00-\x1f*]/.test(name) ||
      Buffer.byteLength(name) > 255
    )
      reject('文件名无效，请重命名后再上传。')
    if (files.length >= attachmentLimit) full()
    if (error) {
      stream.resume()
      return
    }
    try {
      const folder = join(batch, randomUUID())
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const file: Attachment = { name, path: join(realpathSync(folder), name), size: 0, source: 'upload' }
      files.push(file)
      const out = createWriteStream(file.path, { flags: 'wx', mode: 0o600 })
      stream.on('limit', () => reject('每个上传文件不能超过 1 GiB。'))
      tasks.push(
        pipeline(stream, out)
          .then(() => {
            file.size = out.bytesWritten
            if (file.size > uploadLimit) reject('每个上传文件不能超过 1 GiB。')
          })
          .catch(() => {
            reject('文件写入失败，请检查磁盘空间或重试。')
            parser.destroy()
          }),
      )
    } catch {
      reject('无法创建本地附件，请检查存储目录。')
      stream.resume()
    }
  })
  try {
    await pipeline(req, parser).catch(() => reject('上传中断，请重试。'))
    await Promise.all(tasks)
    if (error) throw error
    if (!files.length) throw new InputError('请添加至少一个文件。')
    return commit(files, text, quote)
  } catch (e) {
    await Promise.allSettled(tasks)
    rmSync(batch, { recursive: true, force: true })
    throw e
  }
}
