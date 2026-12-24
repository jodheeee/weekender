// Weekender 데스크톱 앱 (Electron). 서버(server/index.js)를 이 프로그램 안에서 그대로 띄우고 창으로 보여 준다.
//
// - 창을 닫아도 꺼지지 않고 트레이에 남는다. 새벽 보강, 금요 브리핑, 주말 실행이 돌아야 하기 때문이다.
//   완전히 끄려면 트레이 아이콘의 "종료"를 고른다.
// - 로그인할 때 자동으로 뜬다 (트레이 메뉴에서 끌 수 있다). 이때는 창 없이 트레이에만 뜬다.
// - 데이터는 사용자 폴더(%APPDATA%\Weekender\data)에 둔다. 설치 폴더는 업데이트할 때 지워지기 때문이다.

const { app, BrowserWindow, Tray, Menu, dialog, nativeImage, shell } = require('electron');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PORT = 4870;
const URL_HOME = `http://localhost:${PORT}/`;
const ICON = path.join(__dirname, 'icon.png');
const background = process.argv.includes('--background');

let win = null;
let tray = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => { if (!argv.includes('--background')) openWindow(); });
  app.whenReady().then(start);
  // 창을 모두 닫아도 계속 돈다.
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => { quitting = true; });
}

function portFree() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(PORT, '127.0.0.1');
  });
}

async function start() {
  if (!(await portFree())) {
    dialog.showErrorBox('Weekender', `${PORT}번 포트를 다른 프로그램이 쓰고 있어 시작하지 못했습니다.\n이미 떠 있는 Weekender가 있으면 끈 뒤 다시 실행해 주세요.`);
    app.exit(1);
    return;
  }
  process.env.WEEKENDER_APP = '1'; // 설치형: 로그인 없음, 절전 방지 기본 켬
  if (app.isPackaged) process.env.WEEKENDER_PACKAGED = '1';
  process.env.PORT = String(PORT);
  process.env.HOST = '127.0.0.1';
  if (!process.env.WEEKENDER_DATA) process.env.WEEKENDER_DATA = path.join(app.getPath('userData'), 'data');
  try {
    await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href);
  } catch (err) {
    dialog.showErrorBox('Weekender', `시작하지 못했습니다.\n${err && err.message ? err.message : err}`);
    app.exit(1);
    return;
  }

  makeTray();
  if (!background) openWindow();
}

function openWindow() {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 1180,
    height: 900,
    minWidth: 420,
    minHeight: 560,
    title: 'Weekender',
    icon: ICON,
    backgroundColor: '#e9e9ee',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadURL(URL_HOME);
  // 바깥 링크는 기본 브라우저로 연다. 이 창은 Weekender 화면만 보여 준다.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(URL_HOME)) {
      event.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('closed', () => { win = null; });
}

function makeTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Weekender');
  tray.on('click', () => openWindow());
  const build = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Weekender 열기', click: () => openWindow() },
    { type: 'separator' },
    {
      label: '로그인할 때 자동으로 시작',
      type: 'checkbox',
      checked: autoStart(),
      enabled: app.isPackaged,
      click: (item) => { setAutoStart(item.checked); build(); },
    },
    { type: 'separator' },
    { label: '종료', click: () => { quitting = true; app.quit(); } },
  ]));
  // 처음 설치해 띄웠을 때 자동 시작을 켠다. 그 뒤로는 사용자가 고른 대로 둔다.
  if (app.isPackaged && !app.getLoginItemSettings({ args: ['--background'] }).executableWillLaunchAtLogin && firstRun()) setAutoStart(true);
  build();
}

const autoStart = () => app.getLoginItemSettings({ args: ['--background'] }).openAtLogin;
const setAutoStart = (on) => app.setLoginItemSettings({ openAtLogin: on, args: ['--background'] });

// 첫 실행인지: 표시 파일이 없으면 만들고 true.
function firstRun() {
  const fs = require('node:fs');
  const mark = path.join(app.getPath('userData'), 'installed');
  if (fs.existsSync(mark)) return false;
  try { fs.mkdirSync(path.dirname(mark), { recursive: true }); fs.writeFileSync(mark, new Date().toISOString()); } catch { /* 표시를 못 남겨도 계속한다 */ }
  return true;
}
