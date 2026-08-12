'use strict';

const fs = require('fs');
const path = require('path');
const { formatSize, countLines } = require('./utils');

// ---- Profiles ----

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function listProfiles(dataDir) {
  const profilesDir = path.join(dataDir, 'profiles');
  ensureDir(profilesDir);
  try {
    const files = fs.readdirSync(profilesDir).filter(f => f.endsWith('.json'));
    return files.map(f => {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(profilesDir, f), 'utf-8'));
        return { id: f.replace('.json', ''), name: data.name, mode: data.mode, engine: data.engine, createdAt: data.createdAt };
      } catch { return null; }
    }).filter(Boolean).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  } catch { return []; }
}

function saveProfile(dataDir, name, config) {
  const profilesDir = path.join(dataDir, 'profiles');
  ensureDir(profilesDir);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const profile = { id, name, ...config, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(profilesDir, `${id}.json`), JSON.stringify(profile, null, 2));
  return { id, name, mode: config.mode, engine: config.engine, createdAt: profile.createdAt };
}

function loadProfile(dataDir, id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, 'profiles', `${id}.json`), 'utf-8'));
  } catch { return null; }
}

function deleteProfile(dataDir, id) {
  try {
    fs.unlinkSync(path.join(dataDir, 'profiles', `${id}.json`));
    return true;
  } catch { return false; }
}

// ---- Wordlist metadata ----

function readWordlistMeta(dataDir) {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'wordlists-meta.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writeWordlistMeta(dataDir, meta) {
  fs.writeFileSync(path.join(dataDir, 'wordlists-meta.json'), JSON.stringify(meta, null, 2));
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

module.exports = {
  listProfiles,
  saveProfile,
  loadProfile,
  deleteProfile,
  readWordlistMeta,
  writeWordlistMeta,
  scanWordlistFile,
};