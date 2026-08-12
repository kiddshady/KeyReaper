/* ===== KeyReaper - Renderer ===== */

(function() {
'use strict';

const keyreaper = window.keyreaper;

// State
let state = {
  rarPath: null,
  mode: 'dictionary',
  cracking: false,
  paused: false,
  workers: [],
  totalTried: 0,
  totalEstimate: 0,
  startTime: 0,
};

// ===== Global Tooltip System =====
// Replaces CSS ::after tooltips — escapes overflow:hidden containers
const tooltipEl = document.createElement('div');
tooltipEl.className = 'global-tooltip';
tooltipEl.style.cssText = 'position:fixed;opacity:0;pointer-events:none;z-index:99999;';
document.body.appendChild(tooltipEl);
let tooltipTimeout = null;

function showGlobalTooltip(text, rect) {
  tooltipEl.textContent = text;
  tooltipEl.style.opacity = '1';
  // Measure tooltip
  const tipRect = tooltipEl.getBoundingClientRect();
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  let top = rect.top - tipRect.height - 6;
  // Clamp to viewport
  if (left < 6) left = 6;
  if (left + tipRect.width > window.innerWidth - 6) left = window.innerWidth - tipRect.width - 6;
  if (top < 6) top = rect.bottom + 6; // flip below if no room above
  tooltipEl.style.left = left + 'px';
  tooltipEl.style.top = top + 'px';
}

function hideGlobalTooltip() {
  tooltipEl.style.opacity = '0';
}

// Delegate mouseenter/mouseleave for any [data-tooltip]
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest('[data-tooltip]');
  if (!el) return;
  clearTimeout(tooltipTimeout);
  tooltipTimeout = setTimeout(() => {
    showGlobalTooltip(el.dataset.tooltip, el.getBoundingClientRect());
  }, 400);
});

document.addEventListener('mouseout', (e) => {
  const el = e.target.closest('[data-tooltip]');
  if (!el) return;
  clearTimeout(tooltipTimeout);
  hideGlobalTooltip();
});

// ===== DOM refs =====
const $ = (id) => document.getElementById(id);

const dropzone = $('dropzone');
const fileName = $('file-name');
const btnStart = $('btn-start');
const btnStop = $('btn-stop');
const btnPause = $('btn-pause');
const btnMinimize = $('btn-minimize');
const btnMaximize = $('btn-maximize');
const btnClose = $('btn-close');
const btnCheckUpdates = $('btn-check-updates');
const btnWordlist = $('btn-wordlist');
const wordlistPath = $('wordlist-path');
const workersSlider = $('workers-slider');
const workersValue = $('workers-value');
const statusIndicator = $('status-indicator');
const statusText = $('status-text');
const statTried = $('stat-tried');
const statSpeed = $('stat-speed');
const statElapsed = $('stat-elapsed');
const statWorkers = $('stat-workers');
const statEta = $('stat-eta');
const currentPwValue = $('current-pw-value');
const workersList = $('workers-list');
const consoleOutput = $('console-output');
const resultModal = $('result-modal');
const modalPassword = $('modal-password');
const modalStats = $('modal-stats');
const modalTitle = $('modal-title');
const modalSubtitle = $('modal-subtitle');
const btnCopy = $('btn-copy');
const btnModalClose = $('btn-modal-close');
const maskPattern = $('mask-pattern');
const maskPreview = $('mask-preview');
const passwordList = $('password-list');
const pwListCount = $('pw-list-count');
const historyModal = $('history-modal');
const historyList = $('history-list');
const btnHistoryClear = $('btn-history-clear');
const btnHistoryClose = $('btn-history-close');

// ===== Window controls =====
btnCheckUpdates.addEventListener('click', () => keyreaper.checkForUpdates({ manual: true }));
btnMinimize.addEventListener('click', () => keyreaper.minimize());
btnMaximize.addEventListener('click', () => keyreaper.maximize());
btnClose.addEventListener('click', () => keyreaper.close());

// ===== File selector =====
dropzone.addEventListener('click', async () => {
  const file = await keyreaper.openFile();
  if (file) setRarFile(file);
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('drag-over');
});

dropzone.addEventListener('dragleave', () => {
  dropzone.classList.remove('drag-over');
});

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag-over');
  const files = e.dataTransfer.files;
  if (files.length > 0) {
    const file = files[0];
    if (file.name.endsWith('.rar')) {
      const filePath = keyreaper.getPathForFile ? keyreaper.getPathForFile(file) : file.path;
      setRarFile(filePath);
    } else {
      log('Not a .rar file', 'error');
    }
  }
});

function getEngine() {
  const el = document.querySelector('input[name="engine"]:checked');
  return el ? el.value : 'hashcat';
}

function setRarFile(path) {
  state.rarPath = path;
  const name = path.split('\\').pop().split('/').pop();
  fileName.textContent = name;
  dropzone.classList.add('has-file');
  btnStart.disabled = false;
  log(`[TARGET] ${name}`, 'info');
  // Benchmark the target so the user knows the real speed before starting
  keyreaper.benchmark(path, getEngine());
}

// ===== Mode tabs =====
document.querySelectorAll('.mode-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.mode-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.mode-config').forEach(c => c.classList.remove('active'));
    tab.classList.add('active');
    const mode = tab.dataset.mode;
    state.mode = mode;
    $(`config-${mode}`).classList.add('active');
  });
});

