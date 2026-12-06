# ADR 0018 · 跨平台浏览器操控、虚拟桌面与人机接管

2026-12-04 拟议（设计评审中）。本决定延续 [ADR 0016](0016-clean-core.md) 的精简内核与引擎隔离原则，以及 [ADR 0017](0017-team-work.md) 的具名同事分工与权限治理模型。

## 背景与目标

KBot 作为运行在用户本机 PC 上的个人数字同事工作台，目前已具备文件、命令、MCP、技能、视觉专员委托和托盘长期职责能力。为了打通不开放 API 的网页后台与本地客户端软件，KBot 需要补齐 **Browser Use（浏览器操控）** 与 **Computer Use（电脑桌面操控）** 能力，目标如下：

1. **优先零干扰**：在具备系统条件的平台上，为 Bot 提供独立的本机镜像虚拟桌面或独立浏览器工位，不抢占用户前台键鼠与焦点。
2. **与本机同一生态**：复用用户本机文件目录、网络环境和已安装软件，减少云端沙箱带来的数据孤岛与重复配置。
3. **能力探测优先于版本硬拦截**：覆盖 Windows（专业版与家庭版）、macOS、通用 Linux 及信创 Linux（银河麒麟 KylinOS、龙蜥 Anolis OS、统信 UOS），通过运行时能力探针决定隔离方案，拒绝修改系统文件、绕过授权或过度扩大本机攻击面的野路子做法。
4. **无缝人机接管与隐私保护**：任何执行模式下均支持用户**主动接管**与 AI/策略闸门触发的**被动接管**，接管期间暂停画面采集，交还后自动重同步最新状态。

![KBot 桌面操控三层归属与四层混合动作路由](../assets/adr-0018/01-layered-architecture.svg)

---

## 核心决定

### 1. 四层混合动作路由（Hybrid Action Stack）

不把所有桌面任务都压在“纯截屏 + 像素盲点”的低效循环上，执行层按以下优先级路由动作：

| 层级 | 执行通道 | 适用场景 | 特征 |
| :--- | :--- | :--- | :--- |
| **L0** | 本机文件 / CLI / 脚本 / MCP | 文件处理、代码、结构化接口 | 毫秒级、零视觉 Token、零前台干扰（KBot 现有能力） |
| **L1** | **Browser Use（CDP + DOM/无障碍树）** | 网页后台、OA/ERP 网页版、表单、采集 | 0.2 秒/步、全平台体验一致、100% 不抢鼠标 |
| **L2** | **OS 原生无障碍树（UIA / AX / AT-SPI2）+ 快捷键** | 标准桌面客户端、Office、常规控件 | 0.3 秒/步、语义定位准确、减少视觉幻觉 |
| **L3** | **SoM（Set-of-Mark）视觉标注 + 视觉专员** | 自绘界面、老旧客户端、Canvas、复杂弹窗 | 万能兜底；由纯文本主 Bot 委托配好视觉模型的专员执行 |

通用体验基线：
- **中文文本输入**：默认采用「备份剪贴板 → 写入文本 → 粘贴 → 还原剪贴板」，彻底规避中英文输入法状态干扰；禁用粘贴的密码框再退回 Unicode 键入。
- **动作批处理（Action Batching）**：连续表单填写与导航快捷键合并为原子批次执行后再验收，降低截屏频次与模型往返耗时。
- **窗口级隐私抓帧**：优先只捕获目标授权应用窗口（WGC / ScreenCaptureKit / 窗口级 X11），避免将用户主桌面上的私人聊天或敏感窗口送入模型上下文。
- **驱动层停滞检测（防死循环）**：在桌面/浏览器驱动层基于感知哈希（pHash，排除任务栏时钟等噪声区）与 DOM 变化对比检测连续无变化动作；连续 2~3 步无变化则在 `ToolResult` 注入换路径提醒，连续 5 步卡死则直接返回 `StructuredToolResult.handoff` 挂起求助。
- **语义化参数 + `tool:before` 真实反查**：GUI 点击类工具强制声明 `targetLabel` / `expectedEffect` 语义字段，同时在 KBot `tool:before` 中通过 UIA / DOM `elementFromPoint(x, y)` 反查真实控件文本与窗口/URL；命中高危规则（转账、付款、删除、正式发送等）直接返回 `{ decision: 'handoff' }` 或 `{ decision: 'ask' }`，不依赖模型自述。

---

