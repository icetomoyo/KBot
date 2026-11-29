# KBot 桌面工作台

在仓库根目录运行以下命令。开发与发行使用 Windows x64、Node.js 22.23.1 和 npm 10.9.8。根目录的 `package-lock.json` 固定工作台依赖。

| 命令 | 结果 |
| --- | --- |
| `npm ci` | 按锁文件安装依赖，并准备 Markdown 渲染模块。首次启动或打包还会获取对应版本的 Electron。 |
| `npm start` | 从源码打开 KBot。退出窗口可在托盘继续运行。 |
| `npm test` | 运行 Host、工具、权限和 KodaX SDK 回归。 |
| `npm run test:desktop` | 用隔离档案、本机模型端点和真实 Electron 窗口验证协作、文件、管理操作和重开。 |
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

首次打开可点「添加模型连接」，也可从左下角「软件设置 → 模型连接」填写 Key、测试并保存。打开任一同事私聊，点右上角「Bot 资料与设置」或输入框下方的模型名称，可单独修改该 Bot 的模型和工具权限，新档案默认在 `%LOCALAPPDATA%\KBot\workbench`。需要独立验证时，在启动前将 `KBOT_WORKBENCH_HOME` 指向测试目录。
