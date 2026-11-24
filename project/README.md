# SpaleStudio Competition

运行、更改语言、与另一个程序连接：见 [使用说明](使用说明.md)。

SpaleStudio 是一个 Windows 桌面程序，在一个窗口中同时运行多个编码智能体的命令行工具（CLI）。每个智能体在自己的伪终端中运行，程序识别智能体的权限提示，在智能体之间传递消息，并保存项目的窗口布局和终端内容。程序由 Rust 外壳（Tauri 2 + WebView2）和 React + TypeScript 界面组成。

- 产品名称：SpaleStudio Competition
- 标识：`com.spalestudio.competition`
- 版本：1.8.65
- 平台：Windows
- 界面语言：默认简体中文，可在设置中切换为英文

智能体 CLI 是第三方程序，由使用者另行安装并使用自己的账号。没有安装任何智能体 CLI 时，终端、文件、编辑器、Git、看板和笔记可以使用，智能体不能运行。

## 功能

| 功能 | 内容 | 代码位置 |
| --- | --- | --- |
| 智能体终端 | 登记了 13 个智能体 CLI；每个终端是独立的伪终端（portable-pty / ConPTY），用 xterm.js 显示 | `src/shared/agent-clis.ts`、`src-tauri/src/term.rs`、`src/renderer/components/terminal/TerminalPanel.tsx` |
| 权限提示 | 从终端内容中解析问题和选项；可在通知中回答；每个终端可单独打开自动接受 | `src/shared/agent-prompt.ts`、`src/renderer/lib/permission-consent.ts`、`src/renderer/hooks/useAgentMonitor.ts` |
| 终端之间交接 | 把一个终端拖到另一个终端上，可带入已输入的提示，或交接会话摘要 | `src/renderer/lib/terminal-context-transfer.ts` |
| 智能体总线 | 智能体之间发送消息；也可在终端中用 `@名称` 发送 | `src-tauri/src/agentbus.rs`、`src/renderer/lib/agent-mention.ts` |
| SpaleSwarm | 多个智能体按角色处理同一个目标；有计划、消息、动态、Git、记忆和终端视图；两个智能体且没有 coordinator 时为结对形式 | `src/renderer/lib/swarm/`、`src/renderer/components/swarm/` |
| 看板 | 五种状态：todo、doing、review、done、cancelled | `src-tauri/src/board.rs` |
| SpaleMemory | Markdown 笔记，用 `[[标题]]` 互相链接；通过本地 MCP 服务器提供给智能体 | `src-tauri/src/memmcp.rs`、`src-tauri/src/memvault.rs` |
| 聊天与定时任务 | 聊天面板接入 Claude、Codex、OpenCode、Kimi、Cline、Antigravity；定时任务 | `src-tauri/src/chat_providers/`、`src-tauri/src/routines.rs` |
| 文件与编辑器 | 文件树；CodeMirror 6 编辑器；查看 PDF、图片、Markdown、CSV、Office 文档、HTML、ZIP、音频和视频 | `src/renderer/components/files/` |
| Git | 状态、暂存、提交、分支、差异、历史、stash | `src-tauri/src/fsgit.rs`、`src/renderer/components/git/` |
| 笔记 | 笔记、日记、模板、学习计时器 | `src-tauri/src/notes.rs`、`src/renderer/components/notes/` |
| 内置浏览器 | 主窗口中的 WebView2；智能体可通过本机的 CDP 地址操作 | `src-tauri/src/browser.rs`、`src-tauri/src/browser_bridge.rs` |
| Android | adb 设备、屏幕镜像、设备文件、APK 安装、模拟器 | `src-tauri/src/android.rs`、`src-tauri/src/android_emulator.rs` |
| SSH | 已保存的计算机、远程终端、文件列表、上传、端口转发 | `src-tauri/src/sshremote.rs`、`src-tauri/src/sshupload.rs` |
| Agent Access | 默认关闭的本地 MCP/CLI 接口，由外部客户端操作程序 | `src-tauri/src/automation.rs`、`src/shared/automation-catalog.json` |
| 项目 | 窗口布局和终端内容保存为 `.spv` 项目文件 | `src-tauri/src/project.rs` |

## 依赖

| 名称 | 要求 |
| --- | --- |
| Windows | 64 位，Windows 10 或更高版本（Windows 10：未测试） |
| Node.js | 24 或更高版本（锁文件中 agent-browser 0.41.2 声明 `>=24.0.0`，vite 6.4.3 声明 `^18.0.0 \|\| ^20.0.0 \|\| >=22.0.0`） |
| Rust | stable，MSVC 工具链，1.89 或更高版本（锁文件中 notify-rust 4.18.0 声明 1.89.0） |
| Visual Studio Build Tools | “使用 C++ 的桌面开发”工作负载和 Windows SDK |
| WebView2 运行时 | Windows 11 自带 |
| Git | 构建时和 Git 面板使用 |
| tauri-cli 2 | 只有开发运行需要：`cargo install tauri-cli --version "^2"` |

首次构建需要访问 npm 软件源、crates.io 和 github.com（`tao` 的修补提交从 GitHub 获取，见 `src-tauri/Cargo.toml`）。

## 一步脚本

