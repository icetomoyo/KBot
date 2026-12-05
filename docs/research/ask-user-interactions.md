# KBot 怎样让用户回答 Bot 真正要问的问题？

本文记录实现前的调查，KBot 基线为 `99a4482c`。实现后的数据流和操作见[详细设计](../DD.md#私聊提问与职责建议)。

2026-12-05 核对 KBot 工作区和随包 SDK `ddf44fea8`。**当前版本的 Host 已能让模型提问、等待、取得结构化答案并在原回合继续。KBot 缺了开放提问工具和接收问题交互这两步。** 截图中的「接受」办理的是职责建议，后端收到的是整段建议文本；用户心里选的 A、B 或 C 没有进入这次点击。[工作台工具清单](../../product/workbench/engines/kodax/native-tools.mjs#L10-L36) · [Host 交互监听](../../product/workbench/engines/kodax/host.mjs#L122-L140) · [接受建议的实现](../../product/workbench/core/workbench.mjs#L989-L997)

## 一次点击分别会做什么

| 用户要解决的事 | 当前实际行为 | 对桌面设计的含义 |
|---|---|---|
| Bot 正在办事，需要用户选方案或补一句话 | KBot 由工具清单生成 Session 的 `policy.tools`，其中没有 `ask_user_question`。Host 观察器也只分派 `permission`。[清单与策略](../../product/workbench/engines/kodax/host-turn.mjs#L77) · [类型过滤](../../product/workbench/engines/kodax/host.mjs#L129) | 即使只把工具加进清单，桌面也收不到可回答的问题。两端需要一起接通。 |
| 定时巡检发现一件值得后续办的事 | `duty_submit_suggestion` 只收主题和正文。卡片提供接受、忽略、拒绝。接受会调用 `submit` 立即启动或排队一轮后续工作，工作台在历史里记录系统消息「同意继续办理这项建议……」。[职责工具](../../product/workbench/core/duty-turn.mjs#L29-L45) · [建议卡](../../product/workbench/desktop/conversation.js#L416-L428) · [提交与排队](../../product/workbench/core/workbench.mjs#L947-L961) · [消息作者](../../product/workbench/core/workbench.mjs#L472) | 「接受并排队」解决同时受理两项工作的需求。正文里即使列了选项，这个动作也只能表达「继续办」。 |
| 工具即将执行需要批准的动作 | Host 发布 `permission`，KBot 按请求返回权限决定及适用的授权范围。[Host 适配器](../../product/workbench/engines/kodax/host.mjs#L122-L140) · [审批卡](../../product/workbench/desktop/conversation.js#L402-L414) | 界面应明确展示要执行的动作。选择调查方向和批准后续写入各有自己的记录。 |
| 后台派单缺材料，用户可能稍后才回来 | 专员通过 `request_assignment_input` 登记缺件；收到材料后，`resume_assignment` 以原派单 ID 续办。[工具定义](../../product/workbench/core/team-work-tools.mjs#L87-L99) · [补件状态和队列](../../product/workbench/core/team-assignments.mjs#L99-L131) | 可以复用题卡外观，保留原工作归属和可跨轮次的待办状态。 |

## 用已安装 SDK 验证

在临时 Host home 创建独立会话，仅开放 `ask_user_question`，模型端指向本机 HTTP 测试服务。第一份模型回包提出两道题。用 `interaction.list` 读到一个 `question_multi`，向 `interaction.respond` 为第一题提交自填答案「只看测试目录」，第二题留空。第二次模型请求的工具回执含第一题原文、`custom_inputs` 和第二题的 `unanswered`。同一个 `runId` 最终完成。随后用另一个请求 ID 回答已结问题，得到 `already_resolved`。共两次本机模型请求，付费请求为零。[锁定版本](../../product/workbench/package.json) · [Host 问答契约](https://github.com/icetomoyo/KodaX/blob/ddf44fea8614374b8b8f9c04cd99e629c7353579/src/host-protocol/interaction.ts#L106-L167) · [回答回执与请求去重](https://github.com/icetomoyo/KodaX/blob/ddf44fea8614374b8b8f9c04cd99e629c7353579/src/host-protocol/interaction.ts#L186-L213)

协议区分选项题 `question`、题组 `question_multi` 和文本题 `question_input`。前端应展示选项的 `label`，回传约定的 `value`，并按 `multiSelect`、选择数上下限、`allowCustomInput` 渲染控件。题组用**原始题文**作答案键，工具会拒绝重复题文。每项待答交互另有独立的 `id`、`sessionId` 和 `runId`。一个题组里的两题，与同时挂起的两次提问，有不同的提交边界。[题型与选项约束](https://github.com/icetomoyo/KodaX/blob/ddf44fea8614374b8b8f9c04cd99e629c7353579/src/host-protocol/interaction.ts#L19-L56) · [交互标识与回答协议](https://github.com/icetomoyo/KodaX/blob/ddf44fea8614374b8b8f9c04cd99e629c7353579/src/host-protocol/interaction.ts#L106-L166) · [题组校验](https://github.com/icetomoyo/KodaX/blob/ddf44fea8614374b8b8f9c04cd99e629c7353579/packages/coding/src/tools/ask-user-question.ts#L202-L225)

## 其他客户端怎样做

| 参考实现 | 用户看到的行为 | KBot 值得借用的做法 |
|---|---|---|
| KodaX 自带 REPL，同一提交 | 多题有各自的页签和草稿，答完一题会进入下一题，最后到提交页。该版本 REPL 要求逐题作答才提交；本次实测 Host 协议也接受部分答案。[交互卡模型](https://github.com/icetomoyo/KodaX/blob/ddf44fea8614374b8b8f9c04cd99e629c7353579/packages/repl/src/ui/components/interaction-card-model.ts#L369-L412) | 题组先收集、后提交。是否容许显式跳过，可由桌面决定。 |
| Claude Agent SDK | 宿主在 `canUseTool` 识别 `AskUserQuestion`，展示题目和带说明的具体选项。用户可以选择或自填，宿主把答案按题文回给 Claude。也可另行表达「退出题卡，改用聊天回答」。[官方回调流程](https://code.claude.com/docs/en/agent-sdk/user-input#handle-clarifying-questions) · [答案格式](https://code.claude.com/docs/en/agent-sdk/user-input#response-format) | 即便审批和提问共用一个底层回调，操作上也要把「你选什么」说清楚。 |
| OpenCode | `question` 等待用户完成表单。其应用的组件测试覆盖多选、自填、按题切换；正常提交和关闭有独立通道，未答题会在回给模型的结果里标明。[工具说明](https://opencode.ai/docs/tools/#question) · [组件测试](https://github.com/anomalyco/opencode/blob/99d24420c78678f67a0a5d3b0b41b493c52739a7/packages/app/component-tests/session-question-dock.spec.ts#L324-L368) · [提交和取消](https://github.com/anomalyco/opencode/blob/99d24420c78678f67a0a5d3b0b41b493c52739a7/packages/core/src/tool/plugin/question.ts#L29-L108) | 关闭、跳过、已选答案分别处理。让用户看到答案会发给哪个 Bot、回答哪道题。 |

## 七个本地项目的取舍

本表按用户提供的七个 checkout 核对。链接固定到实际读取的提交。上节 OpenCode 链接对应此前调研的版本，下表用本机 `2bf2468018`。另在本机运行了 KodaX-Space 的题目规则、键盘和交互标识三组测试，14 项通过。其余比较来自生产路径与测试源码的静态阅读；没有把七个应用的桌面端逐一启动做可用性测试。

| 项目与提交 | 用户实际怎样答 | 对 KBot 的取舍 |
|---|---|---|
| KodaX-Space `28e050ea` | 同会话的不同请求各有卡，可先点后来的一项，全局快捷键只作用于队首。一次调用里的多题则逐页收集。Daemon 题组支持保留已答项并跳过余题；旧嵌入路径的跳过语义不同。[题组](https://github.com/KodaX-AI-dev/KodaX-Space/blob/28e050eae10685aff1b385c2badfdd7df22f7af3/apps/desktop/renderer/src/features/ask-user/AskUserInline.tsx#L190-L253) · [多请求与定位](https://github.com/KodaX-AI-dev/KodaX-Space/blob/28e050eae10685aff1b385c2badfdd7df22f7af3/apps/desktop/renderer/src/features/ask-user/AskUserInline.tsx#L470-L558) · [嵌入路径](https://github.com/KodaX-AI-dev/KodaX-Space/blob/28e050eae10685aff1b385c2badfdd7df22f7af3/apps/desktop/electron/kodax/real-session.ts#L1770-L1803) | 作为桌面主参照。允许任选一项，长卡收成摘要，给当前在编辑的卡独占键盘焦点。|
| pi `800bd8273` | TUI 的 `question`、`questionnaire` 是扩展示例。后者按题 ID 暂存选项或自填内容，可往返页签，多题全部作答后在提交页结束。单题扩展示例还声明了顺序执行。[题组与返回](https://github.com/earendil-works/pi/blob/800bd82733d8ef7bbface0d9dc687b9bb857af19/packages/coding-agent/examples/extensions/questionnaire.ts#L138-L229) · [注册条件](https://github.com/earendil-works/pi/blob/800bd82733d8ef7bbface0d9dc687b9bb857af19/packages/coding-agent/examples/extensions/question.ts#L44-L74) | 借用翻题保留答案。KBot 额外提供显式跳过，避免因为一个暂时答不了的问题卡住整组。 |
| Codex `3ce8141ab3` | TUI 将后来的独立请求排队，提交当前请求后立即展示下一项；历史回显题文、答案和附注。工具层同时提供等待答案的同步路径，以及发送题目后立即返回受理回执的异步路径。[并发队列测试](https://github.com/openai/codex/blob/3ce8141ab3590a1afb0e5845e2e1e90647f36910/codex-rs/tui/src/bottom_pane/request_user_input/mod.rs#L1765-L1789) · [答复回显](https://github.com/openai/codex/blob/3ce8141ab3590a1afb0e5845e2e1e90647f36910/codex-rs/tui/src/history_cell/snapshots/codex_tui__history_cell__request_user_input__tests__completed_and_interrupted_results.snap#L7-L15) · [等待答案](https://github.com/openai/codex/blob/3ce8141ab3590a1afb0e5845e2e1e90647f36910/codex-rs/core/src/tools/handlers/request_user_input.rs#L69-L92) · [异步受理](https://github.com/openai/codex/blob/3ce8141ab3590a1afb0e5845e2e1e90647f36910/codex-rs/core/src/tools/handlers/request_user_input_async.rs#L130-L150) | 默认打开最早项，允许手动切换。前台问答和后台待办分别记录「已回答」与「已受理」。 |
| OpenCode `2bf2468018` | Web classic 把多题作为一份表单，可点进度段切题、回填、自写；草稿按表单标识缓存。提交时空题会作为未答交还模型。独立请求优先看当前会话，然后遍历子会话。[题内进度](https://github.com/anomalyco/opencode/blob/2bf24680183c704a3e9168347c14f5f335d3a71e/packages/app/src/session/requests/session-question-dock-classic.tsx#L417-L455) · [草稿与提交](https://github.com/anomalyco/opencode/blob/2bf24680183c704a3e9168347c14f5f335d3a71e/packages/app/src/session/requests/question-controller.ts#L29-L89) · [空题与取消](https://github.com/anomalyco/opencode/blob/2bf24680183c704a3e9168347c14f5f335d3a71e/packages/core/src/tool/plugin/question.ts#L87-L107) · [会话优先级](https://github.com/anomalyco/opencode/blob/2bf24680183c704a3e9168347c14f5f335d3a71e/packages/app/src/session/requests/session-request-tree.ts#L21-L49) | 用题号切同一请求的题，用来源与标题切不同请求。提交前说明哪些题会以未答结清。 |
| ZCode `a4b44451` | V4 可保留多个请求，桌面取首个可渲染项。桌面单选可自动前进，末题可直接提交，多选有独立推进动作。移动端折叠题卡能继续阅读上下文。普通问答支持可配置的五分钟空答继续，权限审批有独立规则。[独立请求](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/packages/ui/src/v4/V4InteractionDialogs.tsx#L124-L146) · [单选推进](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/packages/ui/src/ElicitationDialog.tsx#L453-L485) · [展开与收起](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/docs/ui/ask-user-question-header-title.md#L5-L19) · [空答策略](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/docs/ask-user-question-auto-resolution.md#L3-L35) | 采用收起和自然换行。KBot 第一版建议选中后显式提交；后台人可能隔天才回来，计时器不能替人作出职责决定。 |
| Grok Build `2bdd1d6a` | 内置 `ask_user_question` 通过会话队列逐个展示调用；一份调用可含多题。Pager 支持选择加自由备注、部分提交，焦点可以先回到会话；整组取消有单独回执。[会话调度](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/spawn.rs#L2312-L2384) · [部分答案](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/src/views/question_view.rs#L787-L849) · [焦点与返回](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/src/app/agent_view/interactions.rs#L494-L558) | 借用「先看上下文，再回来答」。KodaX 的单选自填与选项共用一个答案位置；额外备注须有协议落点才提供。|
| Orca `49a550a3745` | 单 Bot 的待答事项显示来源标题、数量和翻页入口；事项内还有自己的题号。Bot Items 部分回复后可保留该事项的余题；群组视图另可按成员和待处理状态筛选。[事项导航](https://github.com/stablyai/orca/blob/49a550a374576ee521b50fc4d9851819403c7fd8/src/renderer/src/components/native-chat/bot-items/BotChatOpenQuestionCard.tsx#L135-L205) · [余题用例](https://github.com/stablyai/orca/blob/49a550a374576ee521b50fc4d9851819403c7fd8/src/renderer/src/components/native-chat/bot-items/BotChatOpenQuestionCard.multi.test.tsx#L108-L160) · [群组筛选](https://github.com/stablyai/orca/blob/49a550a374576ee521b50fc4d9851819403c7fd8/src/renderer/src/components/bots/BotGroupItemsPanel.tsx#L39-L90) | 总控显示谁在等、等哪件事。要特别区分语义：KodaX 的原生题组一经提交即结清，要稍后补答应先收起；长期职责可以有自己的未决状态。 |

**直接影响 KBot 选择的分歧**是「一个请求能否分次完成」。OpenCode 和已验证的 KodaX Host 能把空题作为未答结清，Orca 的持久事项却可以保留剩余题。因此，KBot 在前台提供「收起，稍后答」和「提交已答项」两种明确动作；在后台按职责事项保存用户选的值。外层「2 项待答」始终指独立请求，内层「第 1 / 2 题」只指当前请求。具体文案、按钮和竞态验收见[桌面交互方案](../design/ask-user/interaction.md)，可直接打开[离线交互示例](../design/ask-user/preview.html)体验。

## 建议的第一版

1. **先接通前台私聊。** 在 KodaX 适配器开放原生工具，按 `interaction.kind` 分派提问和审批。桌面从当前会话订阅待答列表，输入区显示「开源项目管理员等你回答」，上方保留该 Bot 的上下文。用户提交后按原 `interactionId` 回传，回显已选答案，再由同一 Run 继续。切换会话或收起卡片只影响展示。SDK 调用继续收在引擎目录。
2. **给用户可以作答的问题。** 以截图为例，题目写「这次巡检遇到同名标签冲突，下一步怎么做？」选项写「先核对远端标签来源」「本次跳过并记录」「逐仓决定」，另给「其他答复」。受影响的仓库和标签放在可展开详情。若还需要改变以后每轮巡检的规则，单独明确作用范围，再提交对应变更。
3. **为并发保留边界。** 同一次提问的相关子题显示为「1/2、2/2」，点击选项先记草稿，一次提交题组。不同 Bot 或不同调用发来的独立问题按 ID 单独保存，入口显示待答数。回答其中一个时，其余问题及草稿保留。点击收起、显式跳过、提交、停止回合分别有自己的动作。重连先以 Host 当前待答列表校对。
4. **后台职责保留待办。** 巡检发现的问题可以留给下次打开工作台的人。若决定为职责建议增加 A/B/C，应把选项和所选答案持久化在该条建议上，并让续办回合拿到所选值。涉及覆盖标签等具体写操作时，按原权限策略评估。实时等待和异步待办可以共用选项控件。

首轮验收建议覆盖一题自填、两题一次提交、两次独立提问只结清其中一次，以及聊天页和团队总控重复回答同一题。再验证切换会话保留草稿、停止原 Run 后过期按钮失效、原回答在工具回执中仅到达一次。[Host 可查询的待答状态与响应状态](https://github.com/icetomoyo/KodaX/blob/ddf44fea8614374b8b8f9c04cd99e629c7353579/src/host-protocol/interaction.ts#L183-L213)

## 未解问题

普通提问在完整 Host 进程重启后的可恢复范围，本次没有实测。窗口重连和 Host 重启要分别验证。后台职责是否允许长时间占用一个等待人的 Run、是否允许一个群成员替另一个成员作答，则是产品决策；第一版前台私聊可以独立落地。