// ===== Wordlist picker =====
btnWordlist.addEventListener('click', async () => {
  const file = await keyreaper.openFile([{ name: 'Text files', extensions: ['txt', 'lst', 'dict'] }, { name: 'All files', extensions: ['*'] }]);
  if (file) {
    wordlistPath.value = file;
    log(`[WORDLIST] ${file.split('\\').pop()}`, 'info');
  }
});

// ===== Wordlist drag & drop =====
const wordlistRow = $('wordlist-path').closest('.file-input-row');
wordlistRow.addEventListener('dragover', (e) => {
  e.preventDefault();
  wordlistRow.classList.add('drag-over');
});
wordlistRow.addEventListener('dragleave', () => {
  wordlistRow.classList.remove('drag-over');
});
wordlistRow.addEventListener('drop', (e) => {
  e.preventDefault();
  wordlistRow.classList.remove('drag-over');
  const files = e.dataTransfer.files;
  if (files.length > 0) {
    const file = files[0];
    const filePath = keyreaper.getPathForFile ? keyreaper.getPathForFile(file) : file.path;
    wordlistPath.value = filePath;
    log(`[WORDLIST] ${file.name}`, 'info');
  }
});

// ===== Password list count =====
passwordList.addEventListener('input', () => {
  const count = passwordList.value.split('\n').filter(l => l.trim()).length;
  pwListCount.textContent = `${count} password${count === 1 ? '' : 's'}`;
});

// ===== Workers slider =====
workersSlider.addEventListener('input', () => {
  workersValue.textContent = workersSlider.value;
});

// ===== Number spinner buttons =====
document.querySelectorAll('.spinner-btn').forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    const target = document.getElementById(btn.dataset.target);
    if (!target) return;
    const dir = btn.dataset.dir;
    const step = 1;
    const min = parseInt(target.min) || 0;
    const max = parseInt(target.max) || 999;
    let val = parseInt(target.value) || min;
    if (dir === 'up') val = Math.min(max, val + step);
    else val = Math.max(min, val - step);
    target.value = val;
    target.dispatchEvent(new Event('input', { bubbles: true }));
  });
});

// ===== Mask preview =====
maskPattern.addEventListener('input', updateMaskPreview);

function updateMaskPreview() {
  const mask = maskPattern.value;
  if (!mask) {
    maskPreview.textContent = '';
    return;
  }
  let preview = '';
  let i = 0;
  while (i < mask.length) {
    if (mask[i] === '?' && i + 1 < mask.length) {
      const t = mask[i + 1];
      if (t === 'l') preview += '[a-z]';
      else if (t === 'u') preview += '[A-Z]';
      else if (t === 'd') preview += '[0-9]';
      else if (t === 's') preview += '[!@#]';
      else if (t === 'a') preview += '[a-zA-Z0-9]';
      else preview += t;
      i += 2;
    } else {
      preview += mask[i];
      i++;
    }
  }
  maskPreview.textContent = preview;
}

// ===== Config validation =====
function validateConfig(config) {
  if (state.mode === 'dictionary') {
    if (!wordlistPath.value) {
      log('[ERROR] No wordlist selected', 'error');
      return null;
    }
    config.wordlistPath = wordlistPath.value;
    const muts = [];
    document.querySelectorAll('.mutation-cb:checked').forEach(cb => muts.push(cb.value));
    config.mutations = muts.length > 0 ? muts : false;
  } else if (state.mode === 'bruteforce') {
    config.charsets = [];
    document.querySelectorAll('.charset-cb:checked').forEach(cb => config.charsets.push(cb.value));
    config.customCharset = $('custom-charset').value;
    config.minLength = parseInt($('min-length').value);
    config.maxLength = parseInt($('max-length').value);
    if (config.charsets.length === 0 && !config.customCharset) {
      log('[ERROR] No charset selected', 'error');
      return null;
    }
    if (config.minLength > config.maxLength) {
      log('[ERROR] Min length cannot be greater than max length', 'error');
      return null;
    }
    if (config.minLength < 1 || config.maxLength < 1) {
      log('[ERROR] Lengths must be at least 1', 'error');
      return null;
    }
    // Warn on absurd search spaces
    const charsetLen = config.customCharset ? config.customCharset.length : config.charsets.reduce((acc, cs) => {
      return acc + ({ lower: 26, upper: 26, digits: 10, symbols: 29 }[cs] || 0);
    }, 0);
    if (charsetLen > 0 && config.maxLength >= 8 && charsetLen ** config.maxLength > 1e12) {
      log(`[WARN] Search space is ~${(charsetLen ** config.maxLength).toExponential(1)} combinations. This will take a very long time.`, 'warn');
    }
  } else if (state.mode === 'mask') {
    if (!maskPattern.value) {
      log('[ERROR] No mask pattern set', 'error');
      return null;
    }
    config.mask = maskPattern.value;
  } else if (state.mode === 'passwordlist') {
    const passwords = passwordList.value.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    if (passwords.length === 0) {
      log('[ERROR] Password list is empty', 'error');
      return null;
    }
    config.passwords = passwords;
  }
  return config;
}

