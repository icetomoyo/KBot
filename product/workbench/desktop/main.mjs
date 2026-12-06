import {
  app,
  BrowserWindow,
  BaseWindow,
  Tray,
  Menu,
  Notification,
  nativeImage,
  clipboard,
  ClipboardItem,
  ipcMain,
  dialog,
  powerMonitor,
  screen,
  shell,
  systemPreferences,
} from 'electron';
import { execFile,spawn } from 'node:child_process';
import { readFile,writeFile,rename,rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { opensWithSystemApp } from './file-types.js';
import { dirname,join } from 'node:path';
import { describePath, clipboardBytes, clipboardPaths, pastedPaths } from './file-references.mjs';
import { webLink } from './web-link.mjs';
import { approvalInbox } from './approval-inbox.mjs';
const src = (p) => fileURLToPath(new URL(p, import.meta.url));
const appIcon = src(process.platform === 'win32' ? './icons/kbot.ico' : './icons/kbot.png');
const sourceApp = Boolean(process.defaultApp);
const windowsAppId = sourceApp ? 'ai.kodax.kbot.workbench.dev' : 'ai.kodax.kbot.workbench';
if (process.platform === 'win32') app.setAppUserModelId(windowsAppId);
if (process.env.KBOT_WORKBENCH_HOME)
  app.setPath('userData', join(process.env.KBOT_WORKBENCH_HOME, 'desktop'));
const single = app.requestSingleInstanceLock();
if (!single) app.quit();
else
  start().catch(() => {
    dialog.showErrorBox('KBot', '桌面启动失败，请检查工作台依赖与数据目录');
    app.exit(1);
  });
async function start() {
  let win,
    host,
    tray,
    seq = 0,
    quitting = false;
  const requests = new Map();
  const sourceWindowAlerts = sourceApp && process.platform === 'win32';
  let frameFlashing = false;
  const inbox = approvalInbox({
    muted: process.env.KBOT_TEST_NO_NOTIFICATIONS === '1',
    notify(request) {
      if (quitting || win?.isFocused()) return;
      const title = 'KBot · 等待确认';
      if (sourceWindowAlerts) {
        // On Windows 10/11 both Notification and Tray.displayBalloon post Action Center toasts
        // that can relaunch the unpackaged source executable without its app path.
        if (win && !win.isDestroyed() && win.isVisible()) {
          win.flashFrame(true);
          frameFlashing = true;
        }
        return;
      }
      if (!Notification.isSupported()) return;
      const note = new Notification({ title, body: request.title + ' 中的 ' + request.bot + ' 需要你的决定' });
      note.on('click', () => {
        if (inbox.pending.has(request.id)) openChat(request.chat);
      });
      note.show();
      return () => note.close();
    },
  });
  async function openChat(chat) {
    if (!win) await createWindow();
    show();
    win.webContents.send('event', { type: 'open_chat', chat });
  }
  // Let the native menu or IPC handler return before tearing down its window.
  const quit = () => { setImmediate(() => app.quit()); };
  function buildTrayMenu() {
    return Menu.buildFromTemplate([
      { label: '打开 KBot', click: show },
      ...[...inbox.pending.values()].map((a) => ({
        label: '待确认 · ' + a.title + ' · ' + a.bot,
        click: () => openChat(a.chat),
      })),
      { label: '退出 KBot', click: quit },
    ]);
  }
  function updateTray() {
    if (!tray || quitting) return;
    const count = inbox.pending.size;
    tray.setToolTip(count ? 'KBot · ' + count + ' 项待确认' : 'KBot · 数字同事');
    if (!count && frameFlashing) {
      if (win && !win.isDestroyed()) win.flashFrame(false);
      frameFlashing = false;
    }
    if (process.platform !== 'win32') tray.setContextMenu(buildTrayMenu());
  }
  function invoke(op, args) {
    return new Promise((ok, fail) => {
      if (!host?.connected) {
        fail(Error('本机 Host 未连接'));
        return;
      }
      const id = ++seq;
      requests.set(id, { ok, fail });
      host.send({ id, op, args });
    });
  }
  const show = () => {
    if (!win) {
      createWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  app.on('second-instance', show);
  app.on('window-all-closed', () => {
    /* Keep the Host alive until the tray Quit action. */
  });
  await app.whenReady();
  const hostNode = sourceApp && process.env.KBOT_WORKBENCH_NODE;
  const runtime = hostNode || process.execPath;
  host = spawn(runtime, [src('../host.mjs')], {
    env: hostNode ? process.env : { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    windowsHide: true,
  });
  host.on('message', (m) => {
    if (m.event) {
      const e = m.event;
      if (e.type === 'approval_needed') {
        inbox.add(e);
        updateTray();
      } else if (e.type === 'approval_closed') {
        inbox.remove(e.id);
        updateTray();
      }
      win?.webContents.send('event', m.event);
      return;
    }
    const req = requests.get(m.id);
    if (!req) return;
    requests.delete(m.id);
    if (m.error) req.fail(Error(m.error));
    else req.ok(m.value);
  });
  host.on('exit', () => {
    inbox.clear();
    updateTray();
    for (const p of requests.values()) p.fail(Error('本机 Host 已退出'));
    requests.clear();
    if (!quitting)
      win?.webContents.send('event', {
        type: 'host_error',
        label: '本机 Host 已退出，请重开工作台',
      });
  });
  ipcMain.handle('workbench', async (e, op, args) => {
    if (!win || e.senderFrame !== win.webContents.mainFrame) throw Error('无效窗口');
    if(op==='useQuietScrollbars'){
      if(process.platform==='darwin')return systemPreferences.getUserDefault('AppleShowScrollBars','string')==='WhenScrolling';
      if(process.platform!=='win32')return false;
      // An absent DynamicScrollbars value uses the Windows default (automatic).
      return new Promise(resolve=>execFile(join(process.env.SystemRoot,'System32','reg.exe'),
        ['query','HKCU\\Control Panel\\Accessibility'],{windowsHide:true,timeout:2000},(err,out)=>{
          resolve(!err && !/^\s*DynamicScrollbars\s+REG_DWORD\s+0x0+\s*$/im.test(out));
        }));
    }
    if(op==='openSharedSkillsDir') {
      const dir=await invoke('sharedSkillsPath');
      if(!dir || await shell.openPath(dir)) throw Error('无法打开本机共享技能目录');
      return;
    }
    if(op==='openBotWorkspace') {
      const path=await invoke('botWorkspacePath',args);
      if(await shell.openPath(path)) throw Error('无法在文件管理器中打开 Bot 工作目录');
      return;
    }
    if (op === 'openDataDir') {
      const {root} = await invoke('dataSummary');
      if (await shell.openPath(root)) throw Error('无法打开工作台数据目录。');
      return;
    }
    if(op==='exportChat'){
      const {suggestedName,markdown}=await invoke('exportChat',{chat:args?.chat,includeWorklog:args?.includeWorklog===true});
      const file=await dialog.showSaveDialog(win,{title:'导出对话',defaultPath:suggestedName,
        filters:[{name:'Markdown',extensions:['md']}],properties:['showOverwriteConfirmation']});
      if(file.canceled || !file.filePath)return null;
      const temporary=join(dirname(file.filePath),'.kbot-export-'+randomUUID()+'.tmp');
      try {
        await writeFile(temporary,markdown,{flag:'wx',mode:0o600});
        await rename(temporary,file.filePath);
      } finally {await rm(temporary,{force:true});}
      return file.filePath;
    }
    if(op==='exportDiagnostics'){
      const file=await dialog.showSaveDialog(win,{title:'导出脱敏诊断',defaultPath:'KBot-diagnostics.json',filters:[{name:'诊断 JSON',extensions:['json']}]});
      if(file.canceled || !file.filePath)return null;
      const report=await invoke('diagnostics',{chat:args?.chat});
      await (await import('node:fs/promises')).writeFile(file.filePath,JSON.stringify(report,null,2),{mode:0o600});
      return file.filePath;
    }
    if (op === 'exportBackup') {
      const includeCredentials = args?.includeCredentials === true;
      const file = await dialog.showSaveDialog(win,{title:includeCredentials?'导出包含明文 API 密钥的工作台备份':'导出工作台备份',
        ...(includeCredentials && {buttonLabel:'保存含密钥的 ZIP'}),
        defaultPath:'KBot-备份-'+new Date().toISOString().slice(0,10)+'.zip',
        filters:[{name:'ZIP 备份',extensions:['zip']}],properties:['showOverwriteConfirmation']});
      if (file.canceled || !file.filePath) return null;
      return invoke('exportBackup',{destination:file.filePath,includeCredentials});
    }
    if (op === 'describePath') return describePath(args);
    if (op === 'pastedPaths') return pastedPaths(args);
    if (op === 'openWebLink') {
      const href = webLink(args);
      if (!href) throw Error('此链接无法在浏览器打开');
      await shell.openExternal(href);
      return;
    }
    if (op === 'pickFolder')
      return (await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: typeof args === 'string' ? args : undefined })).filePaths;
    if (op === 'clipboardRefs') {
      // The desktop harness injects its own URI list, including the empty clipboard.
      const fixture = process.env.KBOT_TEST_CLIPBOARD;
      const items = fixture
        ? [new ClipboardItem({'text/uri-list': new Blob([await readFile(fixture)],{type:'text/uri-list'})})]
        : await clipboard.read();
      const nativeFiles = !fixture && process.platform === 'win32'
        ? (await import('./windows-file-drop.mjs')).readFileDropList : undefined;
      const paths = await clipboardPaths(items,process.platform,nativeFiles);
      if (paths.length) return { paths };
      if (fixture || args?.readImage === false) return {};
      for (const type of ['image/png','image/jpeg','image/webp','image/gif']) {
        const image=await clipboardBytes(items,type);
        if (image.length) return {source:'data:'+type+';base64,'+image.toString('base64')};
      }
      return {};
    }
    if (op === 'hide') {
      win.hide();
      return;
    }
    if (op === 'quit') return quit();
    if (op === 'pickSkillZip')
      return (await dialog.showOpenDialog(win, { title:'选择技能 ZIP 压缩包', filters:[{name:'ZIP 压缩包',extensions:['zip']}], properties:['openFile'] })).filePaths[0] ?? '';
    if (op === 'pickFile')
      return (await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: typeof args === 'string' ? args : undefined })).filePaths[0] ?? '';
    if (op === 'pickFiles')
      return (await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] }))
        .filePaths;
    if (op === 'openFile' || op === 'revealFile') {
      const path = await invoke('validatedFile', args);
      if (op === 'revealFile' || !opensWithSystemApp(path)) {
        shell.showItemInFolder(path);
        return;
      }
      const error = await shell.openPath(path);
      if (error) throw Error('无法打开此文件');
      return;
    }
    return invoke(op, args);
  });
  function createWindow() {
    win = new BrowserWindow({
      icon: appIcon,
      show: process.platform !== 'win32',
      width: 1220,
      height: 810,
      minWidth: 650,
      minHeight: 500,
      backgroundColor: '#f8f8f6',
      autoHideMenuBar: true,
      webPreferences: {
        preload: src('./preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    if (process.platform === 'win32') {
      // Explorer reads the window's relaunch properties when creating its taskbar button.
      const executable = '"' + process.execPath + '"';
      win.setAppDetails({
        appId: windowsAppId,
        appIconPath: appIcon,
        appIconIndex: 0,
        relaunchDisplayName: 'KBot',
        relaunchCommand: sourceApp ? executable + ' "' + app.getAppPath() + '"' : executable,
      });
      win.show();
    }
    win.on('focus', () => {
      if (frameFlashing) {
        win.flashFrame(false);
        frameFlashing = false;
      }
    });
    win.on('close', (e) => {
      if (!quitting) {
        e.preventDefault();
        win.hide();
      }
    });
    win.on('closed', () => {
      win = undefined;
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    return win.loadFile(src('./index.html'));
  }
  tray = new Tray(process.platform === 'win32' ? appIcon : nativeImage.createFromPath(appIcon).resize({width: 32}));
  updateTray();
  if (process.platform === 'win32') {
    // Electron's automatic tray menu can silently drop a click when Windows denies foreground activation.
    // A visible native owner anchors the popup even while the workbench is hidden.
    // BaseWindow needs no renderer. Reuse it across popups and keep it off the taskbar.
    let menuOwner, menuOpen = false;
    tray.on('right-click', () => {
      if (quitting || menuOpen) return;
      const { x, y } = screen.getCursorScreenPoint();
      if (!menuOwner || menuOwner.isDestroyed()) {
        menuOwner = new BaseWindow({
          x, y, width: 1, height: 1, frame: false, show: false, opacity: 0, skipTaskbar: true,
        });
      }
      menuOwner.setPosition(x, y);
      menuOwner.showInactive();
      menuOpen = true;
      buildTrayMenu().popup({ window: menuOwner, callback: () => setImmediate(() => {
        if (!menuOwner.isDestroyed()) menuOwner.hide();
        menuOpen = false;
      }) });
    });
  }
  tray.on('click', show);
  powerMonitor.on('resume', () => host?.connected && host.send({ op: 'wake' }));
  let flushing=false,flushed=false;
  app.on('before-quit', (event) => {
    if(!flushed && host?.connected && win?.webContents.getURL() && !win.webContents.isCrashed()){
      event.preventDefault();
      if(!flushing){
        flushing=true;
        win.webContents.executeJavaScript("import('./ui.js').then(ui=>ui.flushDrafts())").then(()=>{
          flushed=true;app.quit();
        },error=>{
          flushing=false;
          dialog.showErrorBox('草稿保存失败',error.message);
        });
      }
      return;
    }
    quitting = true;
    inbox.clear();
    tray.destroy();
    if (host?.connected) host.disconnect();
  });
  await createWindow();
}
