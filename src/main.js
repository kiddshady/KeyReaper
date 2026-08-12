const { app, BrowserWindow, screen, ipcMain, dialog, Tray, Menu, nativeImage } = require('electron');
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
let templateState = { active: false, phases: [], currentPhase: 0 };
let tray = null;
let isQuitting = false;

const PYTHON = 'python';
const CRACKER_SCRIPT = path.join(__dirname, 'cracker.py').replace('app.asar', 'app.asar.unpacked');
const HISTORY_FILE = () => path.join(app.getPath('userData'), 'keyreaper-history.json');
const MAX_HISTORY = 50;

function createWindow() {
  const WIN_W = 1200;
  const WIN_H = 800;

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
    icon: path.join(__dirname, 'icon.png'),
  });

  // Hide to tray on close instead of quitting
  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      win.hide();
    }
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

// ---- Profiles ----
const PROFILES_DIR = () => path.join(app.getPath('userData'), 'profiles');

function ensureProfilesDir() {
  const dir = PROFILES_DIR();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function listProfiles() {
  ensureProfilesDir();
  try {
    const files = fs.readdirSync(PROFILES_DIR()).filter(f => f.endsWith('.json'));
    return files.map(f => {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR(), f), 'utf-8'));
        return { id: f.replace('.json', ''), name: data.name, mode: data.mode, engine: data.engine, createdAt: data.createdAt };
      } catch { return null; }
    }).filter(Boolean).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  } catch { return []; }
}

function saveProfile(name, config) {
  ensureProfilesDir();
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const profile = { id, name, ...config, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(PROFILES_DIR(), `${id}.json`), JSON.stringify(profile, null, 2));
  return { id, name, mode: config.mode, engine: config.engine, createdAt: profile.createdAt };
}

function loadProfile(id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(PROFILES_DIR(), `${id}.json`), 'utf-8'));
  } catch { return null; }
}

function deleteProfile(id) {
  try {
    fs.unlinkSync(path.join(PROFILES_DIR(), `${id}.json`));
    return true;
  } catch { return false; }
}

ipcMain.handle('profile:list', () => listProfiles());
ipcMain.handle('profile:save', (e, name, config) => saveProfile(name, config));
ipcMain.handle('profile:load', (e, id) => loadProfile(id));
ipcMain.handle('profile:delete', (e, id) => deleteProfile(id));

// ---- Wordlists ----
const WORDLISTS_META = () => path.join(app.getPath('userData'), 'wordlists-meta.json');

function readWordlistMeta() {
  try {
    const raw = fs.readFileSync(WORDLISTS_META(), 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writeWordlistMeta(meta) {
  fs.writeFileSync(WORDLISTS_META(), JSON.stringify(meta, null, 2));
}

function countLines(filePath) {
  return new Promise((resolve) => {
    let count = 0;
    let lastCharWasNewline = false;
    const stream = fs.createReadStream(filePath, { encoding: 'utf-8' });
    stream.on('data', (chunk) => {
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === '\n') count++;
      }
      lastCharWasNewline = chunk[chunk.length - 1] === '\n';
    });
    stream.on('end', () => {
      if (!lastCharWasNewline && count >= 0) count++;
      resolve(count);
    });
    stream.on('error', () => resolve(0));
  });
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

async function scanWordlistFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const lines = await countLines(filePath);
    return {
      path: filePath,
      name: path.basename(filePath),
      size: stat.size,
      lines,
      sizeLabel: formatSize(stat.size),
    };
  } catch { return null; }
}

ipcMain.handle('wordlist:list', () => readWordlistMeta());

ipcMain.handle('wordlist:add', async (e, filePath, category) => {
  const info = await scanWordlistFile(filePath);
  if (!info) return null;
  const meta = readWordlistMeta();
  const existing = meta.find(w => w.path === filePath);
  if (existing) return existing;
  const entry = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    ...info,
    category: category || 'general',
    addedAt: new Date().toISOString(),
  };
  meta.push(entry);
  writeWordlistMeta(meta);
  return entry;
});

ipcMain.handle('wordlist:remove', (e, id) => {
  const meta = readWordlistMeta();
  writeWordlistMeta(meta.filter(w => w.id !== id));
  return true;
});

ipcMain.handle('wordlist:scan', async (e, filePath) => scanWordlistFile(filePath));

