'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Format bytes into a human-readable string (B / KB / MB / GB).
 * @param {number} bytes
 * @returns {string}
 */
function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

/**
 * Count the number of lines in a file via stream (memory-efficient).
 * @param {string} filePath
 * @returns {Promise<number>}
 */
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
      if (count === 0 && !lastCharWasNewline) {
        // Empty file or file with content but no newline — check actual file size
        try {
          const stat = fs.statSync(filePath);
          resolve(stat.size === 0 ? 0 : 1);
        } catch { resolve(0); }
      } else {
        if (!lastCharWasNewline && count >= 0) count++;
        resolve(count);
      }
    });
    stream.on('error', () => resolve(0));
  });
}

/**
 * Generate a custom wordlist from target data.
 * @param {object} config - { names, surnames, years, keywords, mutations }
 * @param {string} outputDir - directory to write the file
 * @returns {{ path: string, name: string, lines: number, size: number, sizeLabel: string }}
 */
function generateCustomWordlist(config, outputDir) {
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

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
  const filepath = path.join(outputDir, filename);
  const lines = Array.from(results).filter(w => w.length > 0);
  fs.writeFileSync(filepath, lines.join('\n'), 'utf-8');

  const size = fs.statSync(filepath).size;
  return {
    path: filepath,
    name: filename,
    lines: lines.length,
    size,
    sizeLabel: formatSize(size),
  };
}

module.exports = { formatSize, countLines, generateCustomWordlist };