### 2. 三种手脚工作模式与跨平台能力探测策略

对上层 Agent 与桌面 UI，收口为统一抽象 `VirtualDesktopProvider` 与 3 种工作模式，底层按操作系统运行时探针自动点亮：

![跨平台虚拟桌面隔离策略与 Windows 能力探针决策流](../assets/adr-0018/02-cross-platform-isolation.svg)

1. **网页工位（Browser Use · 全平台默认）**
   - 首版基于 Electron 内嵌独立持久化 Profile 的受管 Chromium（`WebContentsView` / CDP），直接呈现在 KBot 右侧画中画，零扩展安装门槛、登录态持久化、缩托盘可静默运行；
   - 后续按需补齐宿主机浏览器扩展桥接（Native Messaging + CDP + 专属标签页组），服务需复用公司 SSO 或浏览器插件的场景。
2. **后台虚拟桌面（AI 专属本机镜像电脑）**
   - **Windows 10 / 11（不按 `EditionID` 硬拦截，统一走 4 道运行时能力探针）**：
     - 微软官方 Child Sessions 文档仅排除 Windows RT / Server Core / Hyper-V Server，未将 Windows 家庭版硬性排除，但不同 SKU 与系统精简环境下传输层表现存在差异；因此 KBot **不按 `EditionID` 版本名做硬拦截**（`EditionID` 仅作诊断遥测），而是按序执行运行时能力探针：`G0 组件门`（`WTSEnumerateSessionsW`）→ `G1 开关门`（`WTSIsChildSessionsEnabled`）→ `G2 传输门`（`WinStationCreateChildSessionTransport` / 回环建连探测）→ `G3 会话门`（`WTSGetChildSessionId`）。
     - **探针通过**：采用微软官方 **Child Session**（`WTSEnableChildSessions` + 原生宿主内嵌 `mstscax.dll` 启用 `ConnectToChildSession`，可将原生宿主窗口藏于独立桌面对象防止主屏光标泄漏），并发运行同账号独立 Session，本机全部软件与文件镜像可用、物理级不抢前台鼠标（全机上限 1 个并发子会话）。
     - **最小系统攻击面与一键还原硬约束**：启用 Child Session 时的系统变更必须克制透明——**不注入全局 `explorer.exe` Shell 扩展 DLL**；若需启用本机 `TermService`，明确禁止外部局域网入站 3389 端口（仅限本机回环）；所有凭据、注册表与计划任务变更必须在授权前明示清单，并提供**一键完整卸载与恢复原状**能力。
   - **Linux X11（含银河麒麟 V10 UKUI、统信 UOS、龙蜥 Xorg）**：采用 **`Xvnc` + `dbus-run-session` + 轻量窗口管理器（如 `openbox`）+ Electron 内嵌 `noVNC`**。免 root、无授权限制、同用户共享全部软件与文件，且支持多 Bot 并发各自独享虚拟桌面；启动单实例应用（浏览器、WPS 等）时自动隔离 `--user-data-dir` / `XDG_RUNTIME_DIR` 防止窗口跳回主屏。
   - **Linux Wayland（新版龙蜥 23、新版麒麟 Wayland、Ubuntu 24+）**：采用 **Headless 合成器（如 `labwc`/`sway` 配 `WLR_BACKENDS=headless`）+ `wayvnc` + `dbus-run-session` + `noVNC`**，天然规避前台 Wayland 权限弹窗。
   - **macOS**：优先采用原生**第二本地账号 + 系统 Screen Sharing（VNC）**实现 100% 独立 WindowServer 与零干扰（共享 `/Applications` 软件与授权工作目录）；`CGVirtualDisplay` 副屏属非公开 API，仅作可选探索项，不作为默认硬依赖。
3. **前台协作模式（全平台合规回退 + 主屏单实例软件场景）**
   - 当 Windows 机器（含部分家庭版或精简系统）实测未通过 Child Session 能力探针时，**绝不偷偷改用主桌面**，而是明确告知限制，由用户按需启用前台协作模式（同时 Windows 家庭版用户可选启用原生免费的 **WSL2 虚拟桌面 + 盘符挂载**跑纯后台 Linux 桌面工作流）；
   - 也适用于专业版/macOS 用户希望直接在主屏操作已登录软件（如避免微信多端互踢）的场景；
   - 强制配套安全交互：**全局输入监听（人手一动鼠标或按 `Esc` 毫秒级暂停）+ 屏幕顶部氛围提示条 + 窗口级隐私抓帧 + 托盘空闲自动接力**。