ipcMain.handle('wordlist:info', (e, id) => {
  const meta = readWordlistMeta();
  return meta.find(w => w.id === id) || null;
});

// ---- Custom wordlist generator ----
const CUSTOM_WL_DIR = () => path.join(app.getPath('userData'), 'wordlists', 'custom');

function ensureCustomDir() {
  const dir = CUSTOM_WL_DIR();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function generateCustomWordlist(config) {
  ensureCustomDir();
  const { names = [], surnames = [], years = [], keywords = [], mutations = [] } = config;

  const baseWords = new Set();
  [...names, ...surnames, ...keywords].forEach(w => { if (w && w.trim()) baseWords.add(w.trim()); });

  // Combinations: name+surname, surname+name, name.surname, name_surname
  for (const n of names) {
    for (const s of surnames) {
      if (!n || !s) continue;
      baseWords.add(n + s);
      baseWords.add(s + n);
      baseWords.add(n + '.' + s);
      baseWords.add(n + '_' + s);
    }
  }

  // name + keyword
  for (const n of names) {
    for (const k of keywords) {
      if (!n || !k) continue;
      baseWords.add(n + k);
      baseWords.add(k + n);
    }
  }

  // Generate variants
  const results = new Set();
  const yearList = years.length > 0 ? years : Array.from({ length: 51 }, (_, i) => 1980 + i);

  for (const word of baseWords) {
    results.add(word);

    if (mutations.includes('capitalize')) {
      results.add(word.charAt(0).toUpperCase() + word.slice(1));
    }
    if (mutations.includes('upper')) {
      results.add(word.toUpperCase());
    }
    if (mutations.includes('leet')) {
      results.add(word.replace(/a/gi, '@').replace(/e/gi, '3').replace(/i/gi, '1').replace(/o/gi, '0').replace(/s/gi, '$'));
    }
    if (mutations.includes('years')) {
      for (const y of yearList) {
        results.add(word + y);
        if (String(y).length === 4) results.add(word + String(y).slice(2));
      }
    }
    if (mutations.includes('numbers')) {
      for (let n = 0; n <= 999; n++) {
        results.add(word + n);
      }
    }
    if (mutations.includes('symbols')) {
      const suffixes = ['!', '@', '#', '$', '%', '*', '123', '1234', '12345', '!@#'];
      for (const sym of suffixes) {
        results.add(word + sym);
      }
    }
  }

  const filename = `custom_${Date.now()}.txt`;
  const filepath = path.join(CUSTOM_WL_DIR(), filename);
  const lines = Array.from(results).filter(w => w.length > 0);
  fs.writeFileSync(filepath, lines.join('\n'), 'utf-8');

  return {
    path: filepath,
    name: filename,
    lines: lines.length,
    size: fs.statSync(filepath).size,
    sizeLabel: formatSize(fs.statSync(filepath).size),
  };
}

ipcMain.handle('wordlist:generate', (e, config) => {
  const result = generateCustomWordlist(config);
  // Auto-register in the wordlist manager
  const meta = readWordlistMeta();
  const entry = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    path: result.path,
    name: result.name,
    size: result.size,
    lines: result.lines,
    sizeLabel: result.sizeLabel,
    category: 'custom',
    addedAt: new Date().toISOString(),
  };
  meta.push(entry);
  writeWordlistMeta(meta);
  return { ...result, id: entry.id };
});

// ---- Popular wordlists ----
const POPULAR_WORDLISTS = [
  { id: 'rockyou', name: 'rockyou.txt', desc: '14.4M leaked passwords (2009)', url: 'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Passwords/Leaked-Databases/rockyou-75.txt', size: '~3 MB', category: 'leaked' },
  { id: 'top10k', name: '10k-most-common.txt', desc: 'Top 10,000 most common passwords', url: 'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Passwords/Common-Credentials/10k-most-common.txt', size: '~75 KB', category: 'common' },
  { id: 'top100k', name: '100k-most-used.txt', desc: 'Top 100,000 most used passwords', url: 'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Passwords/Common-Credentials/10-million-password-list-top-100000.txt', size: '~750 KB', category: 'common' },
  { id: 'top1m', name: '1m-most-used.txt', desc: 'Top 1,000,000 most used passwords', url: 'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Passwords/Common-Credentials/10-million-password-list-top-1000000.txt', size: '~7 MB', category: 'common' },
  { id: 'xato', name: 'xato-net-10m.txt', desc: '10M passwords from xato.net leaks', url: 'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Passwords/xato-net-10-million-passwords.txt', size: '~80 MB', category: 'leaked' },
  { id: 'common-names', name: 'common-names.txt', desc: 'Common first names (US census)', url: 'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Names/Names/familynames-usa-top1000.txt', size: '~20 KB', category: 'names' },
  { id: 'us-states', name: 'us-states.txt', desc: 'US state names', url: 'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Miscellaneous/us-states.txt', size: '~1 KB', category: 'misc' },
];