在本目录的上级或任意目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File <本目录>\scripts\install.ps1
```

脚本检查依赖；缺少依赖时列出名称和官方下载页面并停止，不安装系统软件。依赖齐全时运行 `npm ci` 和 `npm run build:desktop`，然后显示 exe 的路径。加上 `-Run` 参数时，构建后启动程序。

脚本运行：未测试（只用 PowerShell 解析器检查过语法）。

## 构建

```powershell
npm ci
npm run build:desktop
```

输出：`src-tauri\target\release\spale-shell.exe`

release 构建：2026-11-24 在 Windows 11 64 位上完成，构建结果启动过，界面已加载。NSIS 安装包（在 `src-tauri` 中运行 `cargo tauri build`）：未测试。

## 运行

运行构建结果：

```powershell
.\src-tauri\target\release\spale-shell.exe
```

开发运行：

```powershell
cargo install tauri-cli --version "^2"
npm ci
npm run dev
```

## 目录结构

```text
.agents/             提供给智能体的技能文件
assets/              程序图标
claude-mod/          Claude Code 插件源文件
scripts/             检查脚本、图标与许可清单生成脚本、install.ps1
src/renderer/        React + TypeScript 界面
src/shared/          界面与外壳共用的类型、常量和操作目录
src-tauri/src/       Rust 外壳
src-tauri/locales/   外壳的界面文字
src-tauri/nsis/      安装包的许可文本和图片
src-tauri/static/    原生对话框页面
src-tauri/tests/     测试数据
```

## 测试

```powershell
npm run check:types
npm run check:swarm
npm run check:memory
cargo test --manifest-path src-tauri/Cargo.toml
```

`package.json` 的 `scripts` 中以 `check:` 开头的命令都可以单独运行。名称以 `-browser` 结尾的检查需要浏览器。

`src/shared/sanitize-helpers.ts` 提供 `object()` 函数：入参是普通对象时原样返回，否则返回空对象。该函数由 `src/shared/lifecycle-journal.ts` 和 `src/shared/diagnostic-details.ts` 两个文件共用。运行检查的命令是 `npm run check:sanitize-helpers`。

### 测试结果

2026-11-24，Windows 11 64 位，一台开发电脑。测试在本项目的一份副本中运行，Rust 测试和检查脚本使用隔离的用户文件夹。

| 项目 | 结果 |
| --- | --- |
| `npm run check:types` | 通过 |
| 界面构建（`vite build`） | 通过 |
| `cargo check` | 通过，34 个警告 |
| Rust 测试（共 1930 个） | 1899 个通过，9 个失败，22 个忽略 |
| 检查脚本（共 407 个，运行 315 个）和 4 个界面测试文件 | 264 个通过，55 个失败 |
| `npm run build:desktop`（release） | 完成；构建结果启动过，界面已加载 |

- 失败的 9 个 Rust 测试：`agent_bridge` 1 个，`automation_files_git::reviewed` 7 个，`automation_global_settings` 1 个。同一台电脑上，制作本副本之前的源代码中这 9 个测试同样失败。
- 失败的 55 个检查脚本在制作本副本之前的源代码中同样失败。
- 没有运行的 92 个检查脚本主要需要浏览器、已编译的测试程序或已安装的智能体 CLI。
- `check-ssh-computers.ts` 中两组含有密钥文件路径样本的检查已删除，没有测试。
- NSIS 安装包、一步脚本的运行、Windows 10 和 ARM64：未测试。

## 第三方组件

直接依赖的名称、版本和许可证见提交包中的 `readme\说明.md`，全部依赖的许可证统计见 `readme\开源组件.md`。npm 组件的版权声明见 `THIRD-PARTY-NOTICES.md`。部分代码改编自 T3 Code（MIT），文件列表见 `THIRD-PARTY-NOTICES.md`。

## 数据位置

| 位置 | 内容 |
| --- | --- |
| `%APPDATA%\spalestudio-contest` | 数据库、设置、会话、日志、内置浏览器数据、Agent Access 审计 |
| `%APPDATA%\SpaleStudioContest` | 智能体钩子使用的共享文件 |
| `%LOCALAPPDATA%\spalestudio-contest` | 智能体请求密钥时使用的文件 |
| `%LOCALAPPDATA%\com.spalestudio.competition` | WebView2 数据（Tauri 默认位置） |
| `%USERPROFILE%\SpaleMemoryContest` | 全局记忆 |
| `<项目>\.spalecontestmemory` | 项目记忆 |
| `<项目>\.spalecontest` | SpaleSwarm 的消息和计划文件 |
| `127.0.0.1:47655` | 智能体钩子的本机端口 |
| 端口 47656 | SSH 设备名片；只在有 `SpaleStudio Competition card` 防火墙规则时监听 Tailscale 等网络 |
| 注册表 `HKCU\...\Run` 的 `SpaleStudioCompetition` | 只在使用者打开“随 Windows 启动”时写入 |
| Windows 凭据 `SpaleStudio Competition Sunshine` | 只在使用者设置 Sunshine 时写入 |

本程序不读取其他 SpaleStudio 安装的数据目录。

## 不包含的内容

- 智能体 CLI 程序、账号和密钥
- 许可证密钥、账号系统
- 作者的许可、更新、遥测和反馈服务器
- 构建产物和安装包
- `node_modules`

## 华为云码道（CodeArts）使用情况

2026-11-24 使用 CodeArts Agent 26.11.200（GLM-5.3-Flash）：提取 `src/shared/sanitize-helpers.ts`，新增 `scripts/check-sanitize-helpers.ts`，更新本文件。记录在 `codearts_proof\SpaleStudio`。

## 许可证

见 `LICENSE`。Copyright (c) 2026 spixyy7
