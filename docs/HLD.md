# KBot 高层设计

新内核从新的源码目录和 SQLite schema 开始。KBot 负责同事之间的关系和工作的连续性。KodaX SDK 负责一位 Bot 的一轮 Agent 执行。首版在本机 Host 进程调用 rc.7 的公开入口 runManagedTask。

```mermaid
flowchart LR
  UI[Electron · Bot 与群聊] --> Core[KBot Host · 身份 / 会话 / 委托 / 职责]
  Clock[定时 / 文件事件 / 重开补查] --> Core
  Core --> Adapter[AgentEngine · KodaX 适配]
  Adapter --> Runner[KodaX SDK Managed Agent]
  Runner --> Model[当前 Bot 的模型连接]
  Runner --> Gate[Host 工具策略 · 实际动作与目标]
  Gate --> Local[文件 / 命令 / MCP / 技能工具]
  Gate --> Team[同事协作 / 记忆 / 长期职责]
  Team --> Core
```

| 所有者 | 职责 |
|---|---|
| 桌面 | Bot 与群的导航、对话、资料栏、模型服务设置、必要的工具决定、通用文件交付、托盘生命周期。Key 录入后交给本机受保护的凭据存储。 |
| KBot Host | 保存 Bot、群成员、消息、谁向谁委托、结果回哪里、职责何时到期。只把当前 Bot 可用的上下文和工具传入适配器。定时触发与人在对话框交办共用同一执行入口。 |
| AgentEngine 适配 | 将产品定义的回合、模型连接和受控工具映射到 SDK，返回输出、工具结果和终态。SDK 专属对象及恢复细节留在适配内。 |
| KodaX | 通过公开 SDK 处理模型通信、工具循环和会话记录。工具真正执行之前回到 Host 检查本次动作。 |

**执行只有一条生产路径。** 新桌面连接本机 Host，Host 使用进程内托管 Agent。核心与桌面不导入 `@kodax-ai/kodax`。Bot 记录 `engine`，首版唯一可用值为 `kodax`。今后是否接 RSIH、Codex、Gemini CLI 或 Pi，取决于相应适配能否兑现工具授权、取消和连续性。单轨决定与旧 daemon 目标的关系见 [ADR 0016](adr/0016-clean-core.md)。

**一个档案支持能力组合。** 文件、命令、记忆、MCP、技能与定时任务可以同时配置。各 Bot 得到与其配置和当前委托相符的工具。增加某项能力不应要求切换整个 Host 的运行方式。主 Bot 和专员共用调用入口，执行时从受理会话确定接单人和结果去向。

**存储有两个所有者。** KBot 保存用户看得见的消息、委托和产物引用；适配器保存或引用 SDK 会话，不复制整本执行账。同一 Bot 在不同私聊、群和幕后委托中的可见材料各有范围。重开恢复工作关系，遇到上次外部动作结果未知时先核对再继续。