各平台原生采集、控件树与输入底座：

| 平台 | 抓屏 | 控件树 | 输入注入 |
| :--- | :--- | :--- | :--- |
| **Windows（探针与前台共用）** | WGC（支持按 `HWND` 抓窗）/ DXGI | 原生 COM `IUIAutomation` | `SendInput`（Unicode）+ 剪贴板粘贴 + UIA Pattern |
| **macOS** | `ScreenCaptureKit`（支持按 App/窗抓帧） | Accessibility（`AXUIElement`） | `CGEventPost` + `AXUIElementPerformAction` + `NSPasteboard` |
| **Linux（通用与信创）** | `Xvnc`/`wayvnc` 帧缓冲 / `XShm` / PipeWire | `AT-SPI2`（覆盖 GTK / Qt / Electron） | `XTest` / `wayvnc` RFB / `xdg-desktop-portal` + 剪贴板粘贴 |

**明确不采纳的路线**：
- 绝不修改或劫持系统核心文件（如破解 `termsrv.dll`）；
- 早期不强推 `CreateDesktop + explorer.exe` 作为独立后台桌面方案（极易触发杀软 HVNC 误报且自绘软件兼容性差），亦不捆绑需 WHQL 认证的自研虚拟显卡驱动（IddCx）。

---

### 3. 统一控制权状态机与人机接管

无论处于 Browser Use、后台虚拟桌面还是前台协作模式，控制权统一遵循同一套闭环状态机：

![主动 / 被动人机接管闭环、隐私静默与重同步机制](../assets/adr-0018/03-human-takeover-flow.svg)

关键约束：
1. **接管期间隐私静默**：进入 `human_active` 后立刻停止向模型发送截屏，并暂停审计关键帧落盘，确保用户输密码、扫码、填短信验证码的过程不留存、不外发。
2. **交还后强制重同步**：用户点击「完成并交还」时，强制重新采集最新一帧画面与当前 UI 树/URL，连同用户可选备注一并注入模型上下文，避免模型依据过时画面重复失败动作。
3. **双通道被动触发 + 托盘唤醒**：
   - AI 可显式调用 `request_human_takeover(reason, instruction)` 求助；
   - KBot 权限闸门（`ask-on-write` / `auto[llm]`）对高危按钮（发送、删除、支付、提交）进行硬拦截，并在画面对应区域标框提示；
   - 窗口缩入托盘时，通过系统原生通知唤醒用户，点击通知直达对应 Bot 的画中画接管界面。
4. **底层透传一致**：Browser Use 撤掉画中画防误触遮罩；Windows Child Session 放开 `mstscax.dll` 宿主输入并支持一键放大；Linux/macOS 将 `noVNC` 切换 `viewOnly = false`；前台模式直接停止注入事件归还桌面。

![KBot 工作台画中画与人机接管概念布局示意](../assets/adr-0018/04-pip-workbench-concept.svg)

---

### 4. KBot、独立驱动层与 KodaX SDK 的分层边界

严守 [ADR 0016](0016-clean-core.md) 的分层纪律——**OS 级图形驱动与桌面 UI 绝不进入 `@kodax-ai/kodax` 核心包**，三层职责明确切分：

| 层级 | 归属职责 |
| :--- | :--- |
| **KodaX SDK（上游核心）** | 保持平台无关、无 GUI 依赖，只提供通用 Agent 运行时原语（见下方上游能力清单）。 |
| **桌面/浏览器驱动层**（首版在 KBot 内孵化，成熟后可抽离为独立包如 `@kodax-ai/computer-use`） | `VirtualDesktopProvider` 与 `BrowserUseDriver` 的跨平台原生实现（Child Session 探针与宿主 / `Xvnc` & `wayvnc` / Screen Sharing / 前台托管、抓屏、控件树、中文输入、剪贴板保护），以进程外 Worker / 工具插件形态接入，不绑死 KBot UI。 |
| **KBot 工作台（产品层）** | Electron 画中画与一键放大接管 UI、隐私静默控制、托盘通知唤醒、视觉专员自动路由、逐 Bot 工具权限配置、多 Bot 共享单子会话的排队调度、一键还原配置与操作审计。 |

#### KodaX SDK 上游契约对齐（ADR-098 · Protocol v2 Revision 3）