// ===== Start button =====
btnStart.addEventListener('click', () => {
  if (!state.rarPath) return;

  const config = {
    rarPath: state.rarPath,
    mode: state.mode,
    numWorkers: parseInt(workersSlider.value),
    engine: getEngine(),
  };

  const validated = validateConfig(config);
  if (!validated) return;

  // Clear state
  state.cracking = true;
  state.paused = false;
  state.totalTried = 0;
  state.totalEstimate = 0;
  state.startTime = Date.now();
  state.workers = [];

  // UI update
  btnStart.disabled = true;
  btnStop.disabled = false;
  btnPause.disabled = false;
  btnPause.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="6" y="5" width="4" height="14" fill="currentColor"/><rect x="14" y="5" width="4" height="14" fill="currentColor"/></svg><span>Pause</span>';
  setStatus('running', 'CRACKING');
  statTried.textContent = '0';
  statSpeed.innerHTML = '0<span class="stat-unit">/s</span>';
  statElapsed.innerHTML = '0<span class="stat-unit">s</span>';
  statEta.textContent = '—';
  workersList.innerHTML = '';
  consoleOutput.innerHTML = '';

  const modeLabel = state.mode === 'dictionary' ? 'Dictionary' : state.mode === 'bruteforce' ? 'Brute Force' : state.mode === 'mask' ? 'Mask' : 'Password List';
  const engineLabel = config.engine === 'hashcat' ? 'Hashcat (GPU)' : 'UnRAR (CPU)';
  log(`[START] Mode: ${modeLabel} | Engine: ${engineLabel} | Workers: ${config.numWorkers}`, 'info');

  keyreaper.start(config);
});

// ===== Pause / Resume button =====
btnPause.addEventListener('click', () => {
  if (state.paused) {
    keyreaper.resume();
  } else {
    keyreaper.pause();
  }
});

// ===== Stop button =====
btnStop.addEventListener('click', () => {
  keyreaper.stop();
});

// ===== IPC events =====
keyreaper.onStarted((data) => {
  statWorkers.textContent = data.numWorkers;
  for (let i = 0; i < data.numWorkers; i++) {
    const bar = document.createElement('div');
    bar.className = 'worker-bar active';
    bar.id = `worker-${i}`;
    bar.innerHTML = `
      <span class="worker-id">W${i}</span>
      <span class="worker-status">Initializing...</span>
      <span class="worker-speed">0/s</span>
    `;
    workersList.appendChild(bar);
  }
});

keyreaper.onProgress((data) => {
  // Update per-worker
  const bar = $(`worker-${data.workerId}`);
  if (bar) {
    bar.querySelector('.worker-status').textContent = `Testing: ${data.current}`;
    bar.querySelector('.worker-speed').textContent = `${data.speed}/s`;
  }

  // Update global stats (tried is now the accumulated total from main)
  state.totalTried = data.tried;
  statTried.textContent = data.tried.toLocaleString();
  const elapsed = (Date.now() - state.startTime) / 1000;
  const globalSpeed = elapsed > 0 ? Math.round(data.tried / elapsed) : 0;
  statSpeed.innerHTML = `${globalSpeed}<span class="stat-unit">/s</span>`;
  statElapsed.innerHTML = formatTime(elapsed);
  currentPwValue.textContent = data.current;

  // ETA: remaining / global speed
  if (state.totalEstimate > 0 && globalSpeed > 0) {
    const remaining = Math.max(0, state.totalEstimate - data.tried);
    statEta.textContent = formatTime(remaining / globalSpeed);
  }
});

keyreaper.onFound((data) => {
  state.cracking = false;
  state.paused = false;
  btnStart.disabled = false;
  btnStop.disabled = true;
  btnPause.disabled = true;
  setStatus('found', 'FOUND');

  log(`[FOUND] Password: ${data.password}`, 'success');
  log(`[STATS] Tried: ${data.tried} | Time: ${data.elapsed}s | Worker: W${data.workerId}`, 'success');

  // Show modal
  modalTitle.textContent = 'PASSWORD FOUND';
  modalSubtitle.textContent = 'The password was cracked successfully';
  modalPassword.textContent = data.password;
  modalStats.innerHTML = `Tried: <b>${data.tried.toLocaleString()}</b> | Time: <b>${data.elapsed}s</b> | Worker: <b>W${data.workerId}</b>`;
  resultModal.classList.add('active');

  // Update workers
  document.querySelectorAll('.worker-bar').forEach(bar => {
    bar.classList.remove('active');
    bar.classList.add('done');
    if (bar.id !== `worker-${data.workerId}`) {
      bar.querySelector('.worker-status').textContent = 'Stopped';
    } else {
      bar.querySelector('.worker-status').textContent = 'FOUND IT!';
    }
  });
});

keyreaper.onStopped(() => {
  state.cracking = false;
  state.paused = false;
  btnStart.disabled = false;
  btnStop.disabled = true;
  btnPause.disabled = true;
  setStatus('idle', 'IDLE');
  log('[STOPPED] Operation aborted by user', 'warn');
  document.querySelectorAll('.worker-bar').forEach(bar => {
    bar.classList.remove('active');
    bar.querySelector('.worker-status').textContent = 'Stopped';
  });
});

keyreaper.onPaused((data) => {
  state.paused = true;
  btnPause.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16"><polygon points="6 4 20 12 6 20 6 4" fill="currentColor"/></svg><span>Resume</span>';
  setStatus('paused', 'PAUSED');
  log(`[PAUSED] ${data.tried.toLocaleString()} tried so far. Checkpoints saved.`, 'warn');
  document.querySelectorAll('.worker-bar').forEach(bar => {
    bar.classList.remove('active');
    bar.querySelector('.worker-status').textContent = 'Paused';
  });
});

keyreaper.onResumed((data) => {
  state.paused = false;
  state.startTime = Date.now();
  btnPause.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="6" y="5" width="4" height="14" fill="currentColor"/><rect x="14" y="5" width="4" height="14" fill="currentColor"/></svg><span>Pause</span>';
  setStatus('running', 'CRACKING');
  log('[RESUMED] Continuing from checkpoints...', 'info');
  for (let i = 0; i < data.numWorkers; i++) {
    const bar = $(`worker-${i}`);
    if (bar) {
      bar.classList.add('active');
      bar.querySelector('.worker-status').textContent = 'Resuming...';
    }
  }
});

