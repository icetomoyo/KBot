<div align="center">

<img src="docs/assets/kbot-mascot.png" alt="KBot — 由 BotUI 驱动的常驻主 Bot 形象" width="176" />

# KBot

**运行在本机 PC 上的个人数字同事工作台**

[![Version](https://img.shields.io/badge/version-0.1.6-0084c7?style=flat-square)](product/workbench/package.json)
[![KodaX SDK](https://img.shields.io/badge/KodaX%20SDK-0.7.97--rc.3-2d6a4f?style=flat-square)](product/workbench/package.json)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-475569?style=flat-square)](product/workbench/README.md)
[![BotUI](https://img.shields.io/badge/avatars-BotUI-0ea5e9?style=flat-square)](https://github.com/icetomoyo/BotUI)
[![License](https://img.shields.io/badge/license-KAI--FCL%201.1-b45309?style=flat-square)](LICENSE)

[English](README.md) | **简体中文**

</div>

---

**KBot** 是一个长期运行在用户本机 PC 上的个人数字同事工作台——以**具名 Bot** 作为基本工作单位，而不是一次性聊天标签页，也不强迫你先绑定某个代码项目目录。

打开 KBot，常驻主 Bot 就在眼前，直接开口即可办事。你可以按需组建带独立身份、模型与权限的专员团队，随时与任意一位同事私聊、让他们在幕后或群聊中分工协作，并把需要长期跟进的事情交给他们，在系统托盘里安静履职。

---

## 界面一览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/kbot-design/space-workbench/0.1.6/create-colleague.png" alt="主 Bot 感知团队能力并提议创建视觉同事" />
      <br />
      <sub><b>能力感知与灵活组队</b> — 纯文本 Bot 收到截图后自动检查团队能力，提议拉起配好视觉模型的新专员来协助看图</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/kbot-design/space-workbench/0.1.4/mixed-composer.png" alt="行内文件、技能与图片混合输入" />
      <br />
      <sub><b>行内富媒体引用</b> — 支持拖入文件与文件夹、直接粘贴截图，以及输入 <code>/技能</code> 行内调用本地技能</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/kbot-design/space-workbench/0.1.3/conversation.png" alt="跨 Bot 协作与交付文件卡片" />
      <br />
      <sub><b>清晰透明的交付体验</b> — 协作过程可折叠展开，正文安全渲染 Markdown，交付文件支持一键内嵌阅读或系统打开</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/kbot-design/space-workbench/implemented/software-settings.png" alt="多供应商模型连接设置" />
      <br />
      <sub><b>多供应商模型连接</b> — 内置 14 家主流模型服务卡片与自定义 OpenAI / Anthropic 兼容端点，凭据独立存于本机 <code>auth.json</code></sub>
    </td>
  </tr>
</table>

---

## 核心特性

| 能力维度 | 你可以直接体验到 |
| :--- | :--- |
| **以「具名同事」为单位，零目录绑定** | 每位 Bot 都拥有稳定身份、职责、长期记忆、独立工作目录和灵动的 3D [**BotUI**](https://github.com/icetomoyo/BotUI) 形象（常驻主 Bot 为标志性的天蓝色方块）。无需先选项目目录，打开即聊。 |
| **平等的多入口协作网络** | 常驻主 Bot 与每一位具名专员都是平等的一等工作单元。你可以直接私聊任何一位同事，由它调用工具、实时查看团队成员的模型与视觉能力（`list_bots`）、把子任务与原图委托给合适的同事、在缺少对应能力时提议新建专员，或按需拉起群聊展开多视角讨论与复核。 |
| **多供应商、多模型自由搭配** | 支持 Anthropic、OpenAI、DeepSeek、智谱、通义千问、Kimi、MiniMax 等内置目录及任意 OpenAI / Anthropic 兼容服务；每位 Bot 可单独指定不同或相同的模型。密钥存于独立 `auth.json`（也支持显式选用环境变量），全程自动脱敏不泄露。 |
| **逐 Bot 三档工具权限模式** | 可按职责灵活为每位同事设置权限：**`full-access`**（在任务约束与系统权限内全自动执行）、**`ask-on-write`**（读取自动放行，写文件/跑命令/外发前向你确认）、**`auto[llm]`**（读取自动放行，副作用动作由裁判模型自动评估，拿不准时再询问）。 |
| **全能力同档案共存** | 文件读写与局部精准编辑（`edit_file`）、目录检索（`search_files`）、本机命令执行、本地技能（`/技能`）、以及支持请求头与环境变量凭据的远端 / stdio MCP 服务——全部在同一个正常档案中同时可用。 |
| **长期职责与托盘后台履职** | 可以把定时检查或文件变化跟进交给任何一位同事。关闭窗口后在 Windows 托盘持续运行：正常静默不打扰，有进展自动推进，需要拍板时通过系统通知提醒你，完全退出重开后也能按策略补查恢复。 |

---

## 架构设计：统一助理层 + 可插拔执行底座

KBot 将**“上层同事协作与工作连续性”**与**“下层 Agent 执行引擎”**彻底解耦。整个 `core/` 核心层**零导入** `@kodax-ai/kodax`，所有 SDK 细节封装在极薄的适配器 `engines/kodax/` 内。首版基于 KodaX SDK 进程内 Runner 稳定交付，并为后续接入 RSIH、Codex、Gemini CLI、Pi 等多种引擎留好接缝——未来同一团队的不同同事甚至可以分别绑定不同的执行底座。

```mermaid
flowchart LR
  UI["Electron 桌面 · Space 布局与 BotUI"] --> Host["KBot 本机 Host<br/>Bot 身份 · 会话与群聊 · 平等委托 · 长期职责"]
  Clock["定时 · 文件监听 · 托盘唤醒"] --> Host
  Host --> Adapter["AgentEngine 适配层<br/>engines/kodax（首版） · 未来多引擎扩展"]
  Adapter --> SDK["KodaX SDK Runner<br/>@kodax-ai/kodax"]
  SDK --> Models["逐 Bot 多供应商模型<br/>独立 auth.json（按请求隔离）"]
  SDK --> Gate["统一工具策略闸门<br/>full-access · ask-on-write · auto[llm]"]
  Gate --> Tools["本机文件 · 命令 · MCP · 技能 · 同事协作工具"]
```

---

## 快速开始

**运行环境**：Windows x64，Node.js `>= 22.13`（已在 Node `22.23.1` 与 npm `10.9.8` 验证）。

```powershell
# 1. 在仓库根目录安装依赖
npm ci

# 2. 启动 KBot 桌面工作台
npm start
```

1. 点击左下角 **「软件设置 → 模型连接」**，在内置供应商卡片中填入 API Key（或添加自定义兼容端点），点 **「测试连接」** 确认连通。
2. 直接向常驻主 Bot **KBot** 开口，或点击侧栏 **`+`** 创建具名专员并分别配置模型与工具权限。
3. 支持向输入框直接拖入文件/文件夹、粘贴截图，或输入 `/` 引用本地技能。

### 常用命令与打包发行

| 命令 | 说明 |
| :--- | :--- |
| `npm start` | 从源码启动 KBot 桌面工作台（关闭窗口可缩到系统托盘后台继续运行）。 |
| `npm test` | 运行全部 34 项单元与集成测试（核心逻辑、权限闸门、本机工具、MCP、SDK 适配）。 |
| `npm run test:desktop` | 用隔离档案、本地测试服务和真实 Electron 窗口跑端到端桌面回归。 |
| `npm run build` | 在 `product/workbench/dist/win-unpacked/` 生成可直接运行的 Windows 桌面目录。 |
| `npm run release` | 运行单测、构建 Windows x64 安装包（`.exe`）与便携 `.zip`、解压实测回归并生成 `SHA256SUMS.txt`。 |
| `npm run clean` | 清理 `product/workbench/dist/` 构建产物（保留依赖与个人数据档案）。 |

个人档案默认保存在 `%LOCALAPPDATA%\KBot\workbench`（包含 `workbench.sqlite`、`auth.json` 以及每位同事的 `bots/<botId>/workspace/`）；测试时可通过环境变量 `KBOT_WORKBENCH_HOME` 指定独立目录。完整构建与发布说明见 [product/workbench/README.md](product/workbench/README.md)。

---

## 文档导航

- **产品与架构设计**：[设计入口](docs/README.md) · [产品需求 PRD](docs/PRD.md) · [高层设计 HLD](docs/HLD.md) · [详细设计 DD](docs/DD.md) · [ADR 0016 · 精简内核](docs/adr/0016-clean-core.md)
- **实施与发布说明**：[开发与验收计划](docs/DEVELOPMENT_PLAN.md) · [工作台构建与使用指南](product/workbench/README.md)
- **真实模型验收记录**：[团队能力感知与图片委托](docs/execution/evidence/workbench-capabilities/README.md) · [主 Bot 自主拉起视觉专员](docs/execution/evidence/workbench-create-vision/README.md)

<details>
<summary><b>历史验证基线与旧版入口</b></summary>

早期原型实现（`product/app`、`product/desktop`、`product/preview`）保留在仓库中作为历史基线与复现参照（见 [ADR 0016](docs/adr/0016-clean-core.md) 及 [底座切换验收](docs/execution/kodax-migration.md)）。RSIH 版本已独立迁移至 `RSIBot` 仓库。

```powershell
pnpm --dir product/app install --frozen-lockfile
pnpm --dir product/app run verify
$env:KBOT_HOME = Join-Path $env:LOCALAPPDATA 'KBot-KodaX/dev-profile'
$env:KBOT_MODE = 'deterministic'
pnpm --dir product/app run dev
```

</details>

---

## 许可与第三方声明

源码公开，但**不是开源软件**。本仓库采用 **[KodaX-AI Fair Core License (KAI-FCL) 1.1](LICENSE)**，版权归张伟（Wei Zhang，`icetomoyo`）/ KodaX-AI 所有。

- **个人学习、个人非商业使用免费**。
- **公司、学校、机构等商业或组织内使用**，需要获得 KodaX-AI 的书面授权。详细条款以 [LICENSE](LICENSE) 原文为准。
- 此前随 Apache-2.0 许可文本分发的副本，仍按 Apache-2.0 使用。
- 第三方与单独授权组件见 [NOTICE](NOTICE)：包括 [**BotUI**](https://github.com/icetomoyo/BotUI) 头像组件（KodaX-AI BotUI License 1.0）、RSIHarness 运行时与套件（Apache-2.0）、Node.js（MIT），以及历史归档目录中从 Grok Bot 恢复的界面与动作引擎文件（`product/app/ui/vendor/`、`product/app/ui/bot-avatar/vendor/`，属于第三方，本仓库不授予任何权利）。
