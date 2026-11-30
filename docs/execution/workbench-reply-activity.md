# KBot 0.1.9 桌面工作过程

从解压的 Windows 发行包启动 Electron，使用独立档案和本机流式模型端点。文件读写、跨 Bot 委托、审批和 stdio MCP 均经过工作台的正常入口。测试端点可以暂停发包，便于在真实窗口截取短暂的状态。截图里的秒数包含这段等待时间。

| 阶段 | 在桌面上看到的结果 |
| --- | --- |
| [等待首字](../assets/kbot-design/space-workbench/0.1.9/reply-wait.png) | 图文专员收到带会议笔记的请求，头像下显示旋转指示和耗时。 |
| [思考](../assets/kbot-design/space-workbench/0.1.9/reply-thinking.png) | SDK 收到上游思考分片后，状态换为「正在思考」。模型的原始思考内容没有出现在对话中。 |
| [工具运行](../assets/kbot-design/space-workbench/0.1.9/reply-tool-running.png) | KBot 已查到 MCP 工具，用户已放行。截图时本机服务正处理 `资料查询 / lookup_note`，随后返回 `note-41`。 |
| [等待决定](../assets/kbot-design/space-workbench/0.1.9/reply-approval.png) | 图文专员已读取会议笔记，在本条回复内申请写入 `actions.md`。旋转停止。拒绝后磁盘没有该文件，下一轮明确允许后才写入。 |
| [私聊委托](../assets/kbot-design/space-workbench/0.1.9/active-delegation.png) | 发布专员请图文专员核对版本。图文专员读取笔记，发布专员负责向用户问缺少的版本。切换到别的会话再返回，仍可看见原进展。 |
| [群里点名](../assets/kbot-design/space-workbench/0.1.9/reply-group-tools.png) | 群内点名图文专员，由它读取会议速记技能和发布说明并回复 v8。冷重开后，原回复下仍可查看已完成的工具操作。 |
| [完成交付](../assets/kbot-design/space-workbench/0.1.9/conversation.png) | 用户补充 v8 后，发布专员在原私聊交付 `release.md`。打开本机文件可读到「明细显示 v8」，其下的工作过程默认折叠。 |

从仓库根目录运行 `npm run test:desktop` 可复跑上述操作。`npm run release` 会在重新打包后用解压的发行版复验。
