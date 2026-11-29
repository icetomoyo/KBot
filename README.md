# KBot · 本地 KodaX 桌面产品

本项目使用正式包 **@kodax-ai/kodax@0.7.97-rc.3**。主 Bot、群聊、权限和交付保存在本机。RSIH 版本已独立迁移至同机 C:/Works/GitProj/RSIH/RSIBot，其接手入口为 HANDOFF.md。

## 当前工作台

在 Windows x64 上使用 Node.js 22.23.1 与 npm 10.9.8。从仓库根目录安装依赖并启动工作台。

```powershell
npm ci
npm start
```

`npm test` 运行单测，`npm run test:desktop` 验证真实 Electron 窗口。`npm run clean` 清理构建产物，`npm run build` 生成可直接打开的桌面目录，`npm run release` 生成 Windows 安装包、便携 ZIP 和校验文件。发布版使用内置运行时。[构建与发布说明](product/workbench/README.md)

## 历史验证入口

以下 PowerShell 命令用于从仓库根目录复现旧版桌面与浏览器验收。

```powershell
pnpm --dir product/app install --frozen-lockfile
pnpm --dir product/app run verify
$env:KBOT_HOME = Join-Path $env:LOCALAPPDATA 'KBot-KodaX/dev-profile'
$env:KBOT_MODE = 'deterministic'
pnpm --dir product/app run dev
```

打开控制台打印的本机链接。开发模式使用本地回环，安装 SDK 和打开界面均无需云模型凭据。独立 Node Host 也可用 pnpm --dir product/app start 做 stdio 诊断。请使用新的档案目录。桌面工程在 product/desktop，产品测试在 product/app/test 和 product/ui-tests。

[设计与验收](docs/README.md)

### 打开 Windows 桌面

在仓库根目录执行以下命令。正常退出后，使用相同数据目录可以重开原档案。

```powershell
pnpm --dir product/desktop install --frozen-lockfile
$env:KBOT_HOME = Join-Path $env:LOCALAPPDATA 'KBot-KodaX/dev-profile'
$env:KBOT_MODE = 'deterministic'
pnpm --dir product/desktop start
```

Electron 固定 45.3.1。如需离线安装，可将官方 win32-x64 压缩包的路径传给 product/desktop/install-runtime.ps1；脚本会先校验 SHA-256。[底座切换验收](docs/execution/kodax-migration.md)
