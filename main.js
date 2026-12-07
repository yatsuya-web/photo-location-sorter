// 写真の場所データからフォルダ分けをするやつ — メインプロセス
const { app, BrowserWindow, ipcMain, dialog, shell, net, Notification, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const core = require('./core');
const exifr = require('exifr');

const AUTO = process.argv.includes('--auto');
const TASK_NAME = 'YatsuyaPhotoLocationSorter';

let win;
const userDir = () => app.getPath('userData');
const configPath = () => path.join(userDir(), 'config.json');
const runsPath = () => path.join(userDir(), 'runs.json');
const placesPath = () => path.join(userDir(), 'places.json');

const DEFAULT_CONFIG = {
  sourceDir: '',
  destRoot: '',
  logDir: '',
  defaultRadius: 100,
  autoTime: '07:00',
  askMin: 5, // 同じ場所に何枚溜まったら「ここは何ですか？」と聞くか
  sites: [],
  ignores: [], // 「現場ではない」と答えた場所 [{id,lat,lng,radius,count,at}]
};

function loadConfig() {
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) };
  } catch {
    const c = { ...DEFAULT_CONFIG };
    // Dropboxのカメラアップロードがよくある場所にあれば初期値にする
    const guess = path.join(app.getPath('home'), 'Dropbox', 'Camera Uploads');
    if (fs.existsSync(guess)) c.sourceDir = guess;
    return c;
  }
}
function saveConfig(c) {
  fs.mkdirSync(userDir(), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(c, null, 2), 'utf8');
}
function loadRuns() {
  try { return JSON.parse(fs.readFileSync(runsPath(), 'utf8')); } catch { return []; }
}
function saveRuns(r) {
  fs.writeFileSync(runsPath(), JSON.stringify(r.slice(-50), null, 2), 'utf8');
}
// 「ここは何ですか？」の候補。前回の走査結果を保存しておき、起動時にもすぐ出せるようにする
function loadPlaces() {
  try { return JSON.parse(fs.readFileSync(placesPath(), 'utf8')); } catch { return []; }
}
function savePlaces(p) {
  fs.mkdirSync(userDir(), { recursive: true });
  fs.writeFileSync(placesPath(), JSON.stringify(p, null, 2), 'utf8');
}
// 現場として登録済み・「現場ではない」と答えた場所は外す
function openPlaces(cfg, places) {
  return places.filter((p) => !cfg.sites.some((s) => core.distance(p, s) <= (s.radius || 100))
    && !(cfg.ignores || []).some((z) => core.distance(p, z) <= (z.radius || cfg.defaultRadius)));
}
function findPlaces(cfg, items) {
  return core.clusterPlaces(items, { radius: cfg.defaultRadius || 100, min: Math.max(2, cfg.askMin || 5), ignores: cfg.ignores || [] });
}
function logDir(cfg) {
  const d = cfg.logDir || path.join(userDir(), 'logs');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1000,
    minHeight: 640,
    title: '写真の場所データからフォルダ分けをするやつ',
    backgroundColor: '#f4f7f5',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'), { query: { auto: AUTO ? '1' : '0' } });
}

// テスト用：設定フォルダの差し替えと画面の保存
if (process.env.SORTER_USERDATA) app.setPath('userData', process.env.SORTER_USERDATA);

// 二重起動しない。すでに開いているところへ自動実行が来たら、開いている画面で仕分けを始める
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    if (argv.includes('--auto')) win.webContents.send('auto:start');
  });
  app.whenReady().then(start);
}
function start() {
  createWindow();
  if (process.env.SORTER_SHOT) {
    const shots = process.env.SORTER_SHOT.split(',');
    shots.forEach((spec) => {
      const [ms, file] = spec.split('=');
      setTimeout(async () => { const img = await win.webContents.capturePage(); fs.writeFileSync(file, img.toPNG()); }, Number(ms));
    });
  }
}
app.on('window-all-closed', () => app.quit());

// ---------- 設定 ----------
ipcMain.handle('config:get', () => loadConfig());
ipcMain.handle('config:set', (_e, c) => { saveConfig(c); return true; });
ipcMain.handle('dialog:folder', async (_e, start) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: start || undefined });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('shell:open', (_e, p) => shell.openPath(p));

ipcMain.handle('geo:open-maps', (_e, point) => {
  const { lat, lng } = point || {};
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return shell.openExternal('https://www.google.com/maps/');
  }
  const url = new URL('https://www.google.com/maps/search/');
  url.searchParams.set('api', '1');
  url.searchParams.set('query', [lat, lng].join(','));
  return shell.openExternal(url.href);
});