经与 `KodaX-next-dev` 对齐，本轮 KBot 所需的两大 P0 通用运行时能力已在上游 **ADR-098**（`FEATURE_325` / `FEATURE_326`，协议 `HOST_PROTOCOL_REVISION = 3`）中落地，当前无需新增上游阻塞项：

- **上游已就绪、直接复用**：
  - **多模态与媒体底座**：`api.registerTool` 原生支持 `ToolResult = string | readonly KodaXToolResultContentItem[]` 与 `StructuredToolResult`（`{ content, handoff, metadata? }`）；KBot 适配层 [host-tools.mjs](../../product/workbench/engines/kodax/host-tools.mjs) 放行多模态数组与结构化信封即可（KBot 走进程内 `createKodaXHost({ extensions })`，无需跨进程 `host_tool` lease 多模态返回）。
  - **滚动视觉槽位裁剪（`FEATURE_325`）**：`KodaXToolResultImageItem` 支持 `retention: { slot, keepLatest, evictAt?, label? }` 与 `observationId`。默认采用 Prompt Cache 友好的滞回高水位裁剪（`evictAt = Math.max(keepLatest * 2, keepLatest + 2)`，传 `evictAt: keepLatest` 可切严格滑窗），并自动将外部临时截屏 pin 入 Session `.media/`、回填 `observationId`，支持折叠后按需 `visual_inspect` 回查。
  - **Run 级暂停/恢复与一等 `handoff` 交互（`FEATURE_326`）**：
    - 主动接管：`run.pause({ runId, reason? })` 在原子工具边界软挂起（不误杀在途工具，暂停 `maxDurationMs` 计时），`run.resume({ runId, note?, attachments?, localAttachments?, leases? })` 携人类备注与最新画面续跑同一 Run；
    - 被动接管：`interaction.kind = 'handoff'`，同时支持 `StructuredToolResult.handoff` 与 `tool:before` 返回 `{ decision: 'handoff', ... }`（优先级 `block > handoff > ask > allow`，被拦截工具绝不执行亦不自动重放），支持 Host 冷重启持久化与原 `interactionId` 还原。
- **收归 KBot 驱动层与远期上游对齐结论**：
  - **防死循环停滞检测**：先在 KBot 驱动层基于感知哈希（pHash，排除任务栏时钟噪声）与 DOM 对比判断变化，无变化时在 `ToolResult` 文字中明确写明“画面/DOM 无变化”，连续卡死时直接触发 `StructuredToolResult.handoff`；后续待收集到真实 GUI 循环记录后，再与上游现有防死循环层（`F178`）对齐是否需要补充结构化 `unchanged` 信号。
  - **`auto[llm]` 裁判目标描述**：优先通过 KBot 侧「工具 Schema 语义字段 + `tool:before` 实时 `elementFromPoint` 反查 + 高危直出 `handoff`/`ask`」覆盖主体场景；上游已对齐远期增强方向为**由工具自身描述本次调用的目标（纯文本、不带图、不走 `tool:before` 透传，并同步覆盖 `host_tool` 借出工具）**，当前不阻塞 KBot 一期开工。

---

## 分阶段实施路线

1. **阶段 1 · 升级 SDK 与 Browser Use 画中画闭环**：待上游合并发包后更新工作台 `@kodax-ai/kodax` 依赖；在 [host-tools.mjs](../../product/workbench/engines/kodax/host-tools.mjs) 放行多模态数组与 `StructuredToolResult`，在 [host.mjs](../../product/workbench/engines/kodax/host.mjs) 接入 `handoff` 交互与 `run.pause`/`run.resume`；落地 Electron 内嵌画中画浏览器（CDP + 独立持久化 Profile + 主动/被动接管 + 权限闸门），全平台立即可用。
2. **阶段 2 · Windows 桌面操控底座**：落地 Windows **4 道能力探针 + Child Session 画中画宿主（最小攻击面 + 一键还原）+ 子会话 Worker（WGC + 原生 UIA + `SendInput`/剪贴板 + pHash 停滞检测）**，并同步复用同一底座实现 **前台协作模式**（覆盖探针失败回退与主屏微信场景）。
3. **阶段 3 · 跨平台扩展与驱动抽离**：补齐 Linux（含银河麒麟、龙蜥、统信 UOS）`Xvnc`/`wayvnc` 后端与 macOS `ScreenCaptureKit` / Screen Sharing 后端，视复用需求将驱动层独立发包。
