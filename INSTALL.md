# 在新 Mac 上安装 Roundtable

如果只想继续参加原来的会议，保留原 Mac 上的圆桌服务，用新电脑的浏览器访问它即可。以下步骤用于让新 Mac 独立运行圆桌，会使用新 Mac 的账号、文件和会议记录。当前桌面启动器依赖 macOS，Windows 或 Linux 可作为浏览器客户端。

## 发给新电脑上的 Agent

> 请在这台 Mac 上安装 https://github.com/liujune-oss/roundtable 。先检查私有仓库访问权限，克隆到 ~/project/roundtable 或复用已有仓库。阅读 AGENTS.md 和 INSTALL.md。检查已有环境，只补缺失的依赖，配置 Codex、Antigravity 和配套 Skill，生成桌面应用，启动并按文档验收。需要登录、管理员授权或选择笔记库时由我操作。保留现有配置，不迁移旧数据，不调整路由器，不发送模型测试消息。最后列出已通过、待授权和未验证项，以及访问地址。

Agent 需要能在新 Mac 上执行本地命令。仓库为私有，能打开 GitHub 网页的账号与终端使用的账号可能不同。登录和验证码请在官方界面完成，不要把凭据交给 Agent。

## 1. 取得仓库

已有本地副本时先核对 `git remote -v` 和 `git status -sb`，保留未提交改动。新安装时使用有仓库读取权限的账号。已有可用的 Git 凭据可直接用 `git clone`。使用 GitHub CLI 时，先运行 `gh auth status`，仅在未登录时执行 `gh auth login --web`。[GitHub CLI 登录](https://cli.github.com/manual/gh_auth_login) · [克隆说明](https://cli.github.com/manual/gh_repo_clone)

如果缺少 Git，可运行 `xcode-select --install` 并完成系统提示。已有 [Homebrew](https://brew.sh/) 时可用 `brew install gh` 补装 GitHub CLI。以下命令只用于目标目录尚不存在的情况。

```sh
mkdir -p "$HOME/project"
gh repo clone liujune-oss/roundtable "$HOME/project/roundtable"
cd "$HOME/project/roundtable"
```

如果提示找不到仓库，用 `gh repo view liujune-oss/roundtable` 确认当前账号的权限。不要创建同名空仓库。后续命令均在实际仓库根目录运行。

## 2. 按需准备运行环境

| 用途 | 检查 | 缺失时 |
| --- | --- | --- |
| 启动圆桌 | `node -v`、`npm -v` | 安装 [Node.js](https://nodejs.org/en/download) 24.13 或以上及 npm。已有 Homebrew 可用 `brew install node` |
| 邀请 Codex | `codex --version`、`codex login status` | `npm install -g @openai/codex`，然后 `codex login`。[Codex CLI](https://developers.openai.com/codex/cli/) |
| 邀请 Antigravity | `agy --version`、`agy login --status` | 按 [Google 官方 CLI 安装指南](https://antigravity.google/docs/getting-started/?tab=cli) 安装 `agy`，然后 `agy login` |
| Shell 搜索和 JSON 处理 | `rg --version`、`jq --version` | 有 Homebrew 时按需运行 `brew install ripgrep jq` |

已有可用版本就复用。两个 CLI 可分别安装，缺一个仍可使用另一位成员。没有 CLI 也可先验收页面和仅发言。遇到系统权限提示请让用户在本机处理。

**Obsidian 可选。** 新 Mac 没有安装时，直接跳过笔记库和 MCP 配置。成员仍可在权限允许的项目目录内读取普通文档，并按主持人明确要求创建和修改 Markdown、纯文本等文件。项目目录外的附件默认只读。

桌面启动器不会读取交互终端的全部配置。用下面的命令检查它能找到的程序，尤其是使用 nvm、fnm 或自定义 npm 路径时。

```sh
env PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  /bin/zsh -fc 'for tool in node npm codex agy rg jq; do command -v "$tool" || echo "未找到 $tool"; done; node -v'
```

若终端能找到命令而上面找不到，优先将相应可执行文件安装到启动器可见的位置，或在 `~/.local/bin` 为缺少的命令建立指向稳定路径的链接。不要覆盖已有命令。也可在环境正常的终端中用 `npm start` 前台运行。

## 3. 安装、测试和连接 Skill

首次安装在仓库根目录逐条执行。某一步失败先排查该步。保留锁文件，测试和构建需要开发依赖。

```sh
npm ci --include=dev
npm run check
npm test
npm run build
npm run install:skill
test -r "${CODEX_HOME:-$HOME/.codex}/skills/roundtable/SKILL.md"
```

最后两步用于从 Codex 转入简报。安装器把用户技能目录链接到仓库的 `skills/roundtable`，重复安装同一来源是安全的。若已有其他来源的同名技能或失效链接，用 `ls -ld "${CODEX_HOME:-$HOME/.codex}/skills/roundtable"` 核对目标，保留原文件并告知用户。移动仓库后需要重新核对链接。若当前 Codex 会话看不到技能，可重开会话再检查。

## 4. 启动与验收

**启动前确认网络可信。** 圆桌默认监听全部 IPv4 网卡，端口为 4317。任何能连到该端口的设备都拥有主持人权限，可访问会议、使用已登录的模型和操作本机文件。不要将服务转发到公网。

先检查 `lsof -nP -iTCP:4317 -sTCP:LISTEN`。端口空闲时执行以下命令生成并启动 `圆桌会议.app`。应用保留在仓库内，日后直接双击即可。

```sh
/bin/zsh ./启动圆桌.command --no-open
```

后台启动需要几秒钟。若端口已被占用，先核对进程工作目录及下方协议，避免误认旧副本或终止其他服务。无需同时运行 `npm start`。

```sh
curl --noproxy '*' -fsS http://127.0.0.1:4317/api/import-info
curl --noproxy '*' -fsS http://127.0.0.1:4317/api/health
```

- 第一条应包含 `roundtable-brief-v1`。打开 [本机圆桌](http://127.0.0.1:4317/) 检查「新建会议」「网络设置」和发言框。启动异常查看 `~/Library/Logs/Roundtable.log`。
- 第二条检查客户端登录状态。两个客户端都需要时，确认 `codex` 和 `antigravity` 都是 `online`，再点侧栏刷新检查模型列表。登录成功不能保证模型仍有额度。
- 自动化测试覆盖虚构简报导入、仅发言和模拟回答。未经用户明确授权，不要用真实会议或发起消耗额度的点名。报告实际通过的检查，区分登录检测和真实回答。

## 5. 可选配置和换机数据

- **Obsidian**　需用户选择笔记库、启动本机 MCP 服务，并在所用 CLI 配置名为 `obsidian` 的连接。用 `codex mcp list`、`agy mcp list` 核对，不把令牌写进仓库或报告。Codex 接入要求已启用的本机 Streamable HTTP 服务、Authorization 请求头及兼容工具。详见 [搜索与笔记](README.md#搜索与笔记)。暂时没有笔记库可跳过。
- **网络**　同一局域网可直接访问新 Mac 的 IPv4 地址和端口。跨网段映射需单独配置路由器，确认转发目标指向新 Mac，在左下角「网络设置」填写映射地址。不要照搬旧电脑的网络地址。
- **旧数据**　GitHub 不包含账号凭据、会议、附件和映射设置。若要迁移，先停止两端服务并备份双方的 `~/Library/Application Support/Roundtable/meetings`。目录内包含明文记录、上传副本和本机绝对路径。迁移前核对目标目录、项目及附件路径，避免覆盖新会议。文件引用原件、CLI 会话和笔记库需单独处理，不能保证原会话可续聊。
