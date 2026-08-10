const { app, BrowserWindow, screen, ipcMain, dialog } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');

// Set a unique cache dir per session to avoid 'Unable to move the cache' errors
app.setPath('sessionData', path.join(app.getPath('temp'), `keyreaper-session-${Date.now()}`));

let win;
let workers = [];
let cracking = false;
let paused = false;
let totalTried = 0;
let startTime = 0;
let foundPassword = null;
let workersDone = 0;
let totalEstimate = 0;
let pausedConfig = null;
let pausedCheckpointDir = null;

const PYTHON = 'python';
const CRACKER_SCRIPT = path.join(__dirname, 'cracker.py');
const HISTORY_FILE = () => path.join(app.getPath('userData'), 'keyreaper-history.json');
const MAX_HISTORY = 50;

function createWindow() {
  const WIN_W = 1100;
  const WIN_H = 720;

  const { x: waX, y: waY, width: waW, height: waH } = screen.getPrimaryDisplay().workArea;
  const winX = Math.round(waX + (waW - WIN_W) / 2);
  const winY = Math.round(waY + (waH - WIN_H) / 2);

  win = new BrowserWindow({
    x: -20000,
    y: -20000,
    width: WIN_W,
    height: WIN_H,
    minWidth: 800,
    minHeight: 600,
    show: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: '#0a0e14',
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(path.join(__dirname, 'index.html'));

  // Forward renderer console to main stdout for debugging
  win.webContents.on('console-message', (event, details) => {
    const { level, message, lineNumber, sourceId } = details;
    // Suppress the CSP warning in dev - it disappears when packaged
    if (message && message.includes('Insecure Content-Security-Policy')) return;
    const tag = ['log', 'warning', 'error'].includes(level) ? level : 'log';
    console.log(`[renderer:${tag.toUpperCase()}] ${message} (${sourceId}:${lineNumber})`);
  });

  win.once('ready-to-show', () => {
    win.show();
    setTimeout(() => {
      if (win && !win.isDestroyed()) win.setPosition(winX, winY);
    }, 200);
  });
}

// ---- IPC: window controls ----
ipcMain.on('win:minimize', () => { if (win) win.minimize(); });
ipcMain.on('win:maximize', () => {
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.on('win:close', () => { if (win) win.close(); });

// ---- IPC: file picker ----
ipcMain.handle('dialog:openFile', async (e, filters) => {
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, {
    title: 'Select RAR file',
    filters: filters || [{ name: 'RAR Archives', extensions: ['rar'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// ---- History ----
function readHistory() {
  try {
    const raw = fs.readFileSync(HISTORY_FILE(), 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function writeHistory(entry) {
  try {
    const history = readHistory();
    history.unshift(entry);
    const trimmed = history.slice(0, MAX_HISTORY);
    fs.writeFileSync(HISTORY_FILE(), JSON.stringify(trimmed, null, 2));
  } catch (e) {}
}

ipcMain.handle('history:get', () => readHistory());
ipcMain.on('history:clear', () => {
  try { fs.writeFileSync(HISTORY_FILE(), '[]'); } catch (e) {}
});

// ---- IPC: benchmark ----
ipcMain.on('crack:benchmark', (e, rarPath, engine) => {
  if (!rarPath || !fs.existsSync(rarPath)) {
    win.webContents.send('crack:benchmark-result', { error: 'RAR file not found.' });
    return;
  }
  const proc = spawn(PYTHON, [CRACKER_SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const config = { rarPath, mode: 'benchmark', workerId: 0, numWorkers: 1, engine: engine || 'unrar' };
  proc.stdin.write(JSON.stringify(config) + '\n');
  proc.stdin.end();

  let buffer = '';
  proc.stdout.on('data', (data) => {
    buffer += data.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.benchmark) {
          win.webContents.send('crack:benchmark-result', msg);
        } else if (msg.error) {
          win.webContents.send('crack:benchmark-result', { error: msg.error });
        }
      } catch (err) {}
    }
  });
  proc.on('error', (err) => {
    win.webContents.send('crack:benchmark-result', { error: `Failed to start benchmark: ${err.message}` });
  });
});

// ---- IPC: start cracking ----
ipcMain.on('crack:start', (e, config) => {
  if (cracking) return;
  cracking = true;
  paused = false;
  totalTried = 0;
  foundPassword = null;
  startTime = Date.now();
  workers = [];
  workersDone = 0;
  totalEstimate = 0;
  pausedConfig = null;
  pausedCheckpointDir = null;

  // Validate target before spawning workers
  if (!config.rarPath || !fs.existsSync(config.rarPath)) {
    cracking = false;
    win.webContents.send('crack:error', { error: 'RAR file not found. Select a valid archive first.' });
    return;
  }
  if (!config.rarPath.toLowerCase().endsWith('.rar')) {
    cracking = false;
    win.webContents.send('crack:error', { error: 'Selected file is not a .rar archive.' });
    return;
  }

  const numWorkers = Math.min(config.numWorkers || os.cpus().length, os.cpus().length);
  const checkpointDir = path.join(os.tmpdir(), `keyreaper-cp-${Date.now()}`);
  activeConfig = { ...config, checkpointDir };
  win.webContents.send('crack:started', { numWorkers });

  for (let i = 0; i < numWorkers; i++) {
    const workerConfig = { ...config, workerId: i, numWorkers, checkpointDir };
    const proc = spawn(PYTHON, [CRACKER_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    proc.stdin.write(JSON.stringify(workerConfig) + '\n');
    proc.stdin.end();

    const workerId = i;
    let buffer = '';

    proc.stdout.on('data', (data) => {
      buffer += data.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          handleWorkerMessage(msg, workerId);
        } catch (err) {
          // ignore parse errors
        }
      }
    });

    let stderrBuf = '';
    proc.stderr.on('data', (data) => {
      stderrBuf += data.toString();
    });

    proc.on('error', (err) => {
      if (!cracking) return;
      cracking = false;
      // Kill any workers that did manage to start
      workers.forEach(w => { if (w.proc !== proc) killWorkerTree(w.proc); });
      const detail = stderrBuf.trim() ? `: ${stderrBuf.trim().slice(0, 200)}` : '';
      win.webContents.send('crack:error', {
        error: `Failed to start worker process${detail} (${err.message})`,
      });
    });

    proc.on('close', (code) => {
      workersDone++;
      // Surface worker stderr when it exits abnormally (debugging aid)
      if (code !== 0 && stderrBuf.trim()) {
        win.webContents.send('crack:worker-log', {
          workerId,
          stderr: stderrBuf.trim().slice(-1000),
        });
      }
      win.webContents.send('crack:worker-done', { workerId, code });
      if (workersDone >= numWorkers && !foundPassword && cracking && !paused) {
        cracking = false;
        win.webContents.send('crack:all-exhausted', {
          tried: totalTried,
          elapsed: Math.round((Date.now() - startTime) / 1000),
        });
      }
    });

    workers.push({ proc, workerId });
  }
});

function handleWorkerMessage(msg, workerId) {
  if (msg.found) {
    foundPassword = msg.password;
    cracking = false;
    // Kill all other workers (whole process tree, so UnRAR children die too)
    workers.forEach(w => {
      if (w.workerId !== workerId) {
        killWorkerTree(w.proc);
      }
    });
    const elapsed = Math.round((Date.now() - startTime) / 1000);
    win.webContents.send('crack:found', {
      password: msg.password,
      tried: totalTried,
      elapsed,
      workerId,
    });
    // Save to history
    writeHistory({
      timestamp: new Date().toISOString(),
      rar: path.basename(configRarPath()),
      mode: configMode(),
      password: msg.password,
      tried: totalTried,
      elapsed,
    });
  } else if (msg.progress) {
    totalTried += msg.tried;
    win.webContents.send('crack:progress', {
      tried: totalTried,
      current: msg.current,
      speed: msg.speed,
      elapsed: msg.elapsed,
      workerId,
    });
  } else if (msg.info) {
    totalEstimate = msg.total || 0;
  } else if (msg.exhausted) {
    win.webContents.send('crack:worker-exhausted', {
      tried: msg.tried,
      elapsed: msg.elapsed,
      workerId,
    });
  } else if (msg.error) {
    win.webContents.send('crack:error', { error: msg.error, workerId });
  }
}

// Track the active config for history entries
let activeConfig = null;
function configRarPath() { return activeConfig ? activeConfig.rarPath : 'unknown'; }
function configMode() { return activeConfig ? activeConfig.mode : 'unknown'; }

// ---- IPC: pause / resume ----
ipcMain.on('crack:pause', () => {
  if (!cracking || paused) return;
  paused = true;
  pausedConfig = activeConfig;
  pausedCheckpointDir = activeConfig ? activeConfig.checkpointDir : null;
  workers.forEach(w => killWorkerTree(w.proc));
  workers = [];
  win.webContents.send('crack:paused', {
    tried: totalTried,
    elapsed: Math.round((Date.now() - startTime) / 1000),
  });
});

ipcMain.on('crack:resume', () => {
  if (!paused || !pausedConfig) return;
  paused = false;
  cracking = true;
  workersDone = 0;
  startTime = Date.now();
  const config = pausedConfig;
  const numWorkers = Math.min(config.numWorkers || os.cpus().length, os.cpus().length);
  win.webContents.send('crack:resumed', { numWorkers });

  for (let i = 0; i < numWorkers; i++) {
    const workerConfig = { ...config, workerId: i, numWorkers, checkpointDir: pausedCheckpointDir };
    const proc = spawn(PYTHON, [CRACKER_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    proc.stdin.write(JSON.stringify(workerConfig) + '\n');
    proc.stdin.end();

    const workerId = i;
    let buffer = '';

    proc.stdout.on('data', (data) => {
      buffer += data.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          handleWorkerMessage(msg, workerId);
        } catch (err) {}
      }
    });

    let stderrBuf = '';
    proc.stderr.on('data', (data) => {
      stderrBuf += data.toString();
    });

    proc.on('error', (err) => {
      if (!cracking) return;
      cracking = false;
      workers.forEach(w => { if (w.proc !== proc) killWorkerTree(w.proc); });
      win.webContents.send('crack:error', {
        error: `Failed to start worker process (${err.message})`,
      });
    });

    proc.on('close', (code) => {
      workersDone++;
      if (code !== 0 && stderrBuf.trim()) {
        win.webContents.send('crack:worker-log', {
          workerId,
          stderr: stderrBuf.trim().slice(-1000),
        });
      }
      win.webContents.send('crack:worker-done', { workerId, code });
      if (workersDone >= numWorkers && !foundPassword && cracking && !paused) {
        cracking = false;
        win.webContents.send('crack:all-exhausted', {
          tried: totalTried,
          elapsed: Math.round((Date.now() - startTime) / 1000),
        });
      }
    });

    workers.push({ proc, workerId });
  }
});

// ---- IPC: stop cracking ----
ipcMain.on('crack:stop', () => {
  stopCracking();
});

function killWorkerTree(proc) {
  try {
    if (proc && proc.pid) {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  } catch (e) {}
}

function stopCracking() {
  cracking = false;
  paused = false;
  pausedConfig = null;
  pausedCheckpointDir = null;
  workers.forEach(w => {
    killWorkerTree(w.proc);
  });
  workers = [];
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('crack:stopped', {}); } catch (e) {}
  }
}

// ---- App lifecycle ----
app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  stopCracking();
  app.quit();
});

app.on('before-quit', () => {
  stopCracking();
});