keyreaper.onBenchmarkResult((data) => {
  if (data.error) {
    log(`[BENCHMARK] ${data.error}`, 'warn');
    return;
  }
  log(`[BENCHMARK] ~${data.speed}/s against this RAR (${data.tried} tries in ${data.elapsed}s)`, 'info');
});

keyreaper.onWorkerLog((data) => {
  log(`[W${data.workerId} stderr] ${data.stderr}`, 'warn');
});

keyreaper.onWorkerDone((data) => {
  const bar = $(`worker-${data.workerId}`);
  if (bar && !state.cracking) {
    bar.classList.remove('active');
    bar.querySelector('.worker-status').textContent = 'Done';
  }
});

keyreaper.onWorkerExhausted((data) => {
  const bar = $(`worker-${data.workerId}`);
  if (bar) {
    bar.classList.remove('active');
    bar.querySelector('.worker-status').textContent = `Exhausted (${data.tried})`;
  }
  log(`[W${data.workerId}] Exhausted after ${data.tried} attempts`, 'info');
});

keyreaper.onAllExhausted((data) => {
  state.cracking = false;
  state.paused = false;
  btnStart.disabled = false;
  btnStop.disabled = true;
  btnPause.disabled = true;
  setStatus('idle', 'EXHAUSTED');
  log(`[EXHAUSTED] All workers finished without finding the password (${data.tried.toLocaleString()} tried)`, 'warn');
  document.querySelectorAll('.worker-bar').forEach(bar => {
    bar.classList.remove('active');
    bar.querySelector('.worker-status').textContent = 'Exhausted';
  });
});

keyreaper.onError((data) => {
  log(`[ERROR] ${data.error}`, 'error');
  setStatus('error', 'ERROR');
  // If the error happened mid-crack, reset the UI so it doesn't stay stuck
  if (state.cracking) {
    state.cracking = false;
    state.paused = false;
    btnStart.disabled = false;
    btnStop.disabled = true;
    btnPause.disabled = true;
    document.querySelectorAll('.worker-bar').forEach(bar => {
      bar.classList.remove('active');
      bar.querySelector('.worker-status').textContent = 'Error';
    });
  }
});

