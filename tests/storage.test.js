'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  listProfiles,
  saveProfile,
  loadProfile,
  deleteProfile,
  readWordlistMeta,
  writeWordlistMeta,
  scanWordlistFile,
} = require('../src/lib/storage');

// ---- Helper: fresh temp dataDir per test ----

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-store-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---- Profiles CRUD ----

describe('Profiles CRUD', () => {
  test('listProfiles returns empty array on fresh dir', () => {
    expect(listProfiles(tmpDir)).toEqual([]);
  });

  test('saveProfile creates a JSON file and returns metadata', () => {
    const config = { mode: 'dictionary', engine: 'hashcat', wordlistPath: '/tmp/wl.txt' };
    const result = saveProfile(tmpDir, 'Test Profile', config);
    expect(result.id).toBeTruthy();
    expect(result.name).toBe('Test Profile');
    expect(result.mode).toBe('dictionary');
    expect(result.engine).toBe('hashcat');
    expect(result.createdAt).toBeTruthy();
    // File exists on disk
    expect(fs.existsSync(path.join(tmpDir, 'profiles', `${result.id}.json`))).toBe(true);
  });

  test('listProfiles returns saved profiles sorted by date desc', async () => {
    const c1 = { mode: 'dictionary', engine: 'hashcat' };
    const c2 = { mode: 'bruteforce', engine: 'unrar' };
    const r1 = saveProfile(tmpDir, 'First', c1);
    // Wait 15ms to ensure different ISO timestamps
    await new Promise(r => setTimeout(r, 15));
    const r2 = saveProfile(tmpDir, 'Second', c2);
    const list = listProfiles(tmpDir);
    expect(list).toHaveLength(2);
    // Most recent first
    expect(list[0].name).toBe('Second');
    expect(list[1].name).toBe('First');
  });

  test('loadProfile returns full config', () => {
    const config = { mode: 'mask', engine: 'hashcat', mask: '?l?l?d?d', charsets: ['lower', 'digits'] };
    const result = saveProfile(tmpDir, 'Mask Profile', config);
    const loaded = loadProfile(tmpDir, result.id);
    expect(loaded).not.toBeNull();
    expect(loaded.mode).toBe('mask');
    expect(loaded.mask).toBe('?l?l?d?d');
    expect(loaded.charsets).toEqual(['lower', 'digits']);
    expect(loaded.name).toBe('Mask Profile');
  });

  test('loadProfile returns null for non-existent id', () => {
    expect(loadProfile(tmpDir, 'nonexistent')).toBeNull();
  });

  test('deleteProfile removes the file', () => {
    const result = saveProfile(tmpDir, 'To Delete', { mode: 'dictionary' });
    expect(deleteProfile(tmpDir, result.id)).toBe(true);
    expect(listProfiles(tmpDir)).toEqual([]);
  });

  test('deleteProfile returns false for non-existent id', () => {
    expect(deleteProfile(tmpDir, 'nonexistent')).toBe(false);
  });

  test('full CRUD cycle', () => {
    // Create
    const result = saveProfile(tmpDir, 'CRUD Test', { mode: 'bruteforce', engine: 'unrar' });
    expect(listProfiles(tmpDir)).toHaveLength(1);
    // Read
    const loaded = loadProfile(tmpDir, result.id);
    expect(loaded.name).toBe('CRUD Test');
    // Delete
    deleteProfile(tmpDir, result.id);
    expect(listProfiles(tmpDir)).toEqual([]);
    expect(loadProfile(tmpDir, result.id)).toBeNull();
  });
});

// ---- Wordlist metadata ----

describe('Wordlist metadata', () => {
  test('readWordlistMeta returns empty array on fresh dir', () => {
    expect(readWordlistMeta(tmpDir)).toEqual([]);
  });

  test('writeWordlistMeta + readWordlistMeta round-trip', () => {
    const meta = [
      { id: 'abc', path: '/tmp/wl.txt', name: 'wl.txt', lines: 100, size: 500 },
      { id: 'def', path: '/tmp/wl2.txt', name: 'wl2.txt', lines: 200, size: 1000 },
    ];
    writeWordlistMeta(tmpDir, meta);
    const read = readWordlistMeta(tmpDir);
    expect(read).toHaveLength(2);
    expect(read[0].id).toBe('abc');
    expect(read[1].name).toBe('wl2.txt');
  });

  test('writeWordlistMeta overwrites previous data', () => {
    writeWordlistMeta(tmpDir, [{ id: 'old', name: 'old.txt' }]);
    writeWordlistMeta(tmpDir, [{ id: 'new', name: 'new.txt' }]);
    const read = readWordlistMeta(tmpDir);
    expect(read).toHaveLength(1);
    expect(read[0].id).toBe('new');
  });
});

// ---- scanWordlistFile ----

describe('scanWordlistFile', () => {
  test('returns correct metadata for a wordlist file', async () => {
    const f = path.join(tmpDir, 'test-wl.txt');
    fs.writeFileSync(f, 'password\n123456\nadmin\n');
    const result = await scanWordlistFile(f);
    expect(result).not.toBeNull();
    expect(result.path).toBe(f);
    expect(result.name).toBe('test-wl.txt');
    expect(result.lines).toBe(3);
    expect(result.size).toBe(fs.statSync(f).size);
    expect(result.sizeLabel).toMatch(/B|KB/);
  });

  test('returns null for non-existent file', async () => {
    expect(await scanWordlistFile(path.join(tmpDir, 'nope.txt'))).toBeNull();
  });

  test('returns correct metadata for empty file', async () => {
    const f = path.join(tmpDir, 'empty.txt');
    fs.writeFileSync(f, '');
    const result = await scanWordlistFile(f);
    expect(result).not.toBeNull();
    expect(result.lines).toBe(0);
    expect(result.size).toBe(0);
  });
});