ipcMain.handle('wordlist:popular-list', () => POPULAR_WORDLISTS);

ipcMain.handle('wordlist:download', async (e, wlId) => {
  const wl = POPULAR_WORDLISTS.find(w => w.id === wlId);
  if (!wl) return { error: 'Unknown wordlist' };

  const https = require('https');
  const DOWNLOADS_DIR = path.join(app.getPath('userData'), 'wordlists');
  if (!fs.existsSync(DOWNLOADS_DIR)) fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

  const filepath = path.join(DOWNLOADS_DIR, wl.name);
  return new Promise((resolve) => {
    const file = fs.createWriteStream(filepath);
    let downloaded = 0;
    let total = 0;
    let lastPct = -1;

    https.get(wl.url, (response) => {
      if (response.statusCode !== 200) {
        file.close();
        fs.unlinkSync(filepath);
        resolve({ error: `HTTP ${response.statusCode}` });
        return;
      }
      total = parseInt(response.headers['content-length'] || '0', 10);
      response.on('data', (chunk) => {
        downloaded += chunk.length;
        if (total > 0) {
          const pct = Math.floor((downloaded / total) * 100);
          if (pct !== lastPct) {
            lastPct = pct;
            if (win) win.webContents.send('wordlist:download-progress', { id: wl.id, pct, downloaded, total });
          }
        }
      });
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        const stat = fs.statSync(filepath);
        const lines = countLines(filepath);
        const meta = readWordlistMeta();
        const entry = {
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          path: filepath,
          name: wl.name,
          size: stat.size,
          lines,
          sizeLabel: formatSize(stat.size),
          category: wl.category,
          addedAt: new Date().toISOString(),
        };
        meta.push(entry);
        writeWordlistMeta(meta);
        if (win) win.webContents.send('wordlist:download-progress', { id: wl.id, pct: 100, done: true });
        resolve({ ...entry, url: wl.url });
      });
    }).on('error', (err) => {
      file.close();
      try { fs.unlinkSync(filepath); } catch (e) {}
      resolve({ error: err.message });
    });
  });
});

// ---- Cracking phase runner (shared by crack:start and template) ----
function startCrackingPhase(config) {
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
        } catch (err) {}
      }
    });

    let stderrBuf = '';
    proc.stderr.on('data', (data) => { stderrBuf += data.toString(); });

    proc.on('error', (err) => {
      if (!cracking) return;
      cracking = false;
      workers.forEach(w => { if (w.proc !== proc) killWorkerTree(w.proc); });
      const detail = stderrBuf.trim() ? `: ${stderrBuf.trim().slice(0, 200)}` : '';
      win.webContents.send('crack:error', { error: `Failed to start worker process${detail} (${err.message})` });
    });

    proc.on('close', (code) => {
      workersDone++;
      if (code !== 0 && stderrBuf.trim()) {
        win.webContents.send('crack:worker-log', { workerId, stderr: stderrBuf.trim().slice(-1000) });
      }
      win.webContents.send('crack:worker-done', { workerId, code });
      if (workersDone >= numWorkers && !foundPassword && cracking && !paused) {
        cracking = false;
        if (templateState.active && templateState.currentPhase < templateState.phases.length - 1) {
          templateState.currentPhase++;
          const next = templateState.phases[templateState.currentPhase];
          win.webContents.send('template:phase', { phase: templateState.currentPhase + 1, name: next.name, total: templateState.phases.length });
          setTimeout(() => startCrackingPhase(next.config), 500);
        } else {
          if (templateState.active) {
            templateState.active = false;
            win.webContents.send('template:done', { found: false, tried: totalTried, elapsed: Math.round((Date.now() - startTime) / 1000) });
          }
          win.webContents.send('crack:all-exhausted', {
            tried: totalTried,
            elapsed: Math.round((Date.now() - startTime) / 1000),
          });
        }
      }
    });

    workers.push({ proc, workerId });
  }
}