// ===== History =====
function openHistory() {
  keyreaper.getHistory().then((history) => {
    historyList.innerHTML = '';
    if (!history || history.length === 0) {
      historyList.innerHTML = '<div class="history-empty">No cracks recorded yet.</div>';
    } else {
      history.forEach((entry) => {
        const row = document.createElement('div');
        row.className = 'history-row';
        const date = new Date(entry.timestamp);
        const dateStr = date.toLocaleString();
        row.innerHTML = `
          <div class="history-main">
            <span class="history-pw">${escapeHtml(entry.password)}</span>
            <span class="history-meta">${escapeHtml(entry.rar)} · ${escapeHtml(entry.mode)}</span>
          </div>
          <div class="history-side">
            <span class="history-tried">${entry.tried.toLocaleString()} tries</span>
            <span class="history-date">${dateStr}</span>
          </div>
        `;
        historyList.appendChild(row);
      });
    }
    historyModal.classList.add('active');
  });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// History button in the titlebar
const btnHistory = document.createElement('button');
btnHistory.className = 'win-btn';
btnHistory.dataset.tooltip = 'Crack history';
btnHistory.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 8v4l3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
btnHistory.addEventListener('click', openHistory);
document.querySelector('.titlebar-right').insertBefore(btnHistory, btnMinimize);

btnHistoryClose.addEventListener('click', () => historyModal.classList.remove('active'));
historyModal.addEventListener('click', (e) => {
  if (e.target === historyModal) historyModal.classList.remove('active');
});
btnHistoryClear.addEventListener('click', () => {
  keyreaper.clearHistory();
  historyList.innerHTML = '<div class="history-empty">No cracks recorded yet.</div>';
  log('[HISTORY] Cleared', 'info');
});

// ===== Profiles =====
const profileDropdown = $('profile-dropdown');
const profileTrigger = $('profile-dropdown-trigger');
const profileLabel = $('profile-dropdown-label');
const profilePanel = $('profile-dropdown-panel');
let selectedProfileId = null;
const btnProfileSave = $('btn-profile-save');
const btnProfileDelete = $('btn-profile-delete');
const profileSaveRow = $('profile-save-row');
const profileNameInput = $('profile-name-input');
const btnProfileConfirm = $('btn-profile-confirm');
const btnProfileCancel = $('btn-profile-cancel');

function getCurrentConfig() {
  const config = {
    mode: state.mode,
    engine: getEngine(),
    numWorkers: parseInt(workersSlider.value),
  };
  if (state.mode === 'dictionary') {
    config.wordlistPath = wordlistPath.value;
    config.mutations = Array.from(document.querySelectorAll('.mutation-cb:checked')).map(cb => cb.value);
  } else if (state.mode === 'bruteforce') {
    config.charsets = Array.from(document.querySelectorAll('.charset-cb:checked')).map(cb => cb.value);
    config.customCharset = $('custom-charset').value;
    config.minLength = parseInt($('min-length').value);
    config.maxLength = parseInt($('max-length').value);
  } else if (state.mode === 'mask') {
    config.mask = maskPattern.value;
  } else if (state.mode === 'passwordlist') {
    config.passwords = passwordList.value;
  }
  return config;
}

function applyProfile(config) {
  // Set engine
  const engineRadio = document.querySelector(`input[name="engine"][value="${config.engine}"]`);
  if (engineRadio) engineRadio.checked = true;

  // Set workers
  workersSlider.value = config.numWorkers || 4;
  workersValue.textContent = workersSlider.value;

  // Set mode tab
  const modeTab = document.querySelector(`.mode-tab[data-mode="${config.mode}"]`);
  if (modeTab) modeTab.click();

  // Set mode-specific config
  if (config.mode === 'dictionary') {
    if (config.wordlistPath) wordlistPath.value = config.wordlistPath;
    document.querySelectorAll('.mutation-cb').forEach(cb => {
      cb.checked = config.mutations && config.mutations.includes(cb.value);
    });
  } else if (config.mode === 'bruteforce') {
    document.querySelectorAll('.charset-cb').forEach(cb => {
      cb.checked = config.charsets && config.charsets.includes(cb.value);
    });
    $('custom-charset').value = config.customCharset || '';
    $('min-length').value = config.minLength || 1;
    $('max-length').value = config.maxLength || 4;
  } else if (config.mode === 'mask') {
    maskPattern.value = config.mask || '';
    updateMaskPreview();
  } else if (config.mode === 'passwordlist') {
    passwordList.value = config.passwords || '';
    passwordList.dispatchEvent(new Event('input'));
  }

  log(`[PROFILE] Loaded: ${config.name || 'profile'}`, 'info');
}

async function refreshProfiles() {
  const profiles = await keyreaper.listProfiles();
  profilePanel.innerHTML = '';
  selectedProfileId = null;
  profileLabel.textContent = '— Select profile —';

  if (profiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'profile-dropdown-empty';
    empty.textContent = 'No saved profiles';
    profilePanel.appendChild(empty);
    return;
  }

  profiles.forEach(p => {
    const item = document.createElement('div');
    item.className = 'profile-dropdown-item';
    item.dataset.id = p.id;
    const modeLabel = p.mode === 'dictionary' ? 'Dict' : p.mode === 'bruteforce' ? 'Brute' : p.mode === 'mask' ? 'Mask' : 'PW List';
    item.innerHTML = `<span class="profile-dropdown-item-name">${escapeHtml(p.name)}</span><span class="profile-dropdown-item-meta">${modeLabel} · ${p.engine}</span>`;
    item.addEventListener('click', async () => {
      selectedProfileId = p.id;
      profileLabel.textContent = p.name;
      profilePanel.querySelectorAll('.profile-dropdown-item').forEach(el => el.classList.remove('selected'));
      item.classList.add('selected');
      closeProfileDropdown();
      const config = await keyreaper.loadProfile(p.id);
      if (config) {
        applyProfile(config);
      } else {
        log('[PROFILE] Failed to load profile', 'error');
      }
    });
    profilePanel.appendChild(item);
  });
}

function openProfileDropdown() {
  profileDropdown.classList.add('open');
}

function closeProfileDropdown() {
  profileDropdown.classList.remove('open');
}

function toggleProfileDropdown() {
  profileDropdown.classList.toggle('open');
}

profileTrigger.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleProfileDropdown();
});

document.addEventListener('click', (e) => {
  if (!profileDropdown.contains(e.target)) closeProfileDropdown();
});

btnProfileSave.addEventListener('click', () => {
  profileSaveRow.style.display = 'flex';
  profileNameInput.value = '';
  profileNameInput.focus();
});

btnProfileCancel.addEventListener('click', () => {
  profileSaveRow.style.display = 'none';
});

btnProfileConfirm.addEventListener('click', async () => {
  const name = profileNameInput.value.trim();
  if (!name) {
    log('[PROFILE] Name required', 'error');
    return;
  }
  const config = getCurrentConfig();
  const result = await keyreaper.saveProfile(name, config);
  if (result) {
    log(`[PROFILE] Saved: ${name}`, 'success');
    profileSaveRow.style.display = 'none';
    await refreshProfiles();
    selectedProfileId = result.id;
    profileLabel.textContent = name;
    const item = profilePanel.querySelector(`[data-id="${result.id}"]`);
    if (item) item.classList.add('selected');
  } else {
    log('[PROFILE] Failed to save', 'error');
  }
});

profileNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') btnProfileConfirm.click();
  if (e.key === 'Escape') btnProfileCancel.click();
});

btnProfileDelete.addEventListener('click', async () => {
  const id = selectedProfileId;
  if (!id) {
    log('[PROFILE] No profile selected', 'warn');
    return;
  }
  const ok = await keyreaper.deleteProfile(id);
  if (ok) {
    log('[PROFILE] Deleted', 'info');
    await refreshProfiles();
  } else {
    log('[PROFILE] Failed to delete', 'error');
  }
});

// Load profiles on startup
refreshProfiles();

// ===== Wordlist Manager =====
const btnWordlistManage = $('btn-wordlist-manage');
const wordlistModal = $('wordlist-modal');
const wordlistGrid = $('wordlist-grid');
const btnWlAdd = $('btn-wl-add');
const btnWlClose = $('btn-wl-close');
const wlSearch = $('wl-search');

let wordlists = [];

async function refreshWordlists() {
  wordlists = await keyreaper.listWordlists();
  renderWordlists(wordlists);
}

