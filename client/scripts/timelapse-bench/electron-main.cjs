'use strict';

/**
 * Main-процесс стенда бенчмарка движка таймлапса (задача 9afc5bb2).
 *
 * Запускается ТОЛЬКО раннером run.mjs: поднимает НЕВИДИМОЕ окно с изолированным
 * профилем (opacity=0, skipTaskbar, focusable:false, showInactive — окно SHOWN,
 * чтобы Chromium не троттлил WebGL/Canvas; уникальный userData), грузит страницу
 * замера из .tmp/timelapse-bench/index.html, принимает результат через
 * preload-мост, пишет JSON и завершается. Фокус не перехватывается. Режим без аппаратного GPU — флаг --bench-no-gpu
 * (app.disableHardwareAcceleration() → WebGL2 через SwiftShader).
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const out = { noGpu: false, config: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--bench-no-gpu') out.noGpu = true;
    else if (argv[i] === '--config') {
      out.config = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.config) {
  process.stderr.write('electron-main: не задан --config <путь>\n');
  app.exit(2);
}

let config = {};
try {
  config = JSON.parse(fs.readFileSync(args.config, 'utf8'));
} catch (err) {
  process.stderr.write(`electron-main: не прочитан конфиг: ${err.message}\n`);
  app.exit(2);
}

if (args.noGpu) {
  app.disableHardwareAcceleration();
}
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('enable-precise-memory-info');

const outPath = config.outPath;
const profileDir = path.join(path.dirname(outPath), `profile-${process.pid}-${Date.now()}`);
fs.mkdirSync(profileDir, { recursive: true });
app.setPath('userData', profileDir);

function round(v) {
  return Math.round(v * 100) / 100;
}

function collectMemory() {
  const metrics = app.getAppMetrics();
  const rows = metrics.map((m) => {
    const mem = m.memory || {};
    return {
      type: m.type,
      pid: m.pid,
      workingSetMB: round((mem.workingSetSize || 0) / 1024),
      peakWorkingSetMB: round((mem.peakWorkingSetSize || 0) / 1024),
      privateMB: round((mem.privateBytes || 0) / 1024),
    };
  });
  const sum = (list, key) => round(list.reduce((acc, r) => acc + (r[key] || 0), 0));
  const renderers = rows.filter((r) => r.type === 'Tab' || r.type === 'Renderer');
  const gpu = rows.filter((r) => r.type === 'GPU');
  const main = rows.filter((r) => r.type === 'Browser');
  const usage = process.memoryUsage();
  return {
    processes: rows,
    totalWorkingSetMB: sum(rows, 'workingSetMB'),
    rendererWorkingSetMB: sum(renderers, 'workingSetMB'),
    gpuWorkingSetMB: sum(gpu, 'workingSetMB'),
    mainWorkingSetMB: sum(main, 'workingSetMB'),
    mainRssMB: round(usage.rss / (1024 * 1024)),
    mainHeapUsedMB: round(usage.heapUsed / (1024 * 1024)),
  };
}

let finished = false;
let win = null;
const startedAt = Date.now();

function finish(result, exitCode = 0) {
  if (finished) return;
  finished = true;
  try {
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
  } catch (err) {
    process.stderr.write(`electron-main: ошибка записи результата: ${err.message}\n`);
  }
  try {
    if (win && !win.isDestroyed()) win.destroy();
  } catch {
    // окно уже уничтожено
  }
  setTimeout(() => app.exit(exitCode), 50);
}

const timeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 600000;
setTimeout(() => {
  finish({ candidate: config.query?.candidate, profile: config.query?.profile, error: `timeout ${timeoutMs} мс` }, 3);
}, timeoutMs);

app.whenReady().then(() => {
  ipcMain.handle('bench:memory', () => collectMemory());
  ipcMain.on('bench:report', (_event, result) => {
    finish(result, 0);
  });

  win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    useContentSize: true,
    skipTaskbar: true,
    focusable: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  win.setMenuBarVisibility(false);
  // Окно остаётся невидимым для пользователя: opacity=0, без кнопки в панели
  // задач, showInactive() не забирает фокус, focusable:false не даёт его взять
  // кликом. При этом окно SHOWN (не show:false): скрытое окно Chromium
  // троттлит отрисовку WebGL до ~1–3 кадров/с (проверено: show:false +
  // WebGL clear — 3 fps; opacity=0 + showInactive — 79 fps и 60 fps под
  // ограничителем). Тот же приём, что ETN_HIDDEN_WINDOW в клиенте.
  win.setOpacity(0);
  win.setSkipTaskbar(true);
  win.showInactive();
  win.webContents.on('console-message', (_event, level, message) => {
    if (config.verbose || level >= 2) {
      const ms = Date.now() - startedAt;
      process.stdout.write(`[page +${ms}мс] ${message}\n`);
    }
  });
  win.webContents.on('did-fail-load', (_event, code, description) => {
    finish({ candidate: config.query?.candidate, error: `did-fail-load ${code}: ${description}` }, 4);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    finish({ candidate: config.query?.candidate, error: `render-process-gone: ${details.reason}` }, 5);
  });

  const pagePath = path.join(path.dirname(args.config), 'index.html');
  win.loadFile(pagePath, { query: config.query || {} });
});