// ---- Template: guided multi-phase attack ----
ipcMain.handle('template:run', async (e, data) => {
  if (cracking) return { error: 'Cracking already in progress' };

  const { rarPath, names = [], surnames = [], keywords = [], years = [], numWorkers = 4 } = data;

  if (!rarPath || !fs.existsSync(rarPath)) {
    return { error: 'RAR file not found' };
  }

  // Generate custom wordlist from target data
  const wlResult = generateCustomWordlist({
    names: names.filter(n => n.trim()),
    surnames: surnames.filter(s => s.trim()),
    keywords: keywords.filter(k => k.trim()),
    years: years.filter(y => y.trim()),
    mutations: ['capitalize', 'upper', 'years', 'numbers', 'leet', 'symbols'],
  });

  // Auto-register in wordlist manager
  const meta = readWordlistMeta();
  meta.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    path: wlResult.path, name: wlResult.name, size: wlResult.size,
    lines: wlResult.lines, sizeLabel: wlResult.sizeLabel,
    category: 'template', addedAt: new Date().toISOString(),
  });
  writeWordlistMeta(meta);

  // Build phases
  const phases = [];

  // Phase 1: Dictionary with custom wordlist + mutations
  phases.push({
    name: 'Dictionary (custom wordlist + mutations)',
    config: { rarPath, mode: 'dictionary', wordlistPath: wlResult.path, mutations: ['capitalize', 'upper', 'years', 'numbers', 'leet', 'symbols'], engine: 'hashcat', numWorkers },
  });

  // Phase 2: Mask attacks based on name length
  const firstName = (names[0] || '').trim();
  const nameLen = firstName.length;
  if (nameLen > 0 && nameLen <= 8) {
    const lowerMask = '?l'.repeat(nameLen);
    const capMask = '?u' + '?l'.repeat(Math.max(0, nameLen - 1));
    phases.push({ name: `Mask: ${nameLen} chars + 4 digits (lower)`, config: { rarPath, mode: 'mask', mask: lowerMask + '?d?d?d?d', engine: 'hashcat', numWorkers } });
    phases.push({ name: `Mask: ${nameLen} chars + 4 digits (cap)`, config: { rarPath, mode: 'mask', mask: capMask + '?d?d?d?d', engine: 'hashcat', numWorkers } });
    phases.push({ name: `Mask: ${nameLen} chars + 2 digits (lower)`, config: { rarPath, mode: 'mask', mask: lowerMask + '?d?d', engine: 'hashcat', numWorkers } });
    phases.push({ name: `Mask: ${nameLen} chars + 2 digits (cap)`, config: { rarPath, mode: 'mask', mask: capMask + '?d?d', engine: 'hashcat', numWorkers } });
  }

  // Phase 3: Brute force incremental
  phases.push({
    name: 'Brute Force (lower+digits, 1-6)',
    config: { rarPath, mode: 'bruteforce', charsets: ['lower', 'digits'], minLength: 1, maxLength: 6, engine: 'hashcat', numWorkers },
  });

  templateState.active = true;
  templateState.phases = phases;
  templateState.currentPhase = 0;

  win.webContents.send('template:phase', { phase: 1, name: phases[0].name, total: phases.length });
  startCrackingPhase(phases[0].config);

  return { ok: true, phases: phases.length, wordlist: { name: wlResult.name, lines: wlResult.lines } };
});

ipcMain.on('template:stop', () => {
  stopCracking();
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

  if (!config.rarPath || !fs.existsSync(config.rarPath)) {
    win.webContents.send('crack:error', { error: 'RAR file not found. Select a valid archive first.' });
    return;
  }
  if (!config.rarPath.toLowerCase().endsWith('.rar')) {
    win.webContents.send('crack:error', { error: 'Selected file is not a .rar archive.' });
    return;
  }

  startCrackingPhase(config);
});