function renderWordlists(list) {
  wordlistGrid.innerHTML = '';
  if (!list || list.length === 0) {
    wordlistGrid.innerHTML = '<div class="wordlist-empty">No wordlists registered. Click "Add Wordlist" to register one.</div>';
    return;
  }
  list.forEach(wl => {
    const card = document.createElement('div');
    card.className = 'wordlist-card-item';
    card.innerHTML = `
      <div class="wl-card-info">
        <span class="wl-card-name">${escapeHtml(wl.name)}</span>
        <span class="wl-card-meta">${wl.lines.toLocaleString()} lines \u00b7 ${wl.sizeLabel}</span>
        <span class="wl-card-cat">${escapeHtml(wl.category || 'general')}</span>
      </div>
      <div class="wl-card-actions">
        <button class="wl-btn-use" data-path="${escapeHtml(wl.path)}" data-tooltip="Use this wordlist">Use</button>
        <button class="wl-btn-remove" data-id="${wl.id}" data-tooltip="Remove from registry">
          <svg viewBox="0 0 24 24" width="12" height="12"><line x1="6" y1="6" x2="18" y2="18" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><line x1="18" y1="6" x2="6" y2="18" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
        </button>
      </div>
    `;
    wordlistGrid.appendChild(card);
  });

  wordlistGrid.querySelectorAll('.wl-btn-use').forEach(btn => {
    btn.addEventListener('click', () => {
      const filePath = btn.dataset.path;
      wordlistPath.value = filePath;
      log(`[WORDLIST] Selected: ${filePath.split('\\').pop()}`, 'info');
      wordlistModal.classList.remove('active');
    });
  });

  wordlistGrid.querySelectorAll('.wl-btn-remove').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      await keyreaper.removeWordlist(id);
      log('[WORDLIST] Removed from registry', 'info');
      await refreshWordlists();
    });
  });
}

btnWordlistManage.addEventListener('click', async () => {
  await refreshWordlists();
  wordlistModal.classList.add('active');
});

btnWlAdd.addEventListener('click', async () => {
  const file = await keyreaper.openFile([
    { name: 'Text files', extensions: ['txt', 'lst', 'dict'] },
    { name: 'All files', extensions: ['*'] }
  ]);
  if (!file) return;
  const result = await keyreaper.addWordlist(file);
  if (result) {
    log(`[WORDLIST] Registered: ${result.name} (${result.lines.toLocaleString()} lines)`, 'success');
    await refreshWordlists();
  } else {
    log('[WORDLIST] Failed to register wordlist', 'error');
  }
});

btnWlClose.addEventListener('click', () => wordlistModal.classList.remove('active'));
wordlistModal.addEventListener('click', (e) => {
  if (e.target === wordlistModal) wordlistModal.classList.remove('active');
});

wlSearch.addEventListener('input', () => {
  const q = wlSearch.value.toLowerCase();
  const filtered = wordlists.filter(w => w.name.toLowerCase().includes(q) || (w.category || '').toLowerCase().includes(q));
  renderWordlists(filtered);
});

// ===== Download Popular Wordlists =====
const btnWlDownload = $('btn-wl-download');
const downloadModal = $('download-modal');
const downloadList = $('download-list');
const btnDlClose = $('btn-dl-close');

btnWlDownload.addEventListener('click', async () => {
  const popular = await keyreaper.getPopularWordlists();
  downloadList.innerHTML = '';
  popular.forEach(wl => {
    const card = document.createElement('div');
    card.className = 'download-card';
    card.id = `dl-card-${wl.id}`;
    card.innerHTML = `
      <div class="dl-card-info">
        <div class="dl-card-name">${escapeHtml(wl.name)}</div>
        <div class="dl-card-desc">${escapeHtml(wl.desc)} · ${escapeHtml(wl.size)}</div>
      </div>
      <button class="btn-primary dl-btn-download" data-id="${wl.id}" data-tooltip="Download ${escapeHtml(wl.name)}">Download</button>
    `;
    downloadList.appendChild(card);
  });
  downloadModal.classList.add('active');
});

btnDlClose.addEventListener('click', () => downloadModal.classList.remove('active'));
downloadModal.addEventListener('click', (e) => {
  if (e.target === downloadModal) downloadModal.classList.remove('active');
});

downloadList.addEventListener('click', async (e) => {
  const btn = e.target.closest('.dl-btn-download');
  if (!btn) return;
  const wlId = btn.dataset.id;
  const card = $(`dl-card-${wlId}`);
  btn.disabled = true;
  btn.textContent = 'Downloading...';
  card.insertAdjacentHTML('beforeend', '<div class="dl-progress" id="dl-progress-' + wlId + '"><div class="dl-progress-bar"></div></div>');
  const result = await keyreaper.downloadWordlist(wlId);
  if (result.error) {
    btn.textContent = 'Failed';
    btn.style.opacity = '0.5';
    log(`[DOWNLOAD] Failed: ${result.error}`, 'error');
  } else {
    btn.textContent = 'Done';
    btn.style.opacity = '0.5';
    log(`[DOWNLOAD] ${result.name} (${result.lines.toLocaleString()} lines) downloaded and registered`, 'success');
  }
  const prog = $(`dl-progress-${wlId}`);
  if (prog) prog.remove();
});

keyreaper.onDownloadProgress((data) => {
  if (data.done) return;
  const bar = document.querySelector(`#dl-progress-${data.id} .dl-progress-bar`);
  if (bar) bar.style.width = `${data.pct}%`;
});

