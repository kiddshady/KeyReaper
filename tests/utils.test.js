'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { formatSize, countLines, generateCustomWordlist } = require('../src/lib/utils');

// ---- formatSize ----

describe('formatSize', () => {
  test('0 bytes', () => {
    expect(formatSize(0)).toBe('0 B');
  });

  test('bytes below 1 KB', () => {
    expect(formatSize(512)).toBe('512 B');
  });

  test('exactly 1023 B', () => {
    expect(formatSize(1023)).toBe('1023 B');
  });

  test('exactly 1 KB', () => {
    expect(formatSize(1024)).toBe('1.0 KB');
  });

  test('1.5 KB', () => {
    expect(formatSize(1536)).toBe('1.5 KB');
  });

  test('exactly 1 MB', () => {
    expect(formatSize(1048576)).toBe('1.0 MB');
  });

  test('2.5 MB', () => {
    expect(formatSize(2621440)).toBe('2.5 MB');
  });

  test('exactly 1 GB', () => {
    expect(formatSize(1073741824)).toBe('1.00 GB');
  });

  test('2.25 GB', () => {
    expect(formatSize(2415919104)).toBe('2.25 GB');
  });
});

// ---- countLines ----

describe('countLines', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('empty file returns 0', async () => {
    const f = path.join(tmpDir, 'empty.txt');
    fs.writeFileSync(f, '');
    expect(await countLines(f)).toBe(0);
  });

  test('single line without trailing newline returns 1', async () => {
    const f = path.join(tmpDir, 'one.txt');
    fs.writeFileSync(f, 'hello');
    expect(await countLines(f)).toBe(1);
  });

  test('single line with trailing newline returns 1', async () => {
    const f = path.join(tmpDir, 'one-nl.txt');
    fs.writeFileSync(f, 'hello\n');
    expect(await countLines(f)).toBe(1);
  });

  test('three lines without trailing newline returns 3', async () => {
    const f = path.join(tmpDir, 'three.txt');
    fs.writeFileSync(f, 'a\nb\nc');
    expect(await countLines(f)).toBe(3);
  });

  test('three lines with trailing newline returns 3', async () => {
    const f = path.join(tmpDir, 'three-nl.txt');
    fs.writeFileSync(f, 'a\nb\nc\n');
    expect(await countLines(f)).toBe(3);
  });

  test('non-existent file returns 0', async () => {
    expect(await countLines(path.join(tmpDir, 'nope.txt'))).toBe(0);
  });

  test('100 lines', async () => {
    const f = path.join(tmpDir, 'hundred.txt');
    fs.writeFileSync(f, Array.from({ length: 100 }, (_, i) => `line${i}`).join('\n'));
    expect(await countLines(f)).toBe(100);
  });
});

// ---- generateCustomWordlist ----

describe('generateCustomWordlist', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-gen-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('generates base words from names only', () => {
    const result = generateCustomWordlist({ names: ['john'], mutations: [] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('john');
    expect(result.lines).toBeGreaterThan(0);
    expect(result.sizeLabel).toMatch(/B|KB|MB/);
  });

  test('generates name+surname combinations', () => {
    const result = generateCustomWordlist({ names: ['john'], surnames: ['doe'], mutations: [] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('johndoe');
    expect(content).toContain('doejohn');
    expect(content).toContain('john.doe');
    expect(content).toContain('john_doe');
  });

  test('generates name+keyword combinations', () => {
    const result = generateCustomWordlist({ names: ['john'], keywords: ['admin'], mutations: [] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('johnadmin');
    expect(content).toContain('adminjohn');
  });

  test('capitalize mutation', () => {
    const result = generateCustomWordlist({ names: ['john'], mutations: ['capitalize'] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('john');
    expect(content).toContain('John');
  });

  test('upper mutation', () => {
    const result = generateCustomWordlist({ names: ['john'], mutations: ['upper'] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('JOHN');
  });

  test('leet mutation', () => {
    const result = generateCustomWordlist({ names: ['password'], mutations: ['leet'] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('p@$$w0rd'); // a→@, e→3, i→1, o→0, s→$
  });

  test('years mutation with custom years', () => {
    const result = generateCustomWordlist({ names: ['john'], years: ['2020'], mutations: ['years'] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('john2020');
    expect(content).toContain('john20'); // 2-digit suffix
  });

  test('years mutation with default range generates 1980-2030', () => {
    const result = generateCustomWordlist({ names: ['john'], mutations: ['years'] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('john1980');
    expect(content).toContain('john2030');
    expect(content).toContain('john80'); // 2-digit of 1980
  });

  test('numbers mutation generates 0-999', () => {
    const result = generateCustomWordlist({ names: ['john'], mutations: ['numbers'] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('john0');
    expect(content).toContain('john999');
    expect(content).toContain('john500');
  });

  test('symbols mutation', () => {
    const result = generateCustomWordlist({ names: ['john'], mutations: ['symbols'] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    expect(content).toContain('john!');
    expect(content).toContain('john@');
    expect(content).toContain('john123');
    expect(content).toContain('john!@#');
  });

  test('all mutations together produce more entries than any single', () => {
    const all = generateCustomWordlist({ names: ['john'], mutations: ['capitalize', 'upper', 'leet', 'years', 'numbers', 'symbols'] }, tmpDir);
    const cap = generateCustomWordlist({ names: ['john'], mutations: ['capitalize'] }, tmpDir);
    expect(all.lines).toBeGreaterThan(cap.lines);
  });

  test('empty config produces empty wordlist', () => {
    const result = generateCustomWordlist({ mutations: [] }, tmpDir);
    expect(result.lines).toBe(0);
  });

  test('no duplicates in output', () => {
    const result = generateCustomWordlist({ names: ['john'], surnames: ['john'], mutations: ['capitalize'] }, tmpDir);
    const content = fs.readFileSync(result.path, 'utf-8').split('\n');
    const unique = new Set(content);
    expect(unique.size).toBe(content.length);
  });

  test('returns correct file metadata', () => {
    const result = generateCustomWordlist({ names: ['test'], mutations: [] }, tmpDir);
    expect(result.path).toMatch(/custom_\d+\.txt$/);
    expect(result.name).toMatch(/^custom_\d+\.txt$/);
    expect(result.size).toBe(fs.statSync(result.path).size);
    expect(typeof result.lines).toBe('number');
  });
});