function handleWorkerMessage(msg, workerId) {
  if (msg.found) {
    foundPassword = msg.password;
    cracking = false;
    if (templateState.active) {
      templateState.active = false;
      win.webContents.send('template:done', { found: true, password: msg.password, phase: templateState.currentPhase + 1 });
    }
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
        if (templateState.active && templateState.currentPhase < templateState.phases.length - 1) {
          templateState.currentPhase++;
          const next = templateState.phases[templateState.currentPhase];
          win.webContents.send('template:phase', { phase: templateState.currentPhase + 1, name: next.name, total: templateState.phases.length });
          setTimeout(() => startCrackingPhase(next.config), 500);
        } else {
          if (templateState.active) {
            templateState.active = false;
            win.webContents.send('template:done', { found: false, tried: totalTried, elapsed: Math.round((Date.now() - startTime) / 1000) });
          }
          win.webContents.send('crack:all-exhausted', {
            tried: totalTried,
            elapsed: Math.round((Date.now() - startTime) / 1000),
          });
        }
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
  if (templateState.active) {
    templateState.active = false;
    templateState.phases = [];
    templateState.currentPhase = 0;
    if (win && !win.isDestroyed()) win.webContents.send('template:done', { found: false, stopped: true });
  }
  workers.forEach(w => {
    killWorkerTree(w.proc);
  });
  workers = [];
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('crack:stopped', {}); } catch (e) {}
  }
}

// ---- App lifecycle ----

// ---------------------------------------------------------------------------
// Auto-update (electron-updater)
// ---------------------------------------------------------------------------
// Only works in PACKAGED app: relies on app-update.yml generated by
// electron-builder and latest.yml from the GitHub release. In dev (npm start)
// neither exists, so the check fires a SIMULATION of the full flow that emits
// the same 'update:status' events as the real path — useful for testing the
// toast UI without publishing a release.
let _autoUpdater;            // cached instance (lazy require; may be null)
let _updaterWired = false;   // listeners registered once
let updateManual = false;    // current check was user-requested → visible feedback