// ===== Custom Wordlist Generator =====
const btnWlGenerate = $('btn-wl-generate');
const generatorModal = $('generator-modal');
const btnGenCreate = $('btn-gen-create');
const btnGenClose = $('btn-gen-close');
const genNames = $('gen-names');
const genSurnames = $('gen-surnames');
const genYears = $('gen-years');
const genKeywords = $('gen-keywords');
const genPreview = $('gen-preview');

function parseGenInput(textarea) {
  return textarea.value.split('\n').map(l => l.trim()).filter(l => l.length > 0);
}

function estimateGenCount() {
  const names = parseGenInput(genNames);
  const surnames = parseGenInput(genSurnames);
  const keywords = parseGenInput(genKeywords);
  const years = genYears.value.split(',').map(y => y.trim()).filter(y => y.length > 0).map(Number).filter(y => !isNaN(y));
  const mutations = Array.from(document.querySelectorAll('.gen-mutation-cb:checked')).map(cb => cb.value);

  let base = names.length + surnames.length + keywords.length;
  base += names.length * surnames.length * 4;
  base += names.length * keywords.length * 2;

  let mult = 1;
  if (mutations.includes('capitalize')) mult += 1;
  if (mutations.includes('upper')) mult += 1;
  if (mutations.includes('leet')) mult += 1;
  if (mutations.includes('years')) {
    const yrCount = years.length > 0 ? years.length * 2 : 102;
    mult += yrCount;
  }
  if (mutations.includes('numbers')) mult += 1000;
  if (mutations.includes('symbols')) mult += 10;

  return base * mult;
}

function updateGenPreview() {
  const count = estimateGenCount();
  if (count > 1e6) {
    genPreview.textContent = `~${(count / 1e6).toFixed(1)}M entries`;
    genPreview.classList.add('gen-preview-warn');
  } else if (count > 1e3) {
    genPreview.textContent = `~${(count / 1e3).toFixed(1)}K entries`;
    genPreview.classList.remove('gen-preview-warn');
  } else {
    genPreview.textContent = `~${count} entries`;
    genPreview.classList.remove('gen-preview-warn');
  }
}

[genNames, genSurnames, genYears, genKeywords].forEach(el => {
  el.addEventListener('input', updateGenPreview);
});
document.querySelectorAll('.gen-mutation-cb').forEach(cb => {
  cb.addEventListener('change', updateGenPreview);
});

btnWlGenerate.addEventListener('click', () => {
  generatorModal.classList.add('active');
  updateGenPreview();
});

btnGenClose.addEventListener('click', () => generatorModal.classList.remove('active'));
generatorModal.addEventListener('click', (e) => {
  if (e.target === generatorModal) generatorModal.classList.remove('active');
});

btnGenCreate.addEventListener('click', async () => {
  const names = parseGenInput(genNames);
  const surnames = parseGenInput(genSurnames);
  const keywords = parseGenInput(genKeywords);
  const years = genYears.value.split(',').map(y => y.trim()).filter(y => y.length > 0).map(Number).filter(y => !isNaN(y));
  const mutations = Array.from(document.querySelectorAll('.gen-mutation-cb:checked')).map(cb => cb.value);

  if (names.length === 0 && surnames.length === 0 && keywords.length === 0) {
    log('[GEN] Enter at least one name, surname or keyword', 'error');
    return;
  }

  btnGenCreate.disabled = true;
  btnGenCreate.textContent = 'Generating...';

  const result = await keyreaper.generateWordlist({ names, surnames, years, keywords, mutations });

  btnGenCreate.disabled = false;
  btnGenCreate.textContent = 'Generate & Save';

  if (result) {
    log(`[GEN] Generated ${result.lines.toLocaleString()} entries → ${result.name}`, 'success');
    generatorModal.classList.remove('active');
    await refreshWordlists();
    wordlistModal.classList.add('active');
  } else {
    log('[GEN] Generation failed', 'error');
  }
});

// ===== Modal =====
btnModalClose.addEventListener('click', () => {
  resultModal.classList.remove('active');
});

resultModal.addEventListener('click', (e) => {
  if (e.target === resultModal) {
    resultModal.classList.remove('active');
  }
});

btnCopy.addEventListener('click', () => {
  const pw = modalPassword.textContent;
  navigator.clipboard.writeText(pw).then(() => {
    log(`[COPIED] Password copied to clipboard`, 'info');
  });
});

// ===== Helpers =====
function setStatus(cls, text) {
  statusIndicator.className = `status-indicator ${cls}`;
  statusText.textContent = text;
}

function log(msg, type = '') {
  const line = document.createElement('div');
  line.className = `console-line ${type}`;
  line.textContent = msg;
  consoleOutput.appendChild(line);
  consoleOutput.scrollTop = consoleOutput.scrollHeight;
}