// Googleマップのリンク・座標の文字列から緯度経度を取り出す（短縮リンクは展開する）
ipcMain.handle('geo:parse', async (_e, text) => {
  text = String(text || '').trim();
  let r = core.parseLatLng(text);
  if (r) return r;
  if (/^https?:\/\//i.test(text)) {
    try {
      const res = await net.fetch(text, { redirect: 'follow' });
      r = core.parseLatLng(res.url);
      if (r) return r;
      const body = await res.text();
      r = core.parseLatLng(body.slice(0, 200000));
      if (r) return r;
    } catch (err) {
      return { error: 'リンクを開けませんでした（' + err.message + '）' };
    }
  }
  return { error: '場所を読み取れませんでした。Googleマップのリンクか「34.96, 136.62」の形で貼ってください（度分秒の形でも読めます）。' };
});

// ---------- 仕分け ----------
let currentRun = null;

ipcMain.handle('run:scan', async (_e, { dryRun }) => {
  const cfg = loadConfig();
  if (!cfg.sourceDir || !fs.existsSync(cfg.sourceDir)) return { error: '仕分け元フォルダが見つかりません。設定タブで指定してください。' };
  if (!cfg.sites.length) return { error: '現場が1件も登録されていません。' };
  const items = await core.scan(cfg, (done, total) => win && win.webContents.send('run:progress', { done, total }));
  const places = findPlaces(cfg, items);
  savePlaces(places);
  currentRun = { id: Date.now(), startedAt: new Date().toISOString(), dryRun: !!dryRun, moves: [], counts: {}, places };
  return { items, sites: cfg.sites, places };
});

ipcMain.handle('run:move', async (_e, item) => {
  const cfg = loadConfig();
  const site = cfg.sites.find((s) => s.id === item.siteId);
  if (!site || !currentRun) return { error: '現場が見つかりません' };
  const destDir = core.siteFolder(cfg, site);
  if (currentRun.dryRun) return { ok: true, to: path.join(destDir, item.name), dry: true };
  try {
    const to = await core.moveFile(item.path, destDir);
    const rec = { from: item.path, to, site: site.name, dist: item.dist, taken: item.taken || '' };
    currentRun.moves.push(rec);
    currentRun.counts[site.name] = (currentRun.counts[site.name] || 0) + 1;
    core.appendCsv(logDir(cfg), rec);
    return { ok: true, to };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('run:finish', async (_e, summary) => {
  if (!currentRun) {
    // 仕分け元が見つからない等で始められなかった
    if (AUTO && summary?.message) {
      try { core.writeReport(logDir(loadConfig()), { startedAt: new Date().toISOString(), counts: {}, message: summary.message }); } catch { /* ログが書けなくても通知は出す */ }
      if (Notification.isSupported()) new Notification({ title: '写真の場所データからフォルダ分けをするやつ：仕分けできませんでした', body: summary.message }).show();
    }
    if (AUTO) setTimeout(() => app.quit(), 15000);
    return null;
  }
  const cfg = loadConfig();
  const run = { ...currentRun, finishedAt: new Date().toISOString(), ...summary };
  currentRun = null;
  if (!run.dryRun) {
    const runs = loadRuns();
    runs.push(run);
    saveRuns(runs);
    core.writeReport(logDir(cfg), run);
  }
  if (AUTO) {
    const moved = run.moves.length;
    if (Notification.isSupported()) {
      let body = moved ? `${moved}枚を仕分けました` : '新しく仕分ける写真はありませんでした';
      if (run.places.length) body += `
未登録の場所が${run.places.length}か所あります（アプリを開いて「ここは何ですか？」に答えてください）`;
      new Notification({ title: '写真の場所データからフォルダ分けをするやつ', body }).show();
    }
    setTimeout(() => app.quit(), 15000);
  }
  return run;
});

// ---------- ここは何ですか？ ----------
ipcMain.handle('places:get', () => openPlaces(loadConfig(), loadPlaces()));
// 見分けがつくよう小さな画像を返す（EXIFの埋め込みサムネイル → 無ければ縮小）。仕分け元の中の写真だけ
ipcMain.handle('places:thumbs', async (_e, paths) => {
  const cfg = loadConfig();
  const root = path.resolve(cfg.sourceDir || '').toLowerCase() + path.sep;
  const out = [];
  for (const p of (paths || []).slice(0, 6)) {
    if (!path.resolve(p).toLowerCase().startsWith(root) || !fs.existsSync(p)) continue;
    try {
      const buf = await exifr.thumbnail(p);
      if (buf && buf.length) { out.push('data:image/jpeg;base64,' + Buffer.from(buf).toString('base64')); continue; }
    } catch { /* 下で縮小 */ }
    try {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) out.push(img.resize({ width: 200 }).toDataURL());
    } catch { /* 表示できない形式（HEICなど）は出さない */ }
  }
  return out;
});
// 「現場ではない」：今後この場所は聞かない
ipcMain.handle('places:ignore', (_e, place) => {
  const cfg = loadConfig();
  cfg.ignores = cfg.ignores || [];
  cfg.ignores.push({ id: 'z' + Date.now().toString(36), lat: place.lat, lng: place.lng, radius: place.radius, count: place.count, at: new Date().toISOString().slice(0, 10) });
  saveConfig(cfg);
  return cfg;
});

ipcMain.handle('runs:list', () => loadRuns().slice().reverse());
ipcMain.handle('runs:openLog', () => shell.openPath(logDir(loadConfig())));
ipcMain.handle('runs:undo', async (_e, id) => {
  const runs = loadRuns();
  const run = runs.find((r) => r.id === id);
  if (!run) return { error: '履歴が見つかりません' };
  const res = await core.undo(run);
  run.undone = new Date().toISOString();
  saveRuns(runs);
  return res;
});

// ---------- 毎日の自動実行（Windowsのタスクスケジューラ） ----------
// schtasks の出力は日本語Windowsでは Shift_JIS。UTF-8として読めなければ Shift_JIS で読む（日本語のexeパスやエラー文が化けないように）
function decodeConsole(buf) {
  if (!buf || !buf.length) return '';
  const u = buf.toString('utf8');
  if (!u.includes('�')) return u;
  try { return new TextDecoder('shift_jis').decode(buf); } catch { return u; }
}
function schtasks(args) {
  return new Promise((resolve) => {
    execFile('schtasks', args, { windowsHide: true, encoding: 'buffer' }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: decodeConsole(stdout) + decodeConsole(stderr) });
    });
  });
}
// 登録されているタスクの実際の時刻と、別の場所のexeを指していないかを読む
ipcMain.handle('auto:status', async () => {
  if (process.platform !== 'win32') return { registered: false, unsupported: true };
  const r = await schtasks(['/Query', '/TN', TASK_NAME, '/XML']);
  if (!r.ok) return { registered: false };
  const tm = r.out.match(/<StartBoundary>[^<]*T(\d{2}:\d{2})/);
  const cmd = (r.out.match(/<Command>([^<]*)<\/Command>/) || [])[1] || '';
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const exe = unesc(cmd).replace(/^"|"$/g, '');
  return {
    registered: true,
    time: tm ? tm[1] : '',
    catchUp: /<StartWhenAvailable>true<\/StartWhenAvailable>/.test(r.out),
    otherExe: exe && path.resolve(exe).toLowerCase() !== path.resolve(process.execPath).toLowerCase() ? exe : '',
  };
});

function xmlEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// XMLで登録すると「時刻にPCが切れていたら、次に起動したとき実行」「バッテリーでも実行」を指定できる
function taskXml(time, exe, args) {
  const today = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const start = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}T${time}:00`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>写真の場所データからフォルダ分けをするやつ：毎日の自動実行</Description></RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>${start}</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>
    </CalendarTrigger>
  </Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT2H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xmlEsc(exe)}</Command><Arguments>${xmlEsc(args)}</Arguments></Exec></Actions>
</Task>
`;
}
ipcMain.handle('auto:register', async (_e, time) => {
  if (process.platform !== 'win32') return { ok: false, out: 'Windowsでのみ使えます' };
  if (!/^\d{2}:\d{2}$/.test(time)) return { ok: false, out: '時刻の形式が正しくありません' };
  const exe = process.execPath;
  const args = app.isPackaged ? '--auto' : `"${app.getAppPath()}" --auto`;
  const xmlFile = path.join(app.getPath('temp'), `genba-task-${Date.now()}.xml`);
  try {
    fs.writeFileSync(xmlFile, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml(time, exe, args), 'utf16le')]));
    const r = await schtasks(['/Create', '/F', '/TN', TASK_NAME, '/XML', xmlFile]);
    if (r.ok) return r;
  } catch { /* 下の簡易登録へ */ } finally {
    fs.rm(xmlFile, { force: true }, () => {});
  }
  // XMLで登録できなかったときは従来の方法で
  return schtasks(['/Create', '/F', '/SC', 'DAILY', '/TN', TASK_NAME, '/TR', `"${exe}" ${args}`, '/ST', time]);
});
ipcMain.handle('auto:unregister', async () => schtasks(['/Delete', '/F', '/TN', TASK_NAME]));
