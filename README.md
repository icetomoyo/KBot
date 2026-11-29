<div align="center">

<img src="docs/assets/kbot-mascot.png" alt="KBot — Resident Primary Bot powered by BotUI" width="176" />

# KBot

**Your Local Desktop Workbench of Named Digital Colleagues**

[![Version](https://img.shields.io/badge/version-0.1.6-0084c7?style=flat-square)](product/workbench/package.json)
[![KodaX SDK](https://img.shields.io/badge/KodaX%20SDK-0.7.97--rc.3-2d6a4f?style=flat-square)](product/workbench/package.json)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-475569?style=flat-square)](product/workbench/README.md)
[![BotUI](https://img.shields.io/badge/avatars-BotUI-0ea5e9?style=flat-square)](https://github.com/icetomoyo/BotUI)
[![License](https://img.shields.io/badge/license-KAI--FCL%201.1-b45309?style=flat-square)](LICENSE)

**English** | [简体中文](README_CN.md)

</div>

---

**KBot** is a long-running local desktop workbench where your work is organized around **named digital colleagues**, not throwaway chat tabs or single-project coding folders.

Open KBot and start talking to your resident primary Bot right away—no folder setup required. Build a team of named specialists, assign each one their own model and tool permissions, let them collaborate behind the scenes or in group chats, and hand off ongoing duties that quietly keep running in your system tray.

---

## Visual Tour

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/kbot-design/space-workbench/0.1.6/create-colleague.png" alt="Capability-aware colleague creation proposal" />
      <br />
      <sub><b>Capability-Aware Delegation</b> — A text-only Bot inspects team capabilities and proposes spinning up a vision colleague to inspect your screenshot</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/kbot-design/space-workbench/0.1.4/mixed-composer.png" alt="Rich inline file, skill, and image composer" />
      <br />
      <sub><b>Rich Inline Composer</b> — Drag files &amp; folders, paste screenshots, and invoke <code>/skills</code> inline inside direct or group chats</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/kbot-design/space-workbench/0.1.3/conversation.png" alt="Peer collaboration and delivery files" />
      <br />
      <sub><b>Transparent Delivery</b> — Collapsible peer handoffs, Markdown rendering, and clickable local delivery files with built-in preview</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/kbot-design/space-workbench/implemented/software-settings.png" alt="Multi-provider model settings" />
      <br />
      <sub><b>Multi-Provider Settings</b> — 14 built-in SDK providers plus custom OpenAI / Anthropic-compatible endpoints stored in local <code>auth.json</code></sub>
    </td>
  </tr>
</table>

---

## Why KBot

| Capability | What You Actually Get |
| :--- | :--- |
| **Named Colleagues, Not Folders** | Every Bot has a persistent identity, role, long-term memory, dedicated workspace, and an expressive 3D [**BotUI**](https://github.com/icetomoyo/BotUI) avatar (`KBot` uses the signature sky-blue cube). Zero directory binding required to start chatting. |
| **Peer-First Collaboration** | Both the resident **KBot** and every named specialist are equal first-class workers. Chat 1-on-1 with any Bot, let it use tools, inspect live team capabilities (`list_bots`), delegate subtasks and images to teammates, propose new specialists when a skill/model is missing, or spin up group chats for discussion and named review. |
| **Multi-Provider & Per-Bot Models** | Configure multiple providers (Anthropic, OpenAI, DeepSeek, Zhipu, Qwen, Kimi, MiniMax, and any OpenAI/Anthropic-compatible endpoint). Assign the same or completely different models to each Bot; credentials live in a separate local `auth.json` (or explicit environment variables) and are redacted across logs, errors, and streams. |
| **Per-Bot Tool Permission Modes** | Give each colleague the exact autonomy it needs: **`full-access`** (runs freely within OS & task boundaries), **`ask-on-write`** (reads freely, asks before file writes, shell commands, or external actions), or **`auto[llm]`** (reads freely, evaluates side effects with a judge model and asks when unsure). |
| **Local Tools, Skills & MCP** | File read/write/local-edit (`edit_file`), directory search (`search_files`), PowerShell/shell commands, local Markdown skills (`/skill`), and remote/stdio MCP servers (with secrets stored safely in `auth.json`)—all active together in one normal profile. |
| **Proactive Standing Duties** | Hand timer-based or file-watching duties to any Bot. Runs quietly in the Windows tray, stays silent when nothing needs attention, advances work or pops a desktop notification when action is needed, and catches up cleanly after restarts. |

---

## Architecture: Unified Assistant Layer, Pluggable Engines

KBot separates **who your colleagues are and how they collaborate** from **which agent runtime executes a turn**. The entire `core/` layer has zero direct imports of `@kodax-ai/kodax`—all SDK coupling stays inside a thin engine adapter (`engines/kodax/`), keeping the door open for additional runtimes (RSIH, Codex, Gemini CLI, Pi, etc.) where individual Bots can even run on different engines.

```mermaid
flowchart LR
  UI["Electron Desktop · Space UI & BotUI"] --> Host["KBot Local Host<br/>Bots · Chats · Peer Delegation · Duties · Policy Gate"]
  Clock["Timers · File Watch · Tray Wake"] --> Host
  Host --> Adapter["AgentEngine Adapter<br/>engines/kodax (first-class) · future engines"]
  Adapter --> SDK["KodaX SDK Runner<br/>@kodax-ai/kodax"]
  SDK --> Models["Per-Bot Multi-Provider Models<br/>auth.json (request-scoped)"]
  SDK --> Gate["Unified Tool Policy Gate<br/>full-access · ask-on-write · auto[llm]"]
  Gate --> Tools["Local Files · Shell · MCP · Skills · Team Tools"]
```

---

## Quick Start

**Requirements:** Windows x64, Node.js `>= 22.13` (verified on Node `22.23.1` and npm `10.9.8`).

```powershell
# 1. Install dependencies from the repository root
npm ci

# 2. Launch the KBot desktop workbench
npm start
```

1. Open **Settings → Model Connections** (bottom-left) and add an API key for any built-in provider—or add your own OpenAI / Anthropic-compatible endpoint. Click **Test Connection** to verify.
2. Start talking directly to **KBot**, or click **`+`** in the sidebar to create named specialists with their own models and permission modes.
3. Drag files or folders into the composer, paste screenshots, or type `/` to attach a local skill.

### Scripts & Packaging

| Command | Description |
| :--- | :--- |
| `npm start` | Launch the desktop workbench from source (closing the window keeps KBot running in the tray). |
| `npm test` | Run all 34 unit & integration tests (core, policy gate, local tools, MCP, KodaX adapter). |
| `npm run test:desktop` | Run end-to-end Electron desktop verification against an isolated profile and local test server. |
| `npm run build` | Build an unpacked Windows x64 desktop bundle under `product/workbench/dist/win-unpacked/`. |
| `npm run release` | Run tests, build the NSIS installer (`.exe`) and portable `.zip`, verify the unzipped release, and emit `SHA256SUMS.txt`. |
| `npm run clean` | Remove build artifacts in `product/workbench/dist/` while keeping your profile intact. |

Local profile data is stored at `%LOCALAPPDATA%\KBot\workbench` (`workbench.sqlite`, `auth.json`, and `bots/<botId>/workspace/`). Override with `KBOT_WORKBENCH_HOME` for isolated testing. See [product/workbench/README.md](product/workbench/README.md) for full release and packaging notes.

---

## Documentation

- **Product & Architecture**: [docs/README.md](docs/README.md) · [PRD](docs/PRD.md) · [HLD](docs/HLD.md) · [DD](docs/DD.md) · [ADR 0016 · Clean Core](docs/adr/0016-clean-core.md)
- **Implementation & Verification**: [Development Plan](docs/DEVELOPMENT_PLAN.md) · [Workbench Release Guide](product/workbench/README.md)
- **Live Verification Evidence**: [Capability-Aware Image Delegation](docs/execution/evidence/workbench-capabilities/README.md) · [Autonomous Vision Colleague Creation](docs/execution/evidence/workbench-create-vision/README.md)

<details>
<summary><b>Historical Baseline &amp; Legacy Verification Entry</b></summary>

The previous prototype baseline (`product/app`, `product/desktop`, `product/preview`) is preserved in the repository for reference and reproducibility (see [ADR 0016](docs/adr/0016-clean-core.md) and [KodaX migration notes](docs/execution/kodax-migration.md)). The RSIH edition has moved to its standalone repository (`RSIBot`).

```powershell
pnpm --dir product/app install --frozen-lockfile
pnpm --dir product/app run verify
$env:KBOT_HOME = Join-Path $env:LOCALAPPDATA 'KBot-KodaX/dev-profile'
$env:KBOT_MODE = 'deterministic'
pnpm --dir product/app run dev
```

</details>

---

## License & Third-Party Notices

KBot is **source-available**, not open-source software. This repository is licensed under the **[KodaX-AI Fair Core License (KAI-FCL) 1.1](LICENSE)**, Copyright © 2026 Wei Zhang (张伟, `icetomoyo`) / KodaX-AI.

- **Free** for individual personal learning and non-commercial use.
- **Commercial or organizational use** (companies, schools, institutions, etc.) requires written authorization from KodaX-AI. Please refer to [LICENSE](LICENSE) for full terms.
- Copies previously distributed under the Apache-2.0 license text remain governed by Apache-2.0 for those copies.
- Third-party and separately licensed components are listed in [NOTICE](NOTICE), including [**BotUI**](https://github.com/icetomoyo/BotUI) avatars (KodaX-AI BotUI License 1.0), RSIHarness runtime/kits (Apache-2.0), Node.js (MIT), and legacy third-party UI/motion assets preserved under `product/app/ui/vendor/` and `product/app/ui/bot-avatar/vendor/` (no rights granted by this repository).
