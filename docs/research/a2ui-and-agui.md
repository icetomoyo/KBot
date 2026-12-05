# A2UI 与 AG-UI 协议是什么？两者在规范、架构、生态与分工上有何区别？

> **TL;DR**：**AG-UI**（CopilotKit 发起，MIT，2026-09-17 发布 1.0）是连接 Agent 后端与用户前端的**运行时双向交互传输协议**，以 31 种标准事件流统一承载文本、工具调用、共享状态、人工审批中断与子 Agent 进度；**A2UI**（Google 发起，Apache 2.0，2026-11-11 发布 1.0）是跨平台**声明式生成式 UI 协议与组件渲染框架**，以预批准 Catalog 白名单内的扁平 JSON 数据流在宿主原生框架安全渲染动态界面。两者**并非竞争替代，而是上下游互补**：AG-UI 充当运行时“管道（pipes）”，A2UI 充当可被 AG-UI / A2A / MCP 承载的声明式 UI “载荷（payload）”。
>
> *调研基准日期：2026-12-04（所有结论均核对自官方规范、JSON Schema、仓库源码、第一方博客与包注册表，不采信二手转述）。*

---

## 一、核心定位与横向对比

在现代 Agent 协议栈中，双方官方文档均将生态划分为互补层次：**MCP** 负责 Agent ↔ 工具与数据，**A2A** 负责 Agent ↔ Agent 跨系统协作，**AG-UI** 负责 Agent ↔ 前端应用的运行时交互事件流，而 **A2UI**（以及 MCP Apps、Open-JSON-UI 等）则负责描述 Agent 希望展示的动态 UI 载荷 [AG-UI Agentic Protocols](https://docs.ag-ui.com/agentic-protocols.md) · [AG-UI Generative UI](https://docs.ag-ui.com/concepts/generative-ui-specs.md) · [Introducing A2UI](https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/) · [A2UI v1.0 Protocol Spec §Transport Bindings](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#transport-bindings)。

```mermaid
flowchart LR
  subgraph Backend["Agent 后端与协作层"]
    Agent["Agent 运行时<br/>(ADK / LangGraph / Strands / 自定义引擎)"]
    Tools["MCP Tools & Data"]
    Peers["远程 A2A Agents"]
    Agent <-->|"MCP"| Tools
    Agent <-->|"A2A (可选 A2UI Extension)"| Peers
  end

  subgraph Runtime["运行时交互管道"]
    AGUI["AG-UI 1.0 事件流<br/>(HTTP+SSE / HTTP+Protobuf)<br/>对话 · 工具 · 状态 · 中断 · Activity · Subagent"]
  end

  subgraph UILayer["前端宿主与渲染层"]
    Host["前端宿主应用<br/>(Web / Desktop / Mobile / CLI)"]
    A2UI["A2UI v1.0 渲染器 + Catalog 白名单<br/>(React / Lit / Angular / Flutter / SwiftUI / Compose)"]
    MCPApp["MCP Apps 沙箱 iframe<br/>(高度定制 HTML/JS 控件)"]
    Host --- A2UI
    Host --- MCPApp
  end

  Agent <-->|"AG-UI Run 输入与事件流"| AGUI
  AGUI <-->|"承载常规交互 + A2UI 载荷"| Host
```

| 对比维度 | A2UI（Agent-to-User Interface） | AG-UI（Agent–User Interaction Protocol） |
| :--- | :--- | :--- |
| **核心定位** | 面向跨平台原生渲染的**声明式生成式 UI 协议与渲染框架** [A2UI README](https://github.com/a2ui-project/a2ui/blob/main/README.md) | 连接 Agent 后端与前端应用的**轻量、事件驱动双向交互协议** [AG-UI Overview](https://docs.ag-ui.com/introduction.md) |
| **发起方与治理** | Google（Google A2UI Team）发起；仓库由 `google/A2UI` 301 重定向至 `a2ui-project/a2ui`，仍要求签署 Google CLA [Introducing A2UI](https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/) · [A2UI CONTRIBUTING](https://github.com/a2ui-project/a2ui/blob/main/CONTRIBUTING.md) | CopilotKit 发起（早期与 LangChain、CrewAI 合作），仓库 `ag-ui-protocol/ag-ui`，安全响应由 CopilotKit 负责 [AG-UI README](https://github.com/ag-ui-protocol/ag-ui/blob/main/README.md) · [AG-UI SECURITY](https://github.com/ag-ui-protocol/ag-ui/blob/main/SECURITY.md) |
| **开源协议** | Apache License 2.0 [A2UI LICENSE](https://github.com/a2ui-project/a2ui/blob/main/LICENSE) | MIT License [AG-UI LICENSE](https://github.com/ag-ui-protocol/ag-ui/blob/main/LICENSE) |
| **当前稳定版本** | **v1.0**（2026-11-11 正式发布；前序 v0.8 / v0.9 / v0.9.1）[A2UI versions.json](https://github.com/a2ui-project/a2ui/blob/main/specification/versions.json) · [A2UI 1.0 Launch](https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/) | **1.0**（2026-09-17 正式发布；TS SDK `1.0.5`、Python `1.0.0`、.NET `1.0.1`；已有 1.1 工作草案）[AG-UI Spec 1.0](https://docs.ag-ui.com/spec/1.0) · [AG-UI Draft Changelog](https://docs.ag-ui.com/spec/draft/changelog.md) |
| **基本交互抽象** | **Surface**（扁平组件邻接表 + 响应式 Data Model + 预批准 Catalog 组件/函数）与 10 种双向消息 [A2UI v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md) | **Run**（单次 `RunAgentInput` 请求 → 有序类型化事件流），含 8 大类共 **31 种**标准 `EventType` [AG-UI Spec 1.0 Schema](https://docs.ag-ui.com/spec/1.0/schema.json) |
| **传输层绑定** | 传输无关，标准 MIME `application/a2ui+json`；常用 AG-UI、A2A Extension、MCP、JSONL/SSE/WS [A2UI v1.0 Protocol Spec §Transport](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#transport-decoupling) | 传输无关但定义两套官方绑定：**HTTP+SSE**（所有 HTTP 实现必选）与 **HTTP+Protobuf**（可选二进制）；允许自定义 WS [AG-UI Spec 1.0 Transports](https://docs.ag-ui.com/spec/1.0/basic/transports/index.md) |
| **模型生成优化** | 支持可插拔推理格式：默认 **A2UI Express DSL**（官方评测较 Direct JSON 输入 token -45.4%、生成 token -63%~67%），亦支持 Direct JSON、System 1 决策模型与服务端 `@macro` [A2UI Inference Formats](https://a2ui.org/concepts/inference-formats/) | 不干预模型内部提示格式，专注标准化后端到前端的事件输出；支持 `CHUNK` 紧凑事件以降低流开销 [AG-UI Spec 1.0 Text Messages](https://docs.ag-ui.com/spec/1.0/events/text-messages.md) |
| **前端 UI 能力** | 原生多端渲染动态界面：官方提供 React / Lit / Angular / Flutter / SwiftUI / AndroidX Compose（v0.9.1）渲染器与 18 组件 Basic Catalog [A2UI SDKs](https://a2ui.org/concepts/sdks/) | 本身不含组件库，支持 Static GenUI（前端工具映射）、Declarative GenUI（承载 A2UI / MCP Apps / Open-JSON-UI）[AG-UI Generative UI](https://docs.ag-ui.com/concepts/generative-ui-specs.md) |
| **状态与控制流** | Surface 内局部双向数据绑定，按 `action` / `callAgentFunction` / `sendDataModel` 回传；v1.0 新增双向函数 RPC [A2UI v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md) | 全局共享状态（`STATE_SNAPSHOT` + RFC 6902 `STATE_DELTA`）、Frontend Tools、显式 `Interrupts & Resume`、原生 `Subagents` 与 `REASONING_*` [AG-UI Spec 1.0](https://docs.ag-ui.com/spec/1.0/events/index.md) |
| **安全边界核心** | 声明式数据 + Catalog 白名单 + `allowedCallers`/`requiresUserActivation` + URL/DOMPurify/ReDoS 防护 + `NoAI` 隔离 [A2UI v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md) | 鉴权交传输层；模型输出视为不可信输入；强制参数校验与副作用授权确认；无机密入 `state`/`messages` [AG-UI Spec 1.0 Security](https://docs.ag-ui.com/spec/1.0/index.md) |

---

## 二、A2UI（Agent-to-User Interface）深度拆解

### 1. 定位、发起方与版本演进（v0.8 → v1.0）
- **定位与仓库**：A2UI 由 Google A2UI Team 发起，目标是让 Agent 在纯文本之外以跨平台原生组件安全交互（官方仓库已由 `https://github.com/google/A2UI` 301 重定向至 `https://github.com/a2ui-project/a2ui`，官方站点 `https://a2ui.org`，开源协议 Apache 2.0，贡献仍须签署 Google CLA）[Introducing A2UI](https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/) · [A2UI README](https://github.com/a2ui-project/a2ui/blob/main/README.md) · [A2UI CONTRIBUTING](https://github.com/a2ui-project/a2ui/blob/main/CONTRIBUTING.md)。
- **四个规范版本的演进路线**（单一事实源 [`specification/versions.json`](https://github.com/a2ui-project/a2ui/blob/main/specification/versions.json)）：
  1. **v0.8**（`deprecated`，2025-12-15 公开预览）：面向 Structured Output / Function Calling 设计，使用 `beginRendering`/`surfaceUpdate`/`dataModelUpdate`/`deleteSurface`、客户端 `userAction`/`error`，组件采用动态键包装（`{"Text": {...}}`），数据绑定使用显式类型键数组（`literalString`/`valueString`）[v0.8 Protocol](https://github.com/a2ui-project/a2ui/blob/main/specification/v0_8/docs/a2ui_protocol.md) · [Introducing A2UI](https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/)。
  2. **v0.9**（`previous`，规范建于 2025-11-20）：从 Structured Output First 转向 **Prompt First**；消息更名为 `createSurface`/`updateComponents`/`updateDataModel`/`action`；组件扁平化为 `"component": "Text"`；数据模型与绑定改为原生 JSON 对象和 `{"path": "..."}`；将组件与函数统一到单一 Catalog；新增 `formatString` `${...}` 插值、`sendDataModel` 显式同步与 `VALIDATION_FAILED` 自纠错回路 [v0.8.1→v0.9 Evolution Guide](https://github.com/a2ui-project/a2ui/blob/main/specification/v0_9/docs/evolution_guide.md)。
  3. **v0.9.1**（`previous`，2025-12-03）：兼容 v0.9 的修订版，将 MIME 类型统一标准化为 `application/a2ui+json`（取代旧 `application/json+a2ui`），并放宽 `surfaceId` 唯一性至活跃 surface 范围 [v0.9→v0.9.1 Evolution Guide](https://github.com/a2ui-project/a2ui/blob/main/specification/v0_9_1/docs/evolution_guide.md)。
  4. **v1.0**（`current`，**2026-11-11 正式发布稳定版**，曾用草案名 `v0.10`）：带来多项破坏性升级，核心包括 [A2UI 1.0 Launch](https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/) · [v0.9→v1.0 Evolution Guide](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/evolution_guide.md)：
     - 全局术语从 `client`/`server` 更名为 `renderer`/`agent`（Schema 更名为 `agent_to_renderer.json` 与 `renderer_to_agent.json`）。
     - 新增**双向函数 RPC**（`callRendererFunction`/`rendererFunctionResponse` 与 `callAgentFunction`/`agentFunctionResponse`）及运行时权限字段 `allowedCallers`、`requiresUserActivation`。
     - 支持**单 Surface 多 Catalog 混用**（组件 `@catalogId`、函数 `catalogId`，`createSurface.catalogId` 降为可选默认）与**单消息创建 UI**（`createSurface` 可直接内联 `components` 与 `dataModel`）。
     - 引入 **`@` 保留指令命名空间**（`@path`、`@call`、`@index`、`@catalogId`、`@accessibility`、`@metadata`、`@checks`，字面 `@` 键双写 `@@` 转义）。
     - **移除 `theme`/`primaryColor`**，彻底交由宿主框架原生主题接管；`updateDataModel.value` 改为必填，删键必须显式传 `"value": null`。
     - 新增 `allowedParents`/`allowedChildren` 组合约束（保留不可变根容器 `"Surface"`）、Unicode UAX #31 标识符规则、结构化 `ValidationResult`、`AccessibilityAttributes`（新增 `live`/`hidden`）以及五级 `metadata.extensions` 扩展槽。

### 2. 设计哲学与三层全栈架构
- **定位取舍**：“Safe like data, expressive like code”——相比纯文本避免多轮“文字墙”，相比硬编码工具卡片具备上下文即时组合能力，相比 iframe/HTML 沙箱避免了样式割裂、双滚动条与任意代码执行面，在“受控卡片 — 原生组件组合 — 自由代码生成”的光谱中占据中间的**原生组件组合层** [Introducing A2UI](https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/) · [GenUiSpectrum.astro](https://github.com/a2ui-project/a2ui/blob/main/docs/site/src/components/GenUiSpectrum.astro) · [A2UI README](https://github.com/a2ui-project/a2ui/blob/main/README.md)。
- **三层全栈架构** [A2UI Overview](https://a2ui.org/concepts/overview/) · [A2UI Inference Formats](https://a2ui.org/concepts/inference-formats/)：
  1. **Inference 层（可插拔推理格式）**：Agent SDK 的 `SkillGenerator`/`PromptGenerator` 依据协商后的 `catalog.json` 生成模型提示。模型默认输出更紧凑的 **A2UI Express DSL**（`<a2ui>...</a2ui>`），也支持 **Direct JSON**（`<a2ui-json>...</a2ui-json>`）、自定义 DSL、**System 1 决策模型**（如 Jev，最高 80x 布局决策加速）或服务端 Python `@macro` 宏展开。在官方 54 样本 `core_v1_0` 基准评测（`gemini-3.8-flash`，`temperature=0.0`）中，A2UI Express 相对 Direct JSON 将输入 token 降低 **45.4%**（10,980 → 6,000），输出生成 token 降低 **63.2%–67.3%**，且 Pass@1 同为 **98.1%**（53/54）[Fast, reliable A2UI](https://developers.googleblog.com/fast-reliable-a2ui/) · [A2UI Inference Formats §Benchmarks](https://a2ui.org/concepts/inference-formats/#token-and-latency-benchmarks)。
  2. **Transport 层**：Agent SDK 编译器流式解析、修复未闭合字符串、按 Catalog 与 `RendererState` 做有状态校验（失败可回传模型重试），再编译为稳定 A2UI JSON 线缆消息，经 AG-UI / A2A / MCP / SSE / WebSocket / gRPC / REST 传输 [A2UI v1.0 Protocol Spec §Transport](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#transport-decoupling)。
  3. **Rendering 层**：由 **Core SDK**（解析消息、维护 Surface 图与 Data Model、求值表达式）+ **Renderer SDK**（映射到宿主框架控件）+ **Widget Catalog** 构成 [A2UI SDKs](https://a2ui.org/concepts/sdks/)。

### 3. v1.0 协议消息、组件模型与 Basic Catalog
- **10 种双向线缆消息**（每条消息含 `"version": "1.0"` 及恰好一个消息键）[agent_to_renderer.json](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/json/agent_to_renderer.json) · [renderer_to_agent.json](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/json/renderer_to_agent.json)：
  - **Agent → Renderer（6 种）**：`createSurface`（创建 Surface，可选内联 `components`/`dataModel` 与 `sendDataModel` 开关）、`updateComponents`（增量更新扁平组件数组，按 `id` 覆盖）、`updateDataModel`（RFC 6901 JSON Pointer upsert，`value: null` 删除）、`deleteSurface`（销毁 Surface）、`callRendererFunction`（调用渲染器侧允许的函数）、`agentFunctionResponse`（回复渲染器发起的远程函数调用）。
  - **Renderer → Agent（4 种）**：`action`（上报用户组件事件及已解析 `context`，v1.0 新增人类可读 `userMessage`）、`callAgentFunction`（调用 Agent 侧远程函数）、`rendererFunctionResponse`（回复 `callRendererFunction`，`void` 返回也须回复）、`error`（分为 `VALIDATION_FAILED`/`UNALLOWED_PARENT`/`UNALLOWED_CHILD` 校验错误与 `INTEGRITY_ERROR`/`INVALID_FUNCTION_CALL`/`EXPRESSION_ERROR`/`EXECUTION_ERROR` 通用运行时错误两类）。
  - **传输层元数据（非独立消息）**：`a2uiRendererCapabilities`（声明 `supportedCatalogIds` 与可选 `inlineCatalogs`）和 `a2uiRendererDataModel`（`sendDataModel: true` 时仅定向随消息发回创建该 Surface 的 Agent）[A2UI Messages §Metadata](https://a2ui.org/concepts/messages/#metadata) · [A2UI v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#renderer-to-agent-updates)。
- **扁平邻接表与响应式数据绑定**：
  - 组件以平铺数组发送、按 `id` 互相引用，允许乱序到达，收到 `id: "root"` 后即可渐进渲染；集合模板 `{"path": "/items", "componentId": "tpl"}` 建立局部作用域，可用系统函数 `{"@call": "@index", "args": {"offset": 1}}` 取索引 [A2UI v1.0 Protocol Spec §Component Model](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#component-model)。
  - 多 Catalog 解析严格遵循「组件 `@catalogId` → Surface 默认 `catalogId` → 报错拒绝」，禁止隐式从 `supportedCatalogIds` 猜测 [A2UI v1.0 Protocol Spec §Mixable Catalogs](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#mixable-catalogs-and-component-resolution-logic)。
  - 输入控件双向绑定仅修改本地 Surface `DataModel`，不逐键发网；校验 `@checks` 支持 `ValidationResult`（`error`/`warning`/`info`），`Button` 遇 `error` 级校验失败自动禁用 [A2UI v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#component-validation--check-rules)。
- **Basic Catalog（官方可选参考目录）**[`catalogs/basic/v1/catalog.json`](https://github.com/a2ui-project/a2ui/blob/main/catalogs/basic/v1/catalog.json)：
  - **18 个标准组件**：布局 7（`Row`、`Column`、`List`、`Card`、`Tabs`、`Modal`、`Divider`）、展示与媒体 5（`Text`、`Image`、`Icon`、`Video`、`AudioPlayer`）、输入与交互 6（`Button`、`TextField`、`CheckBox`、`ChoicePicker`、`Slider`、`DateTimeInput`）。
  - **14 个标准函数**：格式化 5（`formatString`、`formatNumber`、`formatCurrency`、`formatDate`、`pluralize`）、校验 5（`required`、`regex`、`length`、`numeric`、`email`）、逻辑 3（`and`、`or`、`not`）、动作 1（`openUrl`，强制 `requiresUserActivation: true`）。

### 4. 官方渲染器、SDK 与生态采用
- **官方维护 SDK 与渲染器** [A2UI SDKs](https://a2ui.org/concepts/sdks/) · [A2UI README §Packages](https://github.com/a2ui-project/a2ui/blob/main/README.md#packages) · [Client Integration](https://a2ui.org/guides/client-integration/)：
  - **Web**：`@a2ui/web_core` + `@a2ui/react` / `@a2ui/lit` / `@a2ui/angular`（Angular `^21.2.5`），均支持 v0.8 / v0.9.1 / v1.0；配套 `@a2ui/markdown-it`、`@a2ui/catalog-mcp`（已发布）、`@a2ui/sandbox`（仓库内，尚未单独发包）。
  - **Flutter / Dart**：`a2ui_core` + `a2ui_flutter` + `a2ui_agent` + `a2ui_cli`（支持 v0.9.1 / v1.0）。注意旧独立仓库的 `flutter_genui` / `genui_a2ui` 已在官方文档明确标为 **discontinued（停用）** [A2UI llms.txt](https://github.com/a2ui-project/a2ui/blob/main/docs/site/llms.txt)。
  - **Apple 原生**：`A2UISwiftCore` + `A2UISwiftUI` + `BasicCatalogSwiftUI`（SPM，iOS 17+ / macOS 14+，支持 v0.9.1 / v1.0）。
  - **Android 原生**：Google AndroidX 维护 `androidx.a2ui:a2ui-model`、`a2ui-engine` 与 Jetpack Compose 渲染器（当前 `1.0.0-alpha02`，**仅支持 v0.9.1**，v1.0 开发中）[A2UI 1.0 Launch](https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/)。
  - **官方 Agent SDK**：Python `a2ui-agent-sdk` / `a2ui-adk` / `a2ui-a2a`、TypeScript `@a2ui/agent`、Dart `a2ui_agent`。
- **社区生态与生产采用**：官方 [Community Projects](https://a2ui.org/ecosystem/renderers/) 收录了 Vue、Svelte 5、React Native、ByteDance Lynx（`@lynx-js/genui`）、共享 C++ 内核 AGenUI（iOS/Android/HarmonyOS）、Compose Multiplatform、微信小程序、终端 TUI（`charmbracelet/a2tea`、`a2ui-ink`）及 Google Maps Platform 实验性 Catalog（`googlemaps/a2ui`）；Google 1.0 发布公告列举的早期采用方包括 Atlassian（Jira）、Alation、ByteDance 及 Google 内部 Gemini Notebook / Gemini Enterprise / Opal [A2UI 1.0 Launch](https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/)。

### 5. 安全模型与已知边界
- **多层防御机制**：
  1. **声明式白名单**：仅传输受 `additionalProperties: false` / `unevaluatedProperties: false` 约束的 JSON，不传可执行代码 [A2UI README](https://github.com/a2ui-project/a2ui/blob/main/README.md#a2ui-core-philosophy)。
  2. **函数调用边界**：`allowedCallers`（默认 `rendererOnly`）与 `requiresUserActivation: true` 在运行时强制执行（含嵌套表达式校验），越权拒绝报 `INVALID_FUNCTION_CALL` / `EXPRESSION_ERROR` [A2UI v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#callrendererfunction)。
  3. **URL / DOM / ReDoS / SSRF 防护**：`openUrl` 仅允许 `http:`/`https:` 且强制 `noopener,noreferrer`；媒体 URL 拒绝 `javascript:`、`file:`、`blob:`、`content:` 及协议相对 `//host` [Basic Catalog Guide](https://github.com/a2ui-project/a2ui/blob/main/catalogs/basic/v1/basic_catalog_implementation_guide.md#media-urls-image-video-audioplayer)；Markdown 经 `DOMPurify` 消毒 [@a2ui/markdown-it](https://github.com/a2ui-project/a2ui/blob/main/typescript/renderers/markdown-it/README.md)；`regex` 限制 256 码点且静态拒斥灾难性回溯（输入上限 4,096 码点）[A2UI v1.0 Protocol Spec §regex](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#the-regex-function)；严禁通过网络抓取 Catalog `$ref` [A2UI v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#catalog-schema-rules-and-conventions)。
  4. **隐私隔离（NoAI Information）**：规范明确要求卡号、凭据等敏感字段不绑定至 `action.context`、不经 `callAgentFunction` 回传、不置于 `sendDataModel: true` 的 Surface [A2UI Glossary §NoAI](https://a2ui.org/concepts/glossary/#noai-information)。
  5. **双 iframe 沙箱**：嵌入第三方 MCP Apps HTML 时采用外层代理 iframe（CSP + permissions）+ 内层 `srcdoc` iframe（仅 `sandbox="allow-scripts"`，不透明 `null` origin）并配合 `allowedTools`/`allowedFunctions` 白名单 [Embed MCP Apps in A2UI](https://a2ui.org/guides/mcp-apps-in-a2ui/#double-iframe-sandbox)。
- **已知边界**：自定义组件仍需在各原生端分别实现发版 [A2UI Roadmap](https://a2ui.org/roadmap/#build-cross-platform-components)；v1.0 中本地未注册的函数调用（含拼写错误）会默认经 `callAgentFunction` 路由到 Agent，严格渲染器需白名单拦截 [A2UI Actions & Functions](https://a2ui.org/concepts/actions-and-functions/)；多 Agent 场景下的 `surfaceId` 命名空间隔离需宿主/编排器自行保证 [A2UI v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md)；流式 `openStream()` 中途校验失败不可原子回滚，需要原子性须用非流式 `parseResponse()` [A2UI Agent Integration](https://a2ui.org/guides/agent-integration/#non-streaming-generation-and-validation-retry)。

---

## 三、AG-UI（Agent–User Interaction Protocol）深度拆解

### 1. 定位、发起方与版本演进（0.x → 1.0 → 1.1 草案）
- **定位与治理**：AG-UI 由 CopilotKit（携手 LangChain、CrewAI）于 **2025-04-09** 首次公开，采用 **MIT License**，主仓库 [`ag-ui-protocol/ag-ui`](https://github.com/ag-ui-protocol/ag-ui)，文档与规范站 [`docs.ag-ui.com`](https://docs.ag-ui.com)，交互演示站 [`dojo.ag-ui.com`](https://dojo.ag-ui.com) [AG-UI Overview](https://docs.ag-ui.com/introduction.md) · [What's New](https://docs.ag-ui.com/development/updates.md)。
- **AG-UI 1.0 里程碑（2026-09-17 发布）**：
  - 首次建立冻结规范：以权威机器可读 [`spec/1.0/schema.json`](https://docs.ag-ui.com/spec/1.0/schema.json) 定义结构，以 BCP 14 行为文档定义事件顺序、错误与兼容模型，TypeScript（现 `1.0.5`）、Python（`1.0.0`）、.NET（`1.0.1`）三大一等 SDK 统一由该 Schema 自动生成 [AG-UI Spec 1.0 Changelog](https://docs.ag-ui.com/spec/1.0/changelog.md) · [npm @ag-ui/core](https://registry.npmjs.org/@ag-ui/core) · [PyPI ag-ui-protocol](https://pypi.org/pypi/ag-ui-protocol/json) · [NuGet AGUI.Client](https://api.nuget.org/v3-flatcontainer/agui.client/index.json)。
  - **1.0 重大变化**：引入 `RUN_FINISHED.outcome` 三态（`success`/`interrupt`/`cancelled`）；新增原生 `SUBAGENT_*` 生命周期与 `subagentRunId` 归属；以 `REASONING_*` 正式取代 0.x 的 `THINKING_*`（后者退至 `CompatibilityBoundary` 兼容垫片，**2027-09-17 到期**）；正式纳入 `ACTIVITY_SNAPSHOT`/`ACTIVITY_DELTA`；规范化 HTTP+Protobuf 二进制绑定与字节级一致性语料库；`TOOL_CALL_RESULT` 与 `ToolMessage` 支持多模态 `ContentPart[]` 与供应商 `file` 文件句柄；新增带内 `protocolVersion` 协商与统一口径 `TokenUsage` [AG-UI Spec 1.0 Changelog](https://docs.ag-ui.com/spec/1.0/changelog.md) · [DEPRECATIONS.md](https://github.com/ag-ui-protocol/ag-ui/blob/main/DEPRECATIONS.md)。
  - **1.1 工作草案（`spec/draft`）**：截至 2026-12 已合入两项向后兼容增量：为 `REASONING_ENCRYPTED_VALUE` / 消息 / `ToolCall` 增加可选 `encryptedValueType`（PR `#2888`，区分 Anthropic thinking signature 与 `redacted_thinking` 等）；为 `TOOL_CALL_RESULT` 增加可选 `error` 字段（PR `#3232`）[AG-UI Spec Draft Changelog](https://docs.ag-ui.com/spec/draft/changelog.md)。

### 2. 架构管道、`RunAgentInput` 与传输绑定
- **客户端标准事件管道**：规范强制规定消费端按以下顺序处理事件，保证中间件可在剥离未知字段前完成兼容或协议桥接 [AG-UI Spec 1.0 Processing Model](https://docs.ag-ui.com/spec/1.0/basic/processing.md)：
  `producer → compatibility boundary → middleware → enforcement → chunk expansion → verification → application`
- **请求体 `RunAgentInput`**（核对 [`spec/1.0/schema.json`](https://docs.ag-ui.com/spec/1.0/schema.json) 与 [Spec 1.0 Run Input](https://docs.ag-ui.com/spec/1.0/basic/run-input.md)，共 10 个属性，`unevaluatedProperties: false`）：
  - **必填（3）**：`threadId`（跨 Run 稳定线程 ID）、`runId`（同线程内不可复用）、`messages`（完整消息历史，发送前 **MUST** 剥离 `activity` 消息）。
  - **可选（7）**：`protocolVersion`、`parentRunId`（时间旅行/分支或子 Run 溯源）、`state`（起始共享状态，缺省等同 `{}`）、`tools`（仅前端工具声明）、`context`（环境描述-值对）、`forwardedProps`（透传给 Agent 的私有载荷，中间件不得篡改）、`resume`（`ResumeEntry[]`，用于恢复中断 Run）。
- **传输绑定** [AG-UI Spec 1.0 Transports](https://docs.ag-ui.com/spec/1.0/basic/transports/index.md)：
  - **HTTP + SSE（必选默认）**：JSON `POST` 请求，`200 text/event-stream` 响应，每条 `data:` 承载一个完整 JSON 事件，强制 LF 换行，忽略 `event:`/`id:`/`retry:` 字段 [Spec 1.0 HTTP + SSE](https://docs.ag-ui.com/spec/1.0/basic/transports/http-sse.md)。
  - **HTTP + Protobuf（可选二进制）**：同为 JSON `POST`，客户端在 `Accept` 携带 `application/vnd.ag-ui.event+proto` 协商；响应为「4 字节大端无符号长度头 + 单事件 Protobuf 负载」紧邻帧 [Spec 1.0 HTTP + Protobuf](https://docs.ag-ui.com/spec/1.0/basic/transports/http-protobuf.md)。
  - **WebSockets / 进程内通道**：允许作为满足 Binding Contract 的自定义传输，1.0 **未发布**官方 WebSocket 绑定规范 [Spec 1.0 Transports §Custom transports](https://docs.ag-ui.com/spec/1.0/basic/transports/index.md)。

### 3. 完整事件体系（8 大类 31 种）与核心交互机制
核对 [`spec/1.0/schema.json`](https://docs.ag-ui.com/spec/1.0/schema.json)、TS 生成源码 [`types.ts`](https://github.com/ag-ui-protocol/ag-ui/blob/main/sdks/typescript/packages/core/src/generated/types.ts) 与 Python 生成源码 [`models.py`](https://github.com/ag-ui-protocol/ag-ui/blob/main/sdks/python/ag_ui/_generated/models.py)，三方枚举完全一致，共 **31 种**标准 `EventType`（所有消费端不得拒收任何标准家族）[Spec 1.0 Event Streams](https://docs.ag-ui.com/spec/1.0/events/index.md)：

| 事件家族（数量） | 精确 `EventType` 枚举值 | 核心规范要点 |
| :--- | :--- | :--- |
| **Runs & Steps（5）** | `RUN_STARTED`, `RUN_FINISHED`, `RUN_ERROR`, `STEP_STARTED`, `STEP_FINISHED` | 唯一对生产者强制的家族；`RUN_FINISHED` 含 `outcome`（`success`/`interrupt`/`cancelled`）、`result`、`usage` [Spec 1.0 Lifecycle](https://docs.ag-ui.com/spec/1.0/events/lifecycle.md)。 |
| **Text Messages（4）** | `TEXT_MESSAGE_START`, `TEXT_MESSAGE_CONTENT`, `TEXT_MESSAGE_END`, `TEXT_MESSAGE_CHUNK` | 按 `messageId` 流式拼装文本，`CHUNK` 由消费端展开为 Start/Content/End [Spec 1.0 Text Messages](https://docs.ag-ui.com/spec/1.0/events/text-messages.md)。 |
| **Tool Calls（5）** | `TOOL_CALL_START`, `TOOL_CALL_ARGS`, `TOOL_CALL_END`, `TOOL_CALL_CHUNK`, `TOOL_CALL_RESULT` | 参数文本拼接不强求协议层 JSON 校验；`TOOL_CALL_RESULT` 独立生成 `ToolMessage` 且 1.0 支持 `ContentPart[]` [Spec 1.0 Tool Calls](https://docs.ag-ui.com/spec/1.0/events/tool-calls.md)。 |
| **Reasoning（7）** | `REASONING_START`, `REASONING_END`, `REASONING_MESSAGE_START`, `REASONING_MESSAGE_CONTENT`, `REASONING_MESSAGE_END`, `REASONING_MESSAGE_CHUNK`, `REASONING_ENCRYPTED_VALUE` | 取代 0.x `THINKING_*`；`REASONING_ENCRYPTED_VALUE` 保存供应商不透明密文并原样回传原生产者 [Spec 1.0 Reasoning](https://docs.ag-ui.com/spec/1.0/events/reasoning.md)。 |
| **State（3）** | `STATE_SNAPSHOT`, `STATE_DELTA`, `MESSAGES_SNAPSHOT` | 共享状态全量覆盖与 RFC 6902 JSON Patch 原子增量；`MESSAGES_SNAPSHOT` 默认保留客户端独有 `activity`/`reasoning` 消息 [Spec 1.0 State](https://docs.ag-ui.com/spec/1.0/events/state.md)。 |
| **Activity（2）** | `ACTIVITY_SNAPSHOT`, `ACTIVITY_DELTA` | 结构化渲染进度组件消息（`role: "activity"`，`activityType` 开放字符串），**绝不回传**生产者 [Spec 1.0 Activity](https://docs.ag-ui.com/spec/1.0/events/activity.md)。 |
| **Subagents（3）** | `SUBAGENT_STARTED`, `SUBAGENT_FINISHED`, `SUBAGENT_ERROR` | 支持并行交错与任意嵌套（`parentSubagentRunId`）；`SUBAGENT_ERROR` 不中止父 Run；共享 Run 级状态与总 Token 计量 [Spec 1.0 Subagents](https://docs.ag-ui.com/spec/1.0/events/subagents.md)。 |
| **Passthrough（2）** | `RAW`, `CUSTOM` | `RAW` 透传原生供应商事件；`CUSTOM` 携带 `name`+`value`，不识别则静默忽略 [Spec 1.0 Passthrough](https://docs.ag-ui.com/spec/1.0/events/passthrough.md)。 |

- **共享状态双向闭环**：Agent 在 Run 内发 `STATE_SNAPSHOT`（全量替换）或 `STATE_DELTA`（RFC 6902 原子 Patch，合法但应用失败时回滚告警不中断 Run，靠后续 `STATE_SNAPSHOT` 纠偏）；前端本地修改后在下一轮 `RunAgentInput.state` 回传作为新基线 [Spec 1.0 Snapshots & Deltas](https://docs.ag-ui.com/spec/1.0/basic/patterns/snapshots.md) · [Spec 1.0 State](https://docs.ag-ui.com/spec/1.0/events/state.md)。
- **两条独立的 HITL 控制流**：
  1. **Frontend Tools**：`RunAgentInput.tools` 声明前端工具 → Agent 发 `TOOL_CALL_*` 后**不发** `TOOL_CALL_RESULT` 且以 `RUN_FINISHED(outcome: "success")` 结束 → 前端执行后在下轮 `messages` 附带 `ToolMessage` [Spec 1.0 Tool Calls §Frontend tools](https://docs.ag-ui.com/spec/1.0/events/tool-calls.md)。
  2. **Interrupts & Resume**：Agent 以 `RUN_FINISHED(outcome: { type: "interrupt", interrupts: Interrupt[] })` 暂停（可带 `responseSchema` 渲染审批/表单及 `expiresAt`）→ 前端在下轮同 `threadId` 的 `RunAgentInput.resume` 中**全覆盖**提交每个中断的 `resolved`/`cancelled` 决策（不支持部分恢复）[Spec 1.0 Interrupts & Resume](https://docs.ag-ui.com/spec/1.0/basic/patterns/interrupt-resume.md)。
- **多模态与 Capabilities 边界**：`ContentPart` 支持 `text`/`image`/`audio`/`video`/`document`（源含 `data`/`url`/`file` 句柄），可用于 `UserMessage` 与 `TOOL_CALL_RESULT`，但 1.0 **尚未定义**标准 Assistant 多模态输出事件；`AgentCapabilities` 定义了 11 组可选能力声明，但刻意不规定能力发现传输协议 [Spec 1.0 Capabilities](https://docs.ag-ui.com/spec/1.0/basic/capabilities.md)。

### 4. SDK、生态集成与安全/协议边界
- **SDK 生态**：官方一等 SDK 为 **TypeScript**（`@ag-ui/core`/`client`/`encoder`/`proto` `1.0.5`）、**Python**（`ag-ui-protocol` `1.0.0`）与 **.NET**（`AGUI.*` `1.0.1`，对接 `Microsoft.Extensions.AI`）；社区维护 Kotlin、Go、Java、Dart、Rust、Ruby、C++、Swift（及进行中的 Nim）[AG-UI README §SDKs](https://github.com/ag-ui-protocol/ag-ui/blob/main/README.md) · [AG-UI Integrations](https://docs.ag-ui.com/integrations.md)。
- **框架、云平台与客户端**：早期伙伴 LangChain/LangGraph、CrewAI；一等内置支持 Microsoft Agent Framework、Google ADK、Google Antigravity、AWS Strands Agents、Mastra、Pydantic AI、Agno、LlamaIndex、AG2；社区支持 Claude Agent SDK、Claude Managed Agents、OpenAI Agents SDK、Spring AI、Cloudflare Agents、IBM watsonx Orchestrate 等；云基础设施上 **Amazon Bedrock AgentCore Runtime** 原生支持 AG-UI；客户端包含 CopilotKit（React/Angular/Vue/RN）、Slack/Teams 通道、Terminal CLI 与 OpenBot [AG-UI Overview](https://docs.ag-ui.com/introduction.md) · [AG-UI Integrations](https://docs.ag-ui.com/integrations.md)。
- **已知局限与边界**：
  1. **无 Run 中途上行通道**：所有前端状态更新、工具结果与中断回复都必须跨 Run 在下轮 `RunAgentInput` 回传 [Spec 1.0 Interrupts & Resume](https://docs.ag-ui.com/spec/1.0/basic/patterns/interrupt-resume.md)。
  2. **无原生断线续传**：HTTP+SSE 不使用 `Last-Event-ID`，未见终止事件即断连属于 **Truncated Run**，只能以新 `runId` 重跑 [Spec 1.0 HTTP + SSE §No resumption](https://docs.ag-ui.com/spec/1.0/basic/transports/http-sse.md)。
  3. **无内置并发状态 CRDT**：并发修改冲突与漂移须由应用层处理或 `STATE_SNAPSHOT` 覆盖 [AG-UI State Concepts](https://docs.ag-ui.com/concepts/state.md)。
  4. **Protobuf 语义窄于 JSON**：无法区分缺省标量与空数组、会静默丢弃未知字段与 Patch 扩展属性、`Struct` 下超 $2^{53}$ 整数失真，官方建议持久化归档统一用 JSON [Spec 1.0 HTTP + Protobuf](https://docs.ag-ui.com/spec/1.0/basic/transports/http-protobuf.md) · [AG-UI Serialization](https://docs.ag-ui.com/concepts/serialization.md)。
  5. **Python / .NET SDK Enforcement 缺口**：规范指出 Python 与 .NET SDK 尚未实现交付应用前的未知属性剥离（Enforcement）阶段，TS 与 .NET 对未知闭集枚举目前直接报错而非按规范剥离 [Spec 1.0 Processing Model](https://docs.ag-ui.com/spec/1.0/basic/processing.md)。

---

## 四、双协议协作机制与生态分工（含 A2A / MCP Apps）

### 1. AG-UI 如何承载 A2UI（源码级核实）
双方自 A2UI 首次公开起即宣布官方协作：A2UI 规范将 AG-UI 列为 Agent-to-User 标准传输绑定 [A2UI v1.0 Protocol Spec §AG-UI binding](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#ag-ui-agent-to-user-interface-binding)，AG-UI 仓库则维护官方中间件 `@ag-ui/a2ui-middleware`（当前 `0.0.16`）[a2ui-middleware package.json](https://github.com/ag-ui-protocol/ag-ui/blob/main/middlewares/a2ui-middleware/package.json)。直接核对中间件源码可见其精确映射机制：
- **能力注入与工具触发**：中间件将内联 Catalog Schema 写入 `RunAgentInput.context`（`A2UIInlineCatalogSchema`，支持声明 `protocolVersion` `"0.9"` 或 `"1.0"`），并可选注入渲染工具 `render_a2ui`（且强制以宿主 `defaultCatalogId` 为准，防止子 Agent 编造未注册目录）[a2ui-middleware/src/types.ts](https://github.com/ag-ui-protocol/ag-ui/blob/main/middlewares/a2ui-middleware/src/types.ts)。
- **下行封装（Agent → App）**：中间件把 A2UI 操作封装进 AG-UI 的 **`ACTIVITY_SNAPSHOT` / `ACTIVITY_DELTA`** 事件，固定 `activityType: "a2ui-surface"`，载荷放于 `content.a2ui_operations`，并在同一 `messageId` 上表达生成/重试骨架状态（`status: "building" | "retrying" | "failed"`）[a2ui-middleware/src/activity-snapshots.ts](https://github.com/ag-ui-protocol/ag-ui/blob/main/middlewares/a2ui-middleware/src/activity-snapshots.ts) · [a2ui-middleware/src/index.ts](https://github.com/ag-ui-protocol/ag-ui/blob/main/middlewares/a2ui-middleware/src/index.ts)。
- **上行封装（App → Agent）**：用户在 A2UI Surface 上的交互动作通过 `RunAgentInput.forwardedProps.a2uiAction.userAction`（以及上下文标记 `a2ui_action_context_*`）回传 Agent [a2ui-middleware/src/types.ts](https://github.com/ag-ui-protocol/ag-ui/blob/main/middlewares/a2ui-middleware/src/types.ts) · [a2ui-middleware/src/index.ts](https://github.com/ag-ui-protocol/ag-ui/blob/main/middlewares/a2ui-middleware/src/index.ts)。
- **当前集成缺口（实测核验）**：虽然 `a2ui-middleware/src/types.ts` 允许标注 `protocolVersion: "1.0"`，但 `A2UIMessageType` 联合类型目前仍仅涵盖 4 个基础消息（`createSurface`、`updateComponents`、`updateDataModel`、`deleteSurface`），且 `createSurface` 接口仍含旧字段 `theme` 与 `attachDataModel`，**尚未覆盖** A2UI v1.0 新增的 4 个双向函数 RPC 消息（`callRendererFunction` / `rendererFunctionResponse` / `callAgentFunction` / `agentFunctionResponse`）[a2ui-middleware/src/types.ts](https://github.com/ag-ui-protocol/ag-ui/blob/main/middlewares/a2ui-middleware/src/types.ts)。

### 2. 与 A2A 及 MCP / MCP Apps 的分工与组合模式
- **与 A2A 的结合**：
  - **A2UI + A2A**：通过正式扩展 `https://a2ui.org/a2a-extension/a2ui/v1.0`，以 `DataPart`（`mimeType: "application/a2ui+json"`）传输消息列表，并经 `Message.metadata` 按轮传递 `a2uiRendererCapabilities` 与 `a2uiRendererDataModel` [A2UI v1.0 A2A Extension](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/extensions/a2a/docs/a2ui_extension_specification.md)。
  - **AG-UI + A2A**：通过 `@ag-ui/a2a`（`0.0.8`）将 AG-UI 会话桥接至远程 A2A 服务并把结果重放为 AG-UI 事件流 [npm @ag-ui/a2a](https://registry.npmjs.org/@ag-ui/a2a)。
- **与 MCP / MCP Apps 的结合**：
  - **AG-UI + MCP**：`@ag-ui/mcp-middleware`（`0.0.2`）连接多台 MCP 服务器，将工具按 `mcp__{serverId}__{tool}` 注入，并在服务端自动执行 MCP 工具续跑循环（默认 `maxIterations: 32`），对前端呈现为单个连续 AG-UI Run；遇前端工具时暂停交还前端 [mcp-middleware README](https://github.com/ag-ui-protocol/ag-ui/blob/main/middlewares/mcp-middleware/README.md)。
  - **A2UI + MCP / MCP Apps（4 种官方模式）**：2026-06-17 Google A2UI 与 MCP Apps 联合创始人合著公告将两者定义为互补——MCP Apps（`ui://` HTML 沙箱 iframe）擅长强定制复杂前端控件（如拖拽看板、3D 画布），A2UI 擅长跨端一致、低开销原生 UI。官方给出 4 种组合模式 [A2UI + MCP Apps](https://developers.googleblog.com/a2ui-and-mcp-apps/) · [A2UI MCP Overview](https://a2ui.org/guides/mcp-overview/)：
    1. **Call MCP Tools from A2UI**（`@a2ui/catalog-mcp` `callMcpTool`）：A2UI 表面直调无头 MCP 工具写入 Data Model；
    2. **A2UI over MCP**（`a2ui://` 资源 + `updateDataModel`）：MCP Server 直接返回 A2UI 原生布局，绕过 iframe；
    3. **MCP Apps in A2UI**（`McpApp` 双 iframe 沙箱组件）：在 A2UI 原生界面内嵌第三方 `ui://` HTML 并通过 `data.paths` 双向同步状态；
    4. **A2UI in MCP Apps**：在 `ui://` 单文件包内嵌 A2UI Web 渲染器，让仅支持 MCP Apps 的宿主（如 Claude Desktop、Cursor、VS Code）直接渲染 A2UI。

---

## 五、一手源内部冲突与版本滞后核对

| 所属协议 | 冲突/滞后点 | 冲突各方来源 | 采信倾向与理由 |
| :--- | :--- | :--- | :--- |
| **A2UI** | `surfaceId` 唯一性范围 | `v0.9.1 Evolution Guide` 放宽为“当前活跃 surface 内唯一”；`v1.0 Protocol Spec` L178 与 `agent_to_renderer.json` L24 又写“renderer 整个生命周期全局唯一”；站点 `concepts/messages.mdx` L53 写“单个 `MessageProcessor` 上下文内唯一” [v0.9.1 Evolution](https://github.com/a2ui-project/a2ui/blob/main/specification/v0_9_1/docs/evolution_guide.md) · [v1.0 Schema](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/json/agent_to_renderer.json) · [Messages](https://a2ui.org/concepts/messages/) | **工程上按“至少在单会话/`MessageProcessor` 内全局唯一、避免复用已删 ID”处理**，以同时满足 v1.0 Schema 字面要求与多 Agent 隔离安全。 |
| **A2UI** | Agent→Renderer 消息总数 | `v1.0 Protocol Spec` 引言 L24 仍写“four message types”；同文件 L172 与权威 `agent_to_renderer.json` 实际定义了 **6 种**（含新增函数 RPC 消息）[v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md) · [agent_to_renderer.json](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/json/agent_to_renderer.json) | **采信 JSON Schema（6 种）**：引言未随 v1.0 RPC 变更同步更新。 |
| **A2UI** | AG-UI 全称笔误 | `v1.0 Protocol Spec` L102 标题写作 `AG-UI (Agent-to-User Interface)`，但同段正文及 AG-UI 规范均称 `Agent-User Interaction` [v1.0 Protocol Spec](https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md#ag-ui-agent-to-user-interface-binding) · [AG-UI Overview](https://docs.ag-ui.com/introduction.md) | **采信 AG-UI 一手定义（Agent–User Interaction Protocol）**，A2UI 标题为笔误。 |
| **AG-UI** | `.NET SDK` 维护归属 | `docs.ag-ui.com/introduction.md` 表格仍标 `Community`；`ag-ui README` 与 `Spec 1.0 Scope` 明确将 TS/Python/.NET 列为三大 first-party 官方 SDK [AG-UI Overview](https://docs.ag-ui.com/introduction.md) · [AG-UI Spec 1.0](https://docs.ag-ui.com/spec/1.0/index.md) | **采信 `Spec 1.0` 与仓库 README（一等官方维护）**：`introduction.md` 更新滞后。 |
| **AG-UI** | `RunFinishedOutcome` 与中断过期责任 | `concepts/interrupts.md` 示例仅列 `success \| interrupt` 并称服务端对过期返回 `RunError`；`Spec 1.0` 与 `schema.json` 定义三态（含 `cancelled`）并规定过期拒收由消费端在发请求前负责 [Concepts: Interrupts](https://docs.ag-ui.com/concepts/interrupts.md) · [Spec 1.0 Interrupts](https://docs.ag-ui.com/spec/1.0/basic/patterns/interrupt-resume.md) | **采信 `Spec 1.0` 与 `schema.json`**，因其为规范性权威定义，且更贴合无状态生产者现实。 |
| **AG-UI** | `Interrupt.responseSchema` 跨 SDK 类型 | `schema.json` (`#/$defs/Interrupt`) 显式注明 Schema 与 TS/Python 限定为 `object`，但 .NET SDK 允许任意 JSON（含布尔 schema）[AG-UI Spec 1.0 Schema](https://docs.ag-ui.com/spec/1.0/schema.json) | **互通时一律输出 JSON Schema 对象（`object`）**，避免布尔 schema 在 TS/Python 校验失败。 |
| **AG-UI** | 更新日志同步滞后 | `docs.ag-ui.com/development/updates.md` 仅停留在 2025-04-09 初始发布，未含 2026-09-17 的 1.0 发布 [AG-UI Updates](https://docs.ag-ui.com/development/updates.md) · [Spec 1.0 Changelog](https://docs.ag-ui.com/spec/1.0/changelog.md) | **采信 `spec/1.0/changelog.md`、`spec/draft/changelog.md` 与包注册表记录**。 |

---

## 六、未证实

以下内容经核查官方文档、规范仓库与第一方博客未获一手证据支持，单列隔离，不作为结论：

1. **A2UI 与 CrewAI / Genkit 的官方第一方集成**：在 `a2ui-project/a2ui` 与 `a2ui.org` 中未检索到 CrewAI 任何提及，也无 `a2ui-genkit` 类官方集成包（仅展示页出现过一个外部 Flutter+Genkit Dart 示例）；Firebase/Genkit 侧是否有独立官方插件未在本轮核实。
2. **A2UI 是否已移交中立开源基金会（如 Linux Foundation / AAIF）**：虽已从 `google/A2UI` 迁至 `a2ui-project/a2ui`，但仓库仍要求签署 Google CLA 并沿用 Google 社区准则与漏洞上报通道，未查到任何移交中立基金会的官方公告；具体仓库迁移日期亦未见官方载明。
3. **AG-UI 仓库实时 Star/Fork 数与 GitHub Releases 全文**：本次匿名访问 `api.github.com` 触发速率限制（HTTP 403），相关事实均已改由 `raw.githubusercontent.com`、`docs.ag-ui.com` 与 npm/PyPI/NuGet 核验，仓库统计数字未抓取。
4. **CopilotKit 站内 `MCP Apps` 渲染承载细节**：`docs.copilotkit.ai` 对应 `.md` 路径返回 404，CopilotKit 前端将 MCP Apps 封装到具体哪类 AG-UI 事件的精确实现未直接查证源码。
5. **AG-UI 各框架 `integrations/` 对 1.0 全特性的逐项支持矩阵**：除 LangGraph / AWS Strands 的中断支持外，其余十余个框架桥接包在 2026-12 是否均已支持 `SUBAGENT_*`、多模态 `TOOL_CALL_RESULT` 与 `outcome: "cancelled"` 未逐仓库审计源码。

---

## 七、未解问题（留待下一轮决策）

以下问题一手规范本身无法替我们拍板，取决于具体产品（如 KBot 工作台）的架构定位与阶段取舍：

1. **采用层级选择**：若 KBot 计划对接外部 Agent 引擎或开放 UI 扩展，是需要**仅引入 AG-UI**（标准化本机 Host / 多引擎 Adapter 与 Electron UI 之间的事件流、工具审批与子同事进度），还是**仅引入 A2UI**（保留 KBot 现有本地通道，让具名同事能在对话里动态生成安全、原生风格的表单/审批/仪表盘卡片），抑或**两者并用**？
2. **A2UI v1.0 与 `@ag-ui/a2ui-middleware` 的版本缝隙**：当前 `@ag-ui/a2ui-middleware@0.0.16` 尚未覆盖 A2UI v1.0 的双向函数 RPC（`callRendererFunction`/`callAgentFunction`）；若同时引入两者，是否先限定在 A2UI 基础 4 消息子集，还是直接基于 `@a2ui/web_core` + `@a2ui/react`（或 Lit）自建与 KBot 现有 IPC/事件桥接？
3. **离线/本机多引擎与协议开销权衡**：KBot 运行在本机 Electron + 进程内/多引擎架构下，AG-UI 的无 mid-run 上行与无断线续传特性是否与 KBot 长期职责（托盘后台履职、暂停/恢复队列、群聊多 Bot 并发发言）存在语义错配？若引入 AG-UI，是作为**引擎侧对外兼容协议**还是**内部 UI 通信主线**？
4. **A2UI vs MCP Apps 的组件策略**：KBot 已原生支持远端与 stdio MCP 服务——面对复杂交互界面，应优先建立 KBot 自己的 A2UI 原生 Catalog（视觉一致、无 iframe 开销），还是支持 MCP Apps 沙箱以复用第三方生态现成 UI，或是采用 A2UI v1.0 的 `McpApp` 混合模式？
