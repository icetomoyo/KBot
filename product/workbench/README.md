# KBot 桌面工作台

在仓库根目录运行以下命令。开发与发行使用 Windows x64、Node.js 22.23.1 和 npm 10.9.8。根目录的 `package-lock.json` 固定工作台依赖。

| 命令 | 结果 |
| --- | --- |
| `npm ci` | 按锁文件安装依赖，并准备 Markdown 渲染模块。首次启动或打包还会获取对应版本的 Electron。 |
| `npm start` | 从源码打开 KBot。关闭窗口后继续在托盘运行。右键托盘图标或打开「软件设置」，点「退出 KBot」即可结束后台运行。 |
| `npm test` | 运行 Host、工具、权限和 KodaX SDK 回归。 |
| `npm run test:desktop` | 用隔离档案、本机模型端点和真实 Electron 窗口验证协作、文件、管理操作和重开。 |
| `node product/workbench/test/desktop.mjs --handoffs` | 在原私聊补件、汇总异议、转群后打开成品；换材料和接单人再跑一次。 |
| `node product/workbench/test/desktop.mjs --debate` | 两位同事在同一群消息下回应彼此、修订意见，核对最后的共识和分歧。 |
| `pwsh -STA -File product/workbench/test/tray-windows.ps1` | 在交互式 Windows 桌面验证其他程序占用前台时的托盘菜单与完整退出。可加 `-Executable` 指定构建出的 KBot.exe。 |
| `npm run clean` | 清理 `product/workbench/dist/`。依赖和个人档案保留。 |
| `npm run build` | 生成 `product/workbench/dist/win-unpacked/KBot.exe`，保留整个目录即可运行。 |
| `npm run release` | 运行单测，重新打包 Windows x64 的 NSIS 安装程序和便携 ZIP，解压 ZIP 后跑桌面回归，通过后生成 `SHA256SUMS.txt`。 |

日常开发只需安装依赖并启动。在仓库根目录执行以下命令可以从头制作一份交付包。

```powershell
npm ci
npm run clean
npm run release
```

产物位于 `product/workbench/dist/`。安装用户打开 `KBot-<版本>-windows-x64.exe`。便携用户将同名 ZIP 完整解压到独立目录，再打开其中的 `KBot.exe`。两种方式共用内置的 Electron 和 Host 运行时。可以用 `Get-FileHash <文件> -Algorithm SHA256` 与校验文件逐项比对。

发布版本取自本目录 `package.json`。准备下一版本时，在仓库根目录用 `npm version patch --workspace @kbot/workbench --no-git-tag-version` 更新版本，检查并一起提交清单和锁文件。release 命令只生成本地产物。对外签名、创建 Git 标签和上传发行渠道由发行负责人另行安排。

首次打开点「添加模型连接」，或在左下角打开「软件设置 → 模型连接」。找到 DeepSeek、Zhipu Coding Plan 等供应商卡片，点「添加密钥」，在卡片内输入并保存 API Key。卡片支持更新、测试和移除密钥。如已在启动环境设置了对应环境变量，可显式选用该来源。地址、协议、默认模型和可选模型来自当前 KodaX SDK。自己的代理或其他兼容端点使用「添加自定义供应商」。

在右侧「Bot 资料与设置」选择供应商和模型，保存后应用于这位 Bot 的所有私聊、群聊和长期职责。输入框下方的「Bot 模型 · 模型名」打开这位 Bot 的资料栏。未单独指定的 Bot 跟随软件设置中的默认连接。群聊自动选择发言人时，实际发言的成员使用自己的模型。

私聊时可以把工作交给任意一位同事。接单 Bot 的回复位置会显示等待首字的耗时，以及最近三项工具或协作动作。模型提供思考信号时显示「正在思考」。需要许可时旋转指示停止，可在原处查看拟写内容并决定。群聊由实际接手的同事显示进展。完成后可在回复下打开交付文件，或展开「查看工作过程」核对工具和同事反馈。[桌面运行截图](../../docs/execution/workbench-reply-activity.md)

工作过程中，每项动作旁的 BotUI 头像对应实际执行者。私聊委托保留接单人的回复头像，在「正在请教」旁显示协作者的形象。审批卡也标明是哪位同事提出请求。新记录按 Bot 的固定 ID 保存身份，改名或与另一位同事同名后仍可辨认。[私聊协作截图](../../docs/assets/kbot-design/space-workbench/0.1.10/active-delegation.png)

对话支持 Markdown 标题、列表、任务清单、表格、引用和可复制代码块。回复过程中即可阅读已收到的排版。静态 HTML 支持表格、折叠说明、高亮等；如要展示 HTML 源码，请放在代码围栏内。点击 HTTP(S) 来源链接会打开系统浏览器，远程 Markdown 图片显示为可打开的链接。交付的 Markdown 和 HTML 文件在工作台内预览，HTML 使用相同的标签白名单，脚本、表单、嵌入网页和自定义样式会被过滤。[桌面实测画面](../../docs/assets/kbot-design/space-workbench/0.1.12/rich-reply.png)