function formatTime(seconds) {
  if (seconds < 60) return `${Math.round(seconds)}<span class="stat-unit">s</span>`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}<span class="stat-unit">s</span>`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

// ===== Keyboard =====
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (resultModal.classList.contains('active')) {
      resultModal.classList.remove('active');
    }
    if (historyModal.classList.contains('active')) {
      historyModal.classList.remove('active');
    }
  }
});

// ===== Init =====
log('[READY] Awaiting target...', '');

// ===== Auto-update toast =====
// ===== Guided Attack Wizard =====
const btnGuidedAttack = $('btn-guided-attack');
const templateModal = $('template-modal');
const btnTemplateClose = $('btn-template-close');
const btnTemplateCancel = $('btn-template-cancel');
const btnTemplateStart = $('btn-template-start');
const tplNames = $('tpl-names');
const tplSurnames = $('tpl-surnames');
const tplKeywords = $('tpl-keywords');
const tplYears = $('tpl-years');
const templateIndicator = $('template-indicator');
const templatePhaseLabel = $('template-phase-label');
const templatePhaseName = $('template-phase-name');
const btnTemplateStop = $('btn-template-stop');

btnGuidedAttack.addEventListener('click', () => {
  if (state.cracking) {
    log('[TEMPLATE] Stop current attack first', 'warn');
    return;
  }
  if (!state.rarPath) {
    log('[TEMPLATE] Select a RAR file first', 'warn');
    return;
  }
  templateModal.classList.add('active');
});

btnTemplateClose.addEventListener('click', () => templateModal.classList.remove('active'));
btnTemplateCancel.addEventListener('click', () => templateModal.classList.remove('active'));

btnTemplateStart.addEventListener('click', async () => {
  const names = tplNames.value.split('\n').map(l => l.trim()).filter(l => l);
  const surnames = tplSurnames.value.split('\n').map(l => l.trim()).filter(l => l);
  const keywords = tplKeywords.value.split('\n').map(l => l.trim()).filter(l => l);
  const years = tplYears.value.split(',').map(l => l.trim()).filter(l => l);

  if (names.length === 0 && surnames.length === 0 && keywords.length === 0) {
    log('[TEMPLATE] Enter at least one name, surname, or keyword', 'error');
    return;
  }

  const result = await keyreaper.runTemplate({
    rarPath: state.rarPath,
    names, surnames, keywords, years,
    numWorkers: parseInt(workersSlider.value),
  });

  if (result.error) {
    log(`[TEMPLATE] ${result.error}`, 'error');
    return;
  }

  log(`[TEMPLATE] Started: ${result.phases} phases, wordlist: ${result.wordlist.name} (${result.wordlist.lines} lines)`, 'info');
  templateModal.classList.remove('active');
  templateIndicator.style.display = 'flex';
  templatePhaseLabel.textContent = `Phase 1 / ${result.phases}`;
  templatePhaseName.textContent = 'Dictionary (custom wordlist + mutations)';
});

btnTemplateStop.addEventListener('click', () => {
  keyreaper.stopTemplate();
});

keyreaper.onTemplatePhase((data) => {
  templatePhaseLabel.textContent = `Phase ${data.phase} / ${data.total}`;
  templatePhaseName.textContent = data.name;
  log(`[TEMPLATE] Phase ${data.phase}/${data.total}: ${data.name}`, 'info');
});

keyreaper.onTemplateDone((data) => {
  templateIndicator.style.display = 'none';
  if (data.found) {
    log(`[TEMPLATE] Password found in phase ${data.phase}: ${data.password}`, 'success');
  } else if (data.stopped) {
    log('[TEMPLATE] Attack stopped', 'warn');
  } else {
    log('[TEMPLATE] All phases exhausted - password not found', 'warn');
  }
});

(function initUpdater() {
  const toast = $('update-toast');
  const toastText = $('update-toast-text');
  const toastIcon = $('update-toast-icon');
  const toastActions = $('update-toast-actions');
  const toastProgress = $('update-toast-progress');
  const toastProgressBar = $('update-toast-progress-bar');
  let toastTimer = null;

  function showToast(html, actionsHtml, durationMs) {
    if (toastTimer) clearTimeout(toastTimer);
    toastText.innerHTML = html;
    toastActions.innerHTML = actionsHtml || '';
    toast.classList.add('visible');
    if (durationMs) {
      toastTimer = setTimeout(() => toast.classList.remove('visible'), durationMs);
    }
  }

  function hideToast() {
    toast.classList.remove('visible');
    if (toastTimer) clearTimeout(toastTimer);
  }

  function setProgress(pct) {
    toastProgressBar.style.width = (pct || 0) + '%';
    toastProgress.classList.add('visible');
  }

  function hideProgress() {
    toastProgress.classList.remove('visible');
  }

  keyreaper.onUpdateStatus((data) => {
    const { phase, manual, version, percent, error } = data;
    switch (phase) {
      case 'checking':
        if (manual) showToast('Checking for updates...', '', 0);
        break;

      case 'available':
        hideProgress();
        showToast(
          `Update <b>v${version}</b> available`,
          `<button class="primary" id="btn-update-download">Download</button><button id="btn-update-dismiss">Dismiss</button>`,
          0
        );
        $('btn-update-download').addEventListener('click', () => {
          showToast('Downloading update... <b>0%</b>', '', 0);
          setProgress(0);
          keyreaper.downloadUpdate();
        });
        $('btn-update-dismiss').addEventListener('click', hideToast);
        break;

      case 'downloading':
        setProgress(percent);
        showToast(`Downloading update... <b>${percent}%</b>`, '', 0);
        break;

      case 'downloaded':
        hideProgress();
        showToast(
          `Update <b>v${version}</b> ready`,
          `<button class="primary" id="btn-update-install">Install & Restart</button><button id="btn-update-later">Later</button>`,
          0
        );
        $('btn-update-install').addEventListener('click', () => keyreaper.installUpdate());
        $('btn-update-later').addEventListener('click', hideToast);
        break;

      case 'none':
        hideProgress();
        if (manual) showToast('KeyReaper is up to date', '', 3000);
        else hideToast();
        break;

      case 'error':
        hideProgress();
        showToast(`Update check failed: ${error}`, '', 5000);
        break;
    }
  });

  // Simulate update check on startup in dev mode (main process fakes the whole flow)
  keyreaper.checkForUpdates({ manual: false });
})();

})();