function sendToRenderer(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function sendUpdate(phase, extra) {
  sendToRenderer('update:status', { phase, manual: updateManual, ...(extra || {}) });
}

function getAutoUpdater() {
  if (_autoUpdater !== undefined) return _autoUpdater;
  try {
    _autoUpdater = require('electron-updater').autoUpdater;
    _autoUpdater.autoDownload = false;        // notify first; user decides
    _autoUpdater.autoInstallOnAppQuit = true;
    _autoUpdater.logger = { info: console.log, warn: console.warn, error: console.error, debug: () => {} };
  } catch (err) {
    console.error('[KEYREAPER] electron-updater not available:', err.message);
    _autoUpdater = null;
  }
  return _autoUpdater;
}

function wireAutoUpdater(up) {
  if (_updaterWired || !up) return;
  _updaterWired = true;
  up.on('checking-for-update', () => sendUpdate('checking'));
  up.on('update-available',     (info) => sendUpdate('available', { version: info && info.version }));
  up.on('update-not-available', () => sendUpdate('none'));
  up.on('download-progress',    (p) => sendUpdate('downloading', { percent: Math.round((p && p.percent) || 0) }));
  up.on('update-downloaded',    (info) => sendUpdate('downloaded', { version: info && info.version }));
  up.on('error',                (err) => sendUpdate('error', { error: (err && err.message) || String(err) }));
}

// Dev simulation: same update:status events as the real path, driven by timers.
let simTimers = [];
const SIM_VERSION = '9.9.9';
function clearSim() { simTimers.forEach(clearTimeout); simTimers = []; }
function simCheck() {
  clearSim();
  sendUpdate('checking');
  simTimers.push(setTimeout(() => sendUpdate('available', { version: SIM_VERSION }), 950));
}
function simDownload() {
  clearSim();
  let pct = 0;
  const tick = () => {
    pct += 4 + Math.floor(Math.random() * 15);
    if (pct >= 100) {
      sendUpdate('downloading', { percent: 100 });
      simTimers.push(setTimeout(() => sendUpdate('downloaded', { version: SIM_VERSION }), 450));
      return;
    }
    sendUpdate('downloading', { percent: pct });
    simTimers.push(setTimeout(tick, 240));
  };
  simTimers.push(setTimeout(tick, 200));
}

ipcMain.handle('update:check', (_e, opts) => {
  updateManual = !!(opts && opts.manual);
  if (!app.isPackaged) { simCheck(); return { simulated: true }; }
  const up = getAutoUpdater();
  if (!up) { sendUpdate('error', { error: 'Updater unavailable.' }); return { ok: false }; }
  wireAutoUpdater(up);
  Promise.resolve(up.checkForUpdates()).catch((err) => sendUpdate('error', { error: err.message }));
  return { ok: true };
});

ipcMain.handle('update:download', () => {
  if (!app.isPackaged) { simDownload(); return { simulated: true }; }
  const up = getAutoUpdater();
  if (!up) return { ok: false };
  Promise.resolve(up.downloadUpdate()).catch((err) => sendUpdate('error', { error: err.message }));
  return { ok: true };
});

ipcMain.handle('update:install', () => {
  if (!app.isPackaged) { console.log('[KEYREAPER] (dev sim) quitAndInstall'); sendUpdate('sim-install'); return { simulated: true }; }
  const up = getAutoUpdater();
  if (!up) return { ok: false };
  setImmediate(() => {
    try { up.quitAndInstall(); } catch (e) { console.error('[KEYREAPER] quitAndInstall failed:', e.message); }
  });
  return { ok: true };
});

ipcMain.handle('app:version', () => app.getVersion());

// --- Updater cache cleanup ---
// electron-updater leaves the installer mounted in <cache>/pending to run on quit
// (autoInstallOnAppQuit). Once the install is applied that's dead weight: ~100 MB
// and a pending install that may re-trigger. We delete it only if the mounted
// version is <= the one we're running; if it's NEWER it's a legitimate update
// waiting for the next quit, and we leave it alone.
function updaterCacheDirName() {
  try {
    const yml = fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8');
    const m = yml.match(/^updaterCacheDirName:\s*(.+)$/m);
    if (m) return m[1].trim();
  } catch { /* in dev it doesn't exist */ }
  return null;
}

function compareVersion(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

async function cleanStaleUpdaterCache() {
  if (!app.isPackaged || !process.env.LOCALAPPDATA) return;
  const dirName = updaterCacheDirName();
  if (!dirName) return;
  const pending = path.join(process.env.LOCALAPPDATA, dirName, 'pending');

  let info;
  try { info = JSON.parse(fs.readFileSync(path.join(pending, 'update-info.json'), 'utf8')); }
  catch { return; }   // nothing mounted: normal case

  const m = String(info.fileName || '').match(/-Setup-(\d+\.\d+\.\d+)\.exe$/i);
  if (!m) return;                                          // unexpected name: don't touch
  if (compareVersion(m[1], app.getVersion()) > 0) return;   // legitimate pending update

  try {
    await fs.promises.rm(pending, { recursive: true, force: true });
    console.log(`[KEYREAPER] updater cache cleaned (v${m[1]} already installed)`);
  } catch (err) {
    console.error('[KEYREAPER] could not clean updater cache:', err.message);
  }
}

// ---- Tray ----
function createTray() {
  const iconPath = path.join(__dirname, 'tray-icon.png');
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show KeyReaper',
      click: () => {
        if (win) {
          win.show();
          win.focus();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip('KeyReaper');
  tray.setContextMenu(contextMenu);

  tray.on('click', () => {
    if (win) {
      if (win.isVisible()) {
        win.hide();
      } else {
        win.show();
        win.focus();
      }
    }
  });
}

// ---- Single instance lock ----
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    createWindow();
    createTray();
    // No await: not urgent and may take time deleting ~100 MB.
    cleanStaleUpdaterCache();

    // Auto-check on startup, packaged only. Silent (updateManual = false):
    // the toast only appears if there's actually a new version.
    if (app.isPackaged) {
      setTimeout(() => {
        updateManual = false;
        const up = getAutoUpdater();
        if (!up) return;
        wireAutoUpdater(up);
        Promise.resolve(up.checkForUpdates())
          .catch((err) => console.error('[KEYREAPER] auto-update check failed:', err.message));
      }, 4000);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      } else if (win) {
        win.show();
        win.focus();
      }
    });
  });

  app.on('window-all-closed', () => {
    // Don't quit — keep running in tray
  });

  app.on('before-quit', () => {
    stopCracking();
    isQuitting = true;
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });
}
