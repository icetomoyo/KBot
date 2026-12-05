# KBot 长期职责的定时触发应如何建模？`KodaX-next-dev` SDK 是否需要配套改造？

**TL;DR**：KBot 应将长期职责重构为 **1 个职责主体（Duty）: N 条触发规则（Triggers，并集求最近一次触发时间）**，并同步打通非文件类职责的轻量续接上下文；整个改造 **100% 在 KBot 业务层完成，对 `KodaX-next-dev` 零强依赖**。`KodaX-next-dev` 已有 256 行极简的 `SessionSchedules`（单 Session + 5 段 cron，天然已支持 `0 10,12,14,16,18 * * *`），不应塞入多规则/业务策略以免 SDK 膨胀；SDK 侧至多只做两件极小且与业务完全无关的底座收口（1 行休眠定时器防漂移修复 + 可选的工具正常早停信号）。

---

## 1. KBot 现状与根因核查

2026-12-05 核对 KBot 工作区与随包 SDK `kodax-0.7.97-rc.7-32af71103`（`product/workbench/package.json:24`）：

1. **1:1 强绑定且仅支持单时间点**：`duties` 表每条记录只存单个 `kind`（`timer` / `schedule` / `watch`）和单个 `calendar` JSON（[store.mjs:69,83-88](../../product/workbench/core/store.mjs#L69)）；`nextCalendar` 只接受单个 `frequency`（`daily`/`weekdays`/`weekly`）+ 单个 `time`（`HH:MM`）（[duty-triggers.mjs:5-16](../../product/workbench/core/duty-triggers.mjs#L5-L16)）；`timer` 不支持活跃时段限制（[duties.mjs:19-38](../../product/workbench/core/duties.mjs#L19-L38)）。因此「每日 10/12/14/16/18 点做消息摘要」被迫拆成 5 条独立 `duties` 记录。
2. **上下文与去重被割裂（非仅 UI 冗余）**：
   - `work.dutyIndex(duty)` 按 `WHERE duty=?` 查近期交付，拆成 5 条后 12:00 无法看到 10:00 的记录（[bot-work.mjs:223-229](../../product/workbench/core/bot-work.mjs#L223-L229)）。
   - 更进一步：`dutyIndex` 当前还带有 `AND outputs<>'[]'` 过滤（[bot-work.mjs:225](../../product/workbench/core/bot-work.mjs#L225)），导致**纯聊天回复、不产文件的职责（如消息摘要）即使合并为同一条职责，近期交付索引依然为空**。
   - 待决定建议 `suggestions` 按 `WHERE duty=?` 去重（[duty-turn.mjs:6](../../product/workbench/core/duty-turn.mjs#L6)），中断现场 `interruption` 按 `w.duty=?` 回溯（[bot-work.mjs:206](../../product/workbench/core/bot-work.mjs#L206)），拆条后全部失去跨时段关联。
3. **静默退出依赖 `turn.stop()` 变通**：职责巡检无新进展调用 `duty_mark_quiet` 时，KBot 靠 `finishWithoutReply` 在工具回调内触发 `turn.stop()` 提前终止回合（[turn-runner.mjs:580](../../product/workbench/core/turn-runner.mjs#L580) · [host-tools.mjs:71](../../product/workbench/engines/kodax/host-tools.mjs#L71) · [host-turn.mjs:173](../../product/workbench/engines/kodax/host-turn.mjs#L173)），把「正常静默完成」和「外部取消」混在同一通道。

---

## 2. 九个本地参考项目对比（一手源码核查）

以下均基于 `C:\Works\PubProj\` 本地检出的源码直接核对：

| 项目 | 是否有原生调度器 | 任务 : 触发器模型 | 支持的触发类型 | 错过触发策略 | 会话续接与静默 | 调度器所处架构层 |
|---|---|---|---|---|---|---|
| **pi** | 无（仅持久化休眠/唤醒原语） | N/A | `sleepUntil(epochMs)`；Chord 响应式 `on(source)`；`fs.watch` 扩展示例 | 由外部宿主通过 `onWake`/`resume()` 唤醒 | 单任务绑单会话 | 底层 durable harness（`packages/durable/src/types.ts:350-369`、`harness/types.ts:826-844`） |
| **codex** | 无（调度由外部宿主承担） | 1:1（插件元数据 `ScheduledTaskSummary`） | 结构化枚举 `Hourly`/`Daily`/`Weekdays`/`Weekly`；宿主注入 `<heartbeat>` | 外部宿主负责 | 共享会话，重复 heartbeat 自动折叠去重 | 仅协议类型与历史/审批接缝（`codex-rs/app-server-protocol/src/protocol/v2/plugin.rs:783-826`、`history/src/heartbeat.rs:55-110`、`retained_context.rs:577-583`） |
| **opencode** | 有 | 1:1（`Automation.Info` 含 1 `Trigger` + 1 `Action`） | `at`、`every`、`cron`（含 IANA `tz`）、MCP push `event` | 周期任务跳到下一次；`at` 迟到≥60s记 `late` | 投递到已有 `session` 或幂等子会话 `ses_${id}_${run}`；`code` 动作省略 `send` 零 LLM 静默 | 核心 Effect 服务（`packages/core/src/automation.ts:122,179-204,586-625`）+ 内置工具插件 |
| **ZCode** | 有 | 1:1（`cronExpr` + 权威 `scheduleRule`） | 5 段 cron（Croner）+ 结构化 `scheduleRule`（分/时/日/周/月/年 + `interval` + `anchorAt`）+ `delayMinutes` | 5 分钟宽限期（`MISFIRE_GRACE_MS`），超期记 `skipped` | 聊天内建的绑 `targetTaskId`；管理页建的每次新任务；提供 `CronPauseSelf` | 独立 Electron `utilityProcess` 读 SQLite（`packages/desktop/src/scheduler/index.ts:1-38,138-161`），CLI 仅依赖 `AutomationPort` 接口（`apps/zcode-cli/packages/contracts/src/interfaces/automation.port.ts:48-55`） |
| **grok-build** | 有 | 1:1（`ScheduledTask`） | 仅固定间隔 `interval_secs`（≥60s，7 天 TTL），无 cron | 触发后从 `now` 重算，不补跑；一次性用 `OccurrenceJournal` 防重 | 后台子 Agent 复用 `last_subagent_id`，每 10 轮用 600 字摘要重置新链 | 工具 crate 内 `SchedulerActor`（`xai-grok-tools/.../scheduler/types.rs:203-225`、`actor.rs:572-696`）+ workspace 30s 保活轮询 |
| **orca** | 有 | **1:1 定时 + 1:N 事件触发**（`rrule` + `on[]` + `once`） | 预设 / 5 段 cron / 受限 RRULE + Slack/GitHub/Linear/Webhook/Gmail/Calendar 事件数组 | `run_once_within_grace`（宽限+2m），超期折叠为 `skipped_missed` | 每次新 worktree/会话，或 `--reuse-session` 复用空闲 PTY；`--precheck` 脚本非 0 零 LLM 跳过 | 宿主编排服务（`src/main/automations/automation-service.ts`、`src/shared/automations/automation-definition.ts:45-105`），驱动外部 Claude/Codex/Pi 等 Agent |
| **claudecode** | 有（本地 + 远程 CCR API） | 1:1（`CronTask`） | 本地 5 段 cron（无 `L/W/?`）+ 7 天自动过期 + 防惊群抖动；远程 `RemoteTrigger` | 启动时错过的一次性任务报 `onMissed` 并删；周期任务补跑 1 次并从 `now` 重排 | 塞入当前 REPL 队列（`priority: 'later'`, `isMeta: true`），忙时延后 | 无 React 依赖核心 `src/utils/cronScheduler.ts:88-144`，被 REPL/headless/daemon 共享 |
| **hermes-agent** | 有 | 1:1（`jobs.json`） | `once`、`interval`、`cron`（5–6 段 + 自然语言解析），带每任务 IANA `timezone` | `catch_up` + `grace_minutes`（默认半周期限 120s–2h），账本记 `missed ×N` | 每次全新无记忆会话 + `context_from: "self"` 注入上次 8KB 摘要；前哨脚本 `{"wakeAgent": false}` + `[SILENT]`/`NO_REPLY` | 独立 `cron/` 子系统（`cron/jobs.py`、`cron/scheduler_tick.py`、`cron/scheduler_prompt.py:21-200`），由 gateway/desktop 驱动 |
| **OpenMausBot** | 有 | 按触发类型分表，工具层统一 | `once`、`daily`（多星期）、`interval`（**支持 `weekdays` + `window` 活跃时段** + `endsAt`）、5 段 `cron`（强制 IANA `timeZone`）、`limit_reset`、Webhook、App 事件、`check_back` | 12h 补跑窗口，最新错过补跑 1 次（15s 错峰）+ 旧错过折叠；`routines.ledger.jsonl` 幂等账本 | 默认独立隐藏会话 + 报告发主聊；可选 `continuity`（2KB 上次报告）或 `sameConversation`；纯代码 `checks` 零 LLM 预检 + `NOTHING NEW`/`{"quiet": true}` | 宿主服务端 `RoutineManager`（`server/routines.ts`、`packages/phone-protocol/src/routine-schedule.ts:3-41`）+ Electron 防休眠；**明确禁用 Claude Code 会话级 `CronCreate`**（`apps/docs/content/docs/features/automation.mdx:57-59`） |

**核心观察**：
1. 为什么上述 1:1 项目不会像 KBot 这样被迫拆 5 条记录？因为它们要么支持 **5 段 cron**（`0 10,12,14,16,18 * * *` 或 `0 10-18/2 * * *`），要么支持 **`interval + window`（活跃时段）**（如 OpenMausBot 的 `interval.window`）。
2. 但只要涉及**多套不同时间规律**（如「工作日 10/14/18 点 + 周末 12 点」）或**定时 + 事件混合**（如「文件变化时查 + 每日 18:00 兜底」），单条规则仍然不够，必须升级到 **1 任务 : N 触发器**。

---

## 3. 官方文档与成熟调度标准（一手规范）

1. **Claude Code 三层定时体系**（Anthropic 官方文档）：
   - 会话内 `/loop` / `CronCreate`（[automation](https://code.claude.com/docs/en/automation)）：单条 5 段 cron、随会话空闲触发、不补跑、自动过期（近期文档已延至 30 天）、带防惊群抖动。
   - Desktop 本地定时任务（[desktop-scheduled-tasks](https://code.claude.com/docs/en/desktop-scheduled-tasks)）：本机持久任务，支持独立 Git worktree、休眠唤醒补查与防重叠跳过。
   - **Cloud Routines**（[routines](https://code.claude.com/docs/en/routines)）：**显式将「任务定义（prompt + repos + MCPs）」与「触发器」解耦为 1:N**，单个任务可同时挂接 Schedule、API `/fire`、GitHub 事件三类触发器。
2. **OpenAI Agents API & Codex**（[agents-api/sessions/automations](https://developers.openai.com/api/docs/guides/agents-api/sessions/automations) · [introducing-the-codex-app](https://openai.com/index/introducing-the-codex-app/)）：
   - 明确区分 `new_session`（每次干净上下文）与 `existing_session`（续接既有会话）；Codex 桌面端以 worktree 隔离后台运行，结果汇入异步收件箱（review queue）。
3. **OpenClaw**（[automation-schedules](https://docs.openclaw.ai/automation/automation-schedules) · [heartbeat](https://docs.openclaw.ai/automation/heartbeat)）：
   - 将 Heartbeat 统一收编到 Automations 调度器，核心设计亮点是 `activeHours`（活跃时间窗）、`idleOnly`（避免打断前台对话）、`staggerMs`（错峰）与 `sessionTarget`（`main` / `isolated`）。
4. **通用调度金标准（为什么「触发器并集」优于单一 `RRULE`）**：
   - **Temporal Schedules**（[docs.temporal.io/schedules](https://docs.temporal.io/schedules) · `temporal/api/schedule/v1/message.proto`）：`ScheduleSpec` 用集合代数统一 1:N 触发——`union(calendars, intervals, cron_expressions) \ skip`，再独立配置 `overlap_policy`、`catchup_window` 和 `jitter`。
   - **`systemd.timer`**（[systemd.timer(5)](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html)）：`.timer` 与 `.service` 解耦，单个 timer 内允许多个 `OnCalendar=` 与单调计时器按 OR 触发，`Persistent=true` 保证离线后启动只补跑一次。
   - **GitHub Actions**（[events-that-trigger-workflows#schedule](https://docs.github.com/en/actions/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows#schedule)）：`on.schedule` 是对象数组，且与事件触发并存于同一工作流。
   - **RFC 5545**（[Section 3.8.5.3](https://datatracker.ietf.org/doc/html/rfc5545#section-3.8.5.3)）：规范明文规定单个组件 **不应包含多条 `RRULE`**（多条 `RRULE` 行为未定义），只能用单一 `RRULE ∪ RDATE* \ EXDATE*`——因此**不建议**把裸 `RRULE` 作为 KBot 唯一底层模型。

---

## 4. `KodaX-next-dev` SDK 架构边界核查

核查 `C:\Works\GitProj\KodaX-AI\KodaX-next-dev` 源码发现一个关键事实：

### 4.1 `KodaX-next-dev` 已经实现了单 Session 级调度器（ADR-096）

- `KodaX-next-dev` 已在 `FEATURE_323` / ADR-096（2026-12-02/03）内置了 `SessionSchedules`（[src/session-schedules.ts:1-256](../../../KodaX-next-dev/src/session-schedules.ts)）和 `SessionWakeInbox`（[src/session-wake.ts:1-209](../../../KodaX-next-dev/src/session-wake.ts)），并暴露工具 `schedule`/`schedules` 与 RPC `schedule.create|list|delete`（[src/host-protocol/run.ts:439-471](../../../KodaX-next-dev/src/host-protocol/run.ts)）。
- 其设计语义是 **单用户、单持久 Session 内的自治唤醒**（对标 Claude Code `/loop`）：每个 schedule 绑定到 1 个 `sessionId`，支持单条 5 段 cron 或 `delaySeconds >= 60`，持久化在 `runtime/schedules/`；触发时若 Session 空闲则起新回合，若运行中则插入当前回合下一步（`docs/ADR.md:9755-9801`）。
- KBot 随包的 `32af71103` 已包含该实现，但 KBot **刻意在工具白名单中屏蔽了 `schedule`/`schedules`**（[native-tools.mjs:10-38](../../product/workbench/engines/kodax/native-tools.mjs#L10-L38)），这正符合 KodaX 官方宿主平台指南的建议（`public_docs/sdk/host-platform.md:88-96`），也与 OpenMausBot 禁用 Claude Code `CronCreate`、ZCode 用 `AutomationPort` 隔离、Orca 由宿主接管编排的行业共识完全一致。

### 4.2 为什么 KBot 的长期职责不能直接迁入 `KodaX-next-dev`？

| 维度 | `KodaX-next-dev` `SessionSchedules` | KBot `duties` |
|---|---|---|
| 主体与范围 | 绑定单个持久 `sessionId`（单用户） | 绑定 `(bot, chat)`，支持群聊/私聊/跨 Bot 委派（[store.mjs:69](../../product/workbench/core/store.mjs#L69)） |
| 引擎约束 | 仅限 KodaX 引擎 | 多引擎（`kodax` + `claude-cli`），且 `ADR-0016` 要求 `core/` 零依赖 `@kodax-ai/kodax`（[0016-clean-core.md:7-11](../adr/0016-clean-core.md#L7-L11)） |
| 运行会话 | 注入原持久 Session | 每次在临时会话 `temporary: true` 运行，防污染 1:1 长会话（[turn-runner.mjs:568](../../product/workbench/core/turn-runner.mjs#L568) · [host.mjs:110](../../product/workbench/engines/kodax/host.mjs#L110)） |
| 事务与状态机 | 独立 JSON 文件，无业务恢复态 | 与 SQLite `bot_work`、`queued_inputs`、`suggestions`、`duty_run_journal` 原子联动，拥有 `巡查中`→`执行中`→`待核对` 只读先核后补状态机（[duties.mjs:16-18,184-230](../../product/workbench/core/duties.mjs#L16-L18)） |
| 触发源与电源 | 仅 cron / delay；无 OS 电源事件 | 含受 `path-policy` 约束的目录 `watch` 指纹 + Electron `powerMonitor.on('resume')`（[main.mjs:326](../../product/workbench/desktop/main.mjs#L326)） |

### 4.3 `KodaX-next-dev` SDK 改动审慎评估（守住「极简智能底座」定位）

直接审阅 [src/session-schedules.ts](../../../KodaX-next-dev/src/session-schedules.ts)（全文件仅 256 行）后结论更明确：**本次 KBot 定时职责重构对 `KodaX-next-dev` 零阻塞依赖**；并且 `KodaX-next-dev` 自身的 `parseCron`（`src/session-schedules.ts:55-79`）已经原生支持 `,`、`-`、`/`（如 `0 10,12,14,16,18 * * *`、`0 10-18/2 * * 1-5`），**不需要**为了多时间点去给 SDK 增加复杂的 `triggers[]` 或表单化规则模型。

按「是否为通用 Agent 底座必备能力」严格筛选后的边界清单：

| 候选项 | 是否属于 Agent 底座能力？ | 结论与理由 |
|---|---|---|
| **`SessionSchedules.arm()` 防休眠时钟漂移** | **是（Runtime 正确性缺陷修复）** | `src/session-schedules.ts:236` 将 `soonest - Date.now()` 一次性设为最长 24.8 天的单个 `setTimeout`；电脑休眠唤醒后 Node 单调计时器可能漂移导致漏触发。把单次 `setTimeout` 上限压到短周期重校（如 60s）仅需 **1 行代码**，零 API 膨胀，属于底层计时器正确性修复（与 KBot 无耦合，独立服务 KodaX CLI/Host）。 |
| **工具正常提前完结当前 Run（`endRun?: { reason?: string }`）及 `host_tool` 控制字段透传** | **是（双方已对齐并入 rev 4，非本期阻塞）** | 已与 `KodaX-next-dev` 对齐最终极简契约：在 `StructuredToolResult` 增加 `endRun?: { reason?: string }`（复用既有 `RunOutcome.signal = 'complete'` + `signalReason`，在 `coding` 层 `run-substrate.ts` 实现，优先级 `stop > handoff > 用户插话 > endRun`），并在未发布的协议 rev 4 内同步打通 `lease.complete(kind: 'host_tool')` → `reverseBridge` → `executeCapability` → `executeRunScopedTool` 对 **`endRun` 与 `handoff` 两个控制字段**的透传。待刷新 rev 4 tarball 后，KBot 的 `host_tool` 租约（`v0.1.15` Ticket #5）即可直接用 `endRun` 取代 `duty_mark_quiet` 的 `turn.stop()` 变通，并用 `handoff` 承接需恢复同一 Run 的人工接管。 |
| **`triggers[]`、`activeHours`、结构化日历表单、`missedPolicy` 策略族、`schedule.update` 暂停/恢复** | **否（属于产品/工作流编排层）** | KodaX 单 Session 内已有 5 段 cron + `create/list/delete`（与 Claude Code `CronCreate/List/Delete` 对齐）。把多规则组合、窗口时段、复杂错过策略塞进 SDK 会让 256 行底座迅速演变成业务调度框架，违背 `ADR-096` 与 `ADR-097~100` 的极简边界。 |
| **导出 `parseCron` 给 KBot `core/` 复用** | **否（破坏 `ADR-0016` 隔离）** | `KBot/core/` 禁止直接 import `@kodax-ai/kodax`（[0016-clean-core.md:7-11](../adr/0016-clean-core.md#L7-L11)），50 行纯解析函数留在 `KBot/core/` 自身零依赖更干净。 |
| **多 Bot 归属、临时会话隔离、SQLite 账本、目录 `watch` 策略、`待核对` 恢复机、建议卡、文本续接、OS `powerMonitor`** | **否（纯 KBot 业务与产品层）** | 强绑定 KBot 的产品语义、多引擎（`kodax` + `claude-cli`）与桌面端 UX，必须全部留在 KBot。 |

> 附：KBot 随包 `32af71103` 已带 ADR-100 的 `tool:after`、`path:read` 与 `item.notice.code`，KBot `engines/kodax/` 后续可按需采用以简化内部适配层，不需要 `KodaX-next-dev` 新增任何改动。

---

## 5. KBot 长期职责一次理顺的目标方案

### 5.1 核心领域模型：`Duty (1) : Triggers (N)`

将职责定义（做什么、谁负责、在哪汇报、上下文与状态）与触发规则（何时唤醒）彻底分离，参考 Temporal `ScheduleSpec` 的**触发器并集**与 OpenMausBot 的**人类可读规则**：

```ts
type DutyTrigger =
  | {
      id: string;
      kind: 'schedule';
      frequency: 'daily' | 'weekdays' | 'weekly';
      weekdays?: number[];       // weekly 时支持多选，如 [1, 3, 5]（0=周日）
      times: string[];           // 多时间点，如 ['10:00', '12:00', '14:00', '16:00', '18:00']
    }
  | {
      id: string;
      kind: 'timer';
      seconds: number;           // 间隔秒数（>= 5）
      firstAt?: number;          // 可选首次锚点
      window?: {                 // 可选活跃时段，覆盖「10:00-18:00 每 2 小时」
        start: string;           // 'HH:MM'（含）
        end: string;             // 'HH:MM'（不含或含需显式定义）
        weekdays?: number[];     // 可选限定星期
      };
    }
  | {
      id: string;
      kind: 'cron';              // 高级/工具模式可选：标准 5 段本机时间 cron
      expr: string;              // 如 '0 10-18/2 * * 1-5'
    }
  | {
      id: string;
      kind: 'watch';
      path: string;              // 文件/目录绝对路径
      marker?: string;           // 各自独立的目录指纹（允许定时 + 监听并存）
    };
```

**调度计算语义**：
- 单条 `Duty` 的下一次到期时间 `duty.due = min(nextFire(t, now) for t of timedTriggers)`；若同时含 `watch`，每次 `tick()` 检查每个 `watch` trigger 的 `marker` 是否变化，任一命中即唤醒整个 Duty，并刷新本次命中的时间/指纹。
- 所有触发器共享同一条 `duty.id` 的：
  - `goal`、`bot`、`chat`、`enabled`、`state`（天然互斥，同职责不会自己撞车）；
  - `missed` 策略（建议保留 `merge` / `skip`，并可评估引入类似 OpenMausBot/Orca 的错过宽限期，防止关机一周后开机触发过时早报）；
  - `suggestions` 去重集合与 `duty_run_journal` 中断核对现场。
- **表结构兼容**：在 `duties` 表新增 `triggers TEXT` 列（JSON 数组）；启动迁移时将旧列 `(kind, period, calendar, path, marker)` 自动转换为单元素 `triggers` 数组，旧列进入只读兼容期后再逐步清理。

### 5.2 补上被拆条掩盖的「上下文续接」短板

将 5 条「消息摘要」合为 1 条后，建议同步补齐 `dutyIndex`（[bot-work.mjs:223-229](../../product/workbench/core/bot-work.mjs#L223-L229)）：
- 借鉴 `hermes-agent`（`context_from: "self"`）和 `OpenMausBot`（`continuity`）：除了近期**文件交付索引**外，额外把本 `duty.id` 最近 1–3 次**已回复的文本摘要**（如 `ended` + `summary` 截断至 ~600–1000 字）注入 `dutyPrompt`。
- 这样 12:00 跑「消息摘要」时，能明确知道 10:00 已经汇报过哪些消息，真正实现「增量摘要、无新内容则 `duty_mark_quiet` 静默」。

### 5.3 UI 与主 Bot 工具升级

- **卡片展示**（[team-center.js:228-234](../../product/workbench/desktop/team-center.js#L228-L234)）：
  - 同一职责只展示 **1 张卡片**；触发规则按条渲染人类可读摘要，例如：`每日 10:00、12:00、14:00、16:00、18:00（本机时间）· 下次执行 2026/12/06 10:00`，多规则用 `；` 或多行紧凑标签展示。
  - 可选增强：团队中心长期职责区支持按**负责人 Bot 分组/筛选**。
- **编辑表单**（[team-forms.js:237-310](../../product/workbench/desktop/team-forms.js#L237-L310)）：
  - 日历规则内支持**添加/删除多个时间标签**（`+ 添加时间点`），并支持星期多选；
  - 表单整体支持 **`+ 添加触发规则`**，允许一条职责组合多套规则（如「工作日 10/14/18 点」+「周六 12 点」，或「文件变化」+「每日 18:00 兜底」）；
  - 底部实时预览用自然语言列出完整触发摘要与最近 1–3 次预计执行时间，避免手写 cron 出错。
- **Agent 工具（`schedule_task` / `manage_duty`）**（[team-work-tools.mjs:18-55,115-142](../../product/workbench/core/team-work-tools.mjs#L18-L55)）：
  - 新增 `triggers: DutyTrigger[]` 参数（保留旧单触发参数作为语法糖自动归一化为 1 元素数组，保证模型低出错率与向后兼容）；
  - 碰撞检测（[duties.mjs:46-59](../../product/workbench/core/duties.mjs#L46-L59)）同步从「同单触发碰撞」升级为「检测同 Bot 同会话下的相似职责/触发重叠」，引导模型优先 `manage_duty(update)` 合并时间点而非新建克隆行。

---

## 6. 未证实（仅见二手来源）

以下来自外部博客/镜像的细节未在官方一手文档正文核实，不作为本方案决策依据：
- Claude Code `/loop` 会话内 50 任务上限、8 位 ID、抖动精确阈值（周期 10% 上限 15 分钟 / 一次性提前 90 秒）——在本地 `C:\Works\PubProj\claudecode` 源码中已获印证，但在 `code.claude.com` 官方文档页面文本中仅部分提及。
- Claude Code Desktop 定时任务 7 天回溯上限与 `~/.claude/scheduled-tasks/<name>/SKILL.md` 存储路径。
- OpenAI Codex 桌面端 `.codex/automations/.../automation.toml` 存储格式、RFC 5545 `RRULE` 具体语法限制及无新项自动归档行为。

---

## 7. 未解问题（需产品拍板）

1. **是否开放 `cron` 高级触发器到 UI？** 建议：底层数据模型与 `manage_duty` 工具支持 `cron`（或先只用结构化 `schedule` + `timer(window)` + `watch`），桌面 UI 首版保持纯表单（多时间点 + 时段间隔 + 多规则），不暴露裸 cron 输入框；是否需要加一个「高级：Cron 表达式」折叠选项？
2. **存量已拆开的重复职责（如截图中的 5 条「消息摘要」）如何迁移？** 自动表迁移只能把每条旧记录升级为 1 条带 1 个 trigger 的新记录，不会贸然合并不同 `goal`；是否需要在界面或主 Bot 工具里提供一个「合并同类职责」动作，还是由用户/主 Bot 一次性手动合并？
3. **非文件类职责的文本续接窗口大小**：是否同意在本次改造中顺手把 `dutyIndex` 扩充为包含最近 1–3 次纯聊天回复的截断摘要（~800 字），解决「消息摘要」跨时段重复汇报问题？
4. **单次定时（`once`）与错过宽限期（`graceWindow`）是否纳入本期？** 例如「明天下午 3 点提醒我一次，跑完自动停用/归档」，以及电脑休眠超过 N 小时后 `merge` 模式是否自动降级为跳过并提示。
5. **`KodaX-next-dev` 侧是否需要同步跟进**：本次 KBot 改造本身对 SDK 零依赖；`KodaX-next-dev` 的 1 行休眠定时器防漂移修复和可选的「工具正常早停 Run」信号可完全解耦、单独排期，是否确认本次先不动 `KodaX-next-dev`？
