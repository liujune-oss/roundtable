import { useState, useEffect, type ReactNode, type FormEvent } from 'react'
import { FolderPlus, LogOut, UserRound } from 'lucide-react'
import type { Account } from './types'
import { Dialog } from './ui'
import { api } from './api'
import './accounts.css'

export function AccountGate({ children }: { children: (a: Account) => ReactNode }) {
  const [account, setAccount] = useState<Account | null>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    api<Account | null>('session')
      .then(setAccount)
      .catch(() => setFailed(true))
  }, [])
  if (account) return children(account)
  return (
    <div className="login-page">
      <section className="modal login-box">
        <div className="brand">
          <img src="/mark.svg" width={32} alt="" />
          Roundtable
        </div>
        {failed ? (
          <button className="outline" onClick={() => location.reload()}>
            服务连接失败，重试
          </button>
        ) : account === null ? (
          <>
            <h2>登录圆桌</h2>
            <p>请使用主账号或同事账号登录。</p>
            <Credentials mode="login" />
          </>
        ) : (
          <p>正在连接圆桌…</p>
        )}
      </section>
    </div>
  )
}

function Credentials({
  mode,
  reset,
  done,
}: {
  mode: 'login' | 'setup' | 'accounts'
  reset?: string
  done?: (members: string[]) => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const login = mode === 'login'
  const action = login ? '登录' : mode === 'setup' ? '启用账号登录' : reset ? '重置密码' : '创建同事账号'
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const data = new FormData(e.currentTarget)
    const password = data.get('password')
    if (!login && password !== data.get('confirm')) return setError('两次输入的密码不一致。')
    setBusy(true)
    setError('')
    try {
      const result = await api<{ members: string[] }>(mode, {
        name: data.get('name'),
        password,
        reset: !!reset,
      })
      if (done) done(result.members)
      else location.reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit}>
      <label>
        {mode === 'setup' ? '主账号名称' : '账号'}
        <input
          name="name"
          autoComplete={login ? 'username' : 'off'}
          required
          maxLength={32}
          defaultValue={reset}
          readOnly={!!reset}
          placeholder={login ? '请输入账号' : '汉字、小写字母、数字、短横线或下划线'}
        />
      </label>
      <label>
        {reset ? '新密码' : '密码'}
        <input
          name="password"
          type="password"
          autoComplete={login ? 'current-password' : 'new-password'}
          required
          minLength={8}
          maxLength={128}
          placeholder={login ? '请输入密码' : '至少 8 个字符'}
        />
      </label>
      {!login && (
        <label>
          确认密码
          <input
            name="confirm"
            type="password"
            autoComplete="new-password"
            required
            maxLength={128}
            placeholder="再次输入密码"
          />
        </label>
      )}
      {error && (
        <p className="failure" role="alert">
          {error}
        </p>
      )}
      <footer>
        <button className="primary" disabled={busy}>
          {busy ? '请稍候…' : action}
        </button>
      </footer>
    </form>
  )
}

export function AccountSettings({ account, close }: { account: Account; close: () => void }) {
  const [members, setMembers] = useState(account.members ?? [])
  const [edit, setEdit] = useState<string>()
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (account.enabled && account.owner)
      api<Account>('session')
        .then((a) => setMembers(a.members ?? []))
        .catch(() => setNotice('获取账号列表失败。'))
  }, [account])
  async function logout() {
    try {
      history.replaceState(null, '', '/')
      await api('logout', {})
      location.reload()
    } catch {
      setNotice('退出失败，请重试。')
    }
  }
  const back = () => (edit === undefined ? close() : setEdit(undefined))
  return (
    <Dialog
      title={
        edit !== undefined
          ? edit
            ? '重置同事密码'
            : '创建同事账号'
          : !account.enabled
            ? '启用账号登录'
            : account.owner
              ? '账号管理'
              : '我的账号'
      }
      className="account-settings"
      close={back}
    >
      {!account.enabled ? (
        <>
          <p>
            当前为免登录模式。设置主账号后，所有设备都需要登录。已有会议和项目继续由主账号使用。启用会刷新已打开的页面，请先保留未发送的草稿。
          </p>
          {account.local ? (
            <Credentials mode="setup" />
          ) : (
            <p>请在运行圆桌的电脑上通过 127.0.0.1 打开「账号设置」。</p>
          )}
        </>
      ) : edit !== undefined ? (
        <>
          <p>
            {edit
              ? '重置后该账号需要重新登录。原有项目和会议都会保留。'
              : '同事只能在自己的目录中创建项目，各自的会议和附件分开保存。'}
          </p>
          <Credentials
            mode="accounts"
            reset={edit}
            done={(list) => {
              setMembers(list)
              setEdit(undefined)
              setNotice(edit ? '已重置密码' : '已创建同事账号')
            }}
          />
        </>
      ) : (
        <>
          <div className="account-row">
            <UserRound size={17} />
            <strong>{account.name}</strong>
            <small>{account.owner ? '主账号' : '同事账号'}</small>
            <button className="outline" onClick={logout}>
              <LogOut size={14} />
              退出登录
            </button>
          </div>
          {account.owner ? (
            <>
              <h4>同事账号 · {members.length}</h4>
              {members.map((name) => (
                <div className="account-row" key={name}>
                  <span>{name}</span>
                  <button onClick={() => setEdit(name)}>重置密码</button>
                </div>
              ))}
              <p>
                每个同事有独立的项目目录、会议和附件。所有账号共享本机客户端与模型额度，请只邀请可信同事。
              </p>
              <footer>
                <button className="primary" onClick={() => setEdit('')}>
                  创建同事账号
                </button>
              </footer>
            </>
          ) : (
            <>
              <h4>我的项目目录</h4>
              <p>{account.home}</p>
              <p>在「新建会议」中创建项目。Shell 和 Obsidian 已关闭，模型额度与其他账号共享。</p>
            </>
          )}
          {notice && <p role="status">{notice}</p>}
        </>
      )}
    </Dialog>
  )
}

export function NewProject({ home, select }: { home?: string; select: (path: string) => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function create() {
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      const { path } = await api<{ path: string }>('projects', { name: name.trim() })
      select(path)
      setName('')
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="new-project">
        <input
          value={name}
          aria-label="新项目名称"
          placeholder="新项目名称"
          maxLength={home ? 80 : 1024}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void create()
            }
          }}
        />
        <button type="button" className="outline" disabled={!name.trim() || busy} onClick={create}>
          <FolderPlus size={16} />
          新建项目
        </button>
      </div>
      <p>
        {home
          ? '新项目将创建在 ' + home + ' 下。'
          : '填写新文件夹名或完整路径后点击「新建项目」。已有目录可在上方直接选择。'}
      </p>
      {error && (
        <p className="failure" role="alert">
          {error}
        </p>
      )}
    </>
  )
}
