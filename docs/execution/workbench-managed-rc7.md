# KodaX rc.7 托管 Agent 桌面验收

本记录保留首次迁移时的验证结果。Windows 命令随后已切换到 SDK 原生 `bash` 和逐 Bot 审批；当前行为见[详细设计](../DD.md#一轮-agent-执行)。

2026-12-01 在 Windows 上验证。应用与根锁文件固定 `@kodax-ai/kodax@0.7.97-rc.7`。普通工作由本机 Host 调用 `runManagedTask`。内置模型使用 SDK 定义的推理强度，自定义连接可在模型服务中启用。思考指示来自供应商分片，工具活动来自实际调用。

| 检查 | 观测 |
| --- | --- |
| 切换前探针 | 两个并发自定义连接分别收到自己的测试凭据和模型 ID。请求具有 SDK 的网页搜索、读取和扩展工具，触发思考回调时能收到活动。拦截写入后没有文件。 |
| 文件隐私与权限 | 生产适配器拒绝读取、改写测试凭据及读取它的硬链接。递归搜索、列文件未返回受限资料。公开文件由原生 `edit` 成功修改。桌面覆盖拒写、准写、打开外部路径的交付文件。 |
| 桌面协作 | 空档案验证私聊委托与补件、群内点名、视觉同事两轮换模、技能、stdio MCP、职责触发与重开。使用回环模型，同一 SDK 和策略入口。 |
| 开发版真实私聊 | `deepseek/deepseek-flash` 读取新建的单行班次文件，用文件中的随机码回答，并由应到 23 箱、实到 19 箱算出缺 4 箱。工具记录只有读取文件。另一条调研通过网页搜索与读取，回答 TypeScript 的 npm latest 为 7.0.2、发布时间为 2026-07-08，与独立查询注册表结果一致。 |
| Windows 构建版真实私聊 | 从新档案先调研 Prettier。模型调用 SDK 的网页搜索与读取，返回稳定版 3.10.1、最低 Node.js 主版本 14，均与官方 registry 匹配。接着在同一私聊读班次文件，确认码 e4316c94、实收 19 箱、短缺 4 箱均正确，网络工具调用为零。两轮均收到思考事件。[模型原答和活动](evidence/workbench-managed-rc7/desktop-live.json) |
| Windows 命令 | SDK 接到含私有目录读禁区的沙箱策略时，此平台在进程启动前返回不可用。以写入标志文件的无害命令实测，未生成文件。Linux/macOS 命令后端本轮未实机验证。 |

最终提交前复验通过 40/40 项单测与集成测试、源码 Electron 回归、Windows 构建和构建版桌面回归。最终两项收尾为桌面活动刷新和 SDK 临时分页引用处理，真实供应商的两条私聊记录取自收尾前的 Windows 构建。

### 复跑

仓库根目录执行以下 PowerShell 命令。`npm run test:desktop` 使用临时档案与本机模型端点。

```powershell
npm test
npm run test:desktop
npm run build
node product/workbench/test/desktop.mjs (Resolve-Path product/workbench/dist/win-unpacked/KBot.exe).Path
```

使用已有的 DeepSeek 环境凭据可单独复跑真实私聊。以下命令通过桌面发送两条消息，从原私聊获得答案，另查 npm 官方 registry 验证结果。运行日志包含合成材料的答案和活动名称。实际用量由模型服务结算。

```powershell
$env:KBOT_MANAGED_LIVE = '1'
try {
  node product/workbench/test/desktop.mjs (Resolve-Path product/workbench/dist/win-unpacked/KBot.exe).Path
} finally {
  Remove-Item Env:KBOT_MANAGED_LIVE
}
```

Windows 构建版还复现了协作者的读取记录在切换「减少动态效果」时消失：Host 已记录完成，桌面仍显示先前的快照。修复后窗口根据新的活动事件更新状态。

额外一次不提供资料入口的 TypeScript 发布日期调研超过四分钟，验收器取消了该回合。该尝试未计为成功。

### 已知边界

Windows 任意 Shell 与工作台私有文件隔离的上游接点是 SDK 命令后端对 `filesystem.denyRead` 的支持。复验时，应让普通工作目录的命令成功，同时拒绝读取私有路径及其别名，子进程也要受限。SDK 回合内的自动上下文压缩沿用原实现，本轮未专门压测长对话。历史档案与新版工作台使用同一份产品数据模型。
