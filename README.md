# 🔑 KeyReaper

**GPU-accelerated RAR password cracker — cyberpunk edition.**

KeyReaper is a desktop app that recovers lost or forgotten passwords from RAR archives using the combined power of GPU (Hashcat) and CPU (UnRAR) engines. Built with a sleek cyberpunk UI on Electron + Python.

![version](https://img.shields.io/badge/version-1.0.0-cyan)
![platform](https://img.shields.io/badge/platform-Windows%20x64-blue)
![license](https://img.shields.io/badge/license-MIT-green)

## ⚡ Features

- **Dual engine** — Hashcat (GPU, blazing fast) and UnRAR (CPU, reliable fallback)
- **Four attack modes** — Dictionary, Brute-force, Mask, and Word Mutation
- **Multi-worker** — Configurable parallel workers (1–16) to saturate your hardware
- **Pause & Resume** — Save state mid-crack and continue later
- **Live stats** — Real-time speed, ETA, attempts, and per-worker progress
- **Benchmark** — Measure actual cracking speed against your target before starting
- **History** — Track past cracks with timestamps, passwords, and stats
- **Cyberpunk UI** — Custom titlebar, glassmorphism panels, neon accents, edge fades
- **Drag & drop** — Drop a `.rar` file right onto the window

## 🧠 Attack Modes

| Mode | Description |
|------|-------------|
| **Dictionary** | Feed a wordlist file — ideal for common passwords |
| **Brute-force** | Exhaustive search over a custom charset and length range |
| **Mask** | Hashcat-style mask patterns (`?l?l?l?l?d?d`) with live preview |
| **Mutation** | Take dictionary words and apply transformations: capitalize, leet-speak, year suffixes, number append, symbol suffixes |

## 🔧 Requirements

- **Windows 10/11 x64**
- [WinRAR](https://www.win-rar.com/) installed (provides `UnRAR.exe` at `C:\Program Files\WinRAR\`)
- [Hashcat 7.x](https://hashcat.net/hashcat/) (optional, for GPU acceleration)
- [John the Ripper jumbo](https://www.openwall.com/john/) (for `rar2john.exe`)
- Python 3.x on PATH
- Node.js (to run the Electron shell)

## 🚀 Quick Start

```bash
git clone https://github.com/kiddshady/keyreaper.git
cd keyreaper
npm install
npm start
```

## 🏗️ Tech Stack

- **Frontend** — Vanilla HTML/CSS/JS with custom cyberpunk design system
- **Backend** — Electron main process (Node.js) orchestrating Python workers
- **Cracking** — Python worker processes calling Hashcat (GPU) or UnRAR (CPU)
- **IPC** — Electron `ipcMain`/`ipcRenderer` with context isolation

## 📁 Project Structure

```
keyreaper/
├── src/
│   ├── main.js        # Electron main process
│   ├── preload.js     # Context bridge (secure IPC)
│   ├── renderer.js    # UI logic
│   ├── index.html     # App shell
│   ├── styles.css     # Cyberpunk design system
│   └── cracker.py     # Python cracking engine
├── build/
│   └── icon.ico       # App icon
├── package.json
└── README.md
```

## ⚠️ Disclaimer

This tool is intended for **legitimate password recovery** — your own archives you've lost access to. Don't be a dick.

## 📄 License

MIT © kiddshady