当创建同事需要你确认时，原对话中会出现「创建视觉助理」这样的卡片，直接列出提议人、新同事的职责、供应商、模型和权限。若跟随默认连接或模型，卡片也会标明。选择「确认创建」后即可在侧栏找到这位同事。[主 Bot 提议](../../docs/assets/kbot-design/space-workbench/0.1.6/create-colleague.png) · [具名同事提议（窄窗）](../../docs/assets/kbot-design/space-workbench/0.1.6/peer-create-narrow.png)

侧栏「找同事或群聊」可用 Ctrl+K 打开，支持按名字、拼音全拼、首字母和职责搜索。看头像和职责可以区分同名同事。↑↓ 选人，Enter 进入对话。侧栏保留最近的对话、正在工作和等你处理的对话；点「全部」可浏览完整名单。

私聊里输入 `@` 可找其他同事协作，群里的 `@` 候选来自本群。要点名的人还没入群时，点「管理群成员」，搜索并勾选同事，保存后回到原草稿，按 Enter 或 Tab 插入点名。加人和点名都不会自动发送草稿。

在软件设置的「工具与技能」中，从含 `SKILL.md` 的文件夹或 ZIP 安装整个技能包。模板、参考资料和脚本会一起复制到当前档案，之后可用 `/` 引用。已有同名技能时会提示核对。MCP 支持手填服务参数，也可导入服务提供方给出的 `mcpServers` JSON。请求头和环境变量保存在本机凭据文件。

输入 `$` 引用文件、目录或 MCP 服务，`/` 选择已配置的技能。文件候选来自当前对话引用过的路径、交付文件，以及接单 Bot 的工作目录。群里选定接单同事或点名一位成员后，可以检索该成员工作目录。其他位置的文件可用「＋ 引用」选择或直接拖入。选择 MCP 会把服务名交给 Bot，实际调用遵循工具权限。

三个前缀都支持半角和全角。用上下键选择，Enter 或 Tab 插入，Esc 关闭。输入「预算 $500」后按 Enter 会直接发送普通消息。群聊点名会交给选中的成员处理，私聊里由原接单 Bot 回复，可按需要委托提到的同事。悬停文件引用可见完整路径，点图片缩略图可放大。切换对话会保留各自的草稿。

文件和目录引用把路径交给接单 Bot，后续读取遵循该 Bot 的工具权限。输入框支持粘贴截图、拖入 PNG、JPEG、WebP 和 GIF，保存发送时的静态画面，最长边为 2560 像素。内置模型的图片能力取自 KodaX SDK，自定义连接可在模型连接卡片勾选「此模型支持图片输入」。

图片可以直接发给任何同事。视觉模型可查看原图，文本模型收到本条附件的引用，可以查询同事当前的职责、模型和能力，按需委托并在原对话回复。团队缺少合适同事时，接单人可以查找已配置的模型并按自己的写入权限创建同事。在群里也可以直接贴图，由群成员按任务分工，或用 `@` 指定接单人。[0.1.5 真实双轮换模验收](../../docs/execution/evidence/workbench-capabilities/README.md)

0.1.4 桌面验收在同一条群消息里引用发布说明、粘贴截图并用 `/会` 选中「会议速记」。本机模型端点收到的 PNG 与测试剪贴板事件中的原图逐字节相同。图文专员读取了技能和文件，并以自己的身份回复版本 v8。冷重开后仍可查看原图。[输入草稿](../../docs/assets/kbot-design/space-workbench/0.1.4/mixed-composer.png) · [群聊消息](../../docs/assets/kbot-design/space-workbench/0.1.4/group-review.png) · [接单 Bot 正在协作](../../docs/assets/kbot-design/space-workbench/0.1.4/active-delegation.png)

0.1.3 的 Windows 便携包在同一测试档案验证了这条路径。发布专员收到 v8 补件，生成 Markdown，图文专员从群里读取同一文件并回复 v8。验收使用 KodaX Runner 和本机回环模型。可查看[窄窗资料编辑](../../docs/assets/kbot-design/space-workbench/0.1.3/narrow-profile.png)、[实时协作](../../docs/assets/kbot-design/space-workbench/0.1.3/active-delegation.png)、[写入确认](../../docs/assets/kbot-design/space-workbench/0.1.3/write-confirmation.png)、[补件与交付](../../docs/assets/kbot-design/space-workbench/0.1.3/conversation.png)、[打开文件](../../docs/assets/kbot-design/space-workbench/0.1.3/opened-delivery.png)、[群内复核](../../docs/assets/kbot-design/space-workbench/0.1.3/group-review.png)及[实际交付文件](../../docs/assets/kbot-design/space-workbench/0.1.3/release.md)。

新档案默认在 `%LOCALAPPDATA%\KBot\workbench`。需要独立验证时，在启动前将 `KBOT_WORKBENCH_HOME` 指向测试目录。

## 托管 Agent 与联网调研

工作台使用 KodaX SDK 0.7.97-rc.7。给已配置模型的同事发送普通私聊即可开始调研或处理文件。在「软件设置 → 模型服务」中，可为确实支持推理强度的自定义连接开启推理。内置供应商使用 SDK 模型配置。Windows 命令按 Bot 的权限设置执行。使用「写入时询问」可先查看命令，再决定是否允许以本机账号运行。真机验证和可复跑的命令见[验收记录](../../docs/execution/workbench-managed-rc7.md)。
