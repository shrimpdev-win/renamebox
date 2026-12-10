<div align="center">

<img src="docs/screenshots/renamebox-icon.png" width="112" alt="RenameBox icon">

# RenameBox

A free, offline bulk file renamer for Windows with real-time diff preview, 9 built-in presets, EXIF photo date support, automatic conflict resolution, and persistent 50-step one-click undo.

[![Download — shrimpdev.win](https://img.shields.io/badge/Download-shrimpdev.win-FF7A59)](https://shrimpdev.win/en/programs/renamebox/)
[![Checks](https://github.com/shrimpdev-win/renamebox/actions/workflows/check.yml/badge.svg)](https://github.com/shrimpdev-win/renamebox/actions/workflows/check.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-blue)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.0-informational)](https://shrimpdev.win/en/programs/renamebox/)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-lightgrey)
![Stack](https://img.shields.io/badge/stack-Tauri%202%20%C2%B7%20React%2019-24C8DB)
![Languages](https://img.shields.io/badge/UI-%ED%95%9C%EA%B5%AD%EC%96%B4%20%C2%B7%20English%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E%20%C2%B7%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-lightgrey)

**[Official Website & Windows Download (shrimpdev.win)](https://shrimpdev.win/en/programs/renamebox/)**

**English** | [한국어](README.ko.md)

</div>

<p align="center">
  <img src="docs/screenshots/renamebox-main.png" alt="RenameBox main window showing real-time before/after filename preview with green diff highlights">
</p>

## Download and install

Get the official Windows 10/11 installer from the official site:

- English: https://shrimpdev.win/en/programs/renamebox/
- 한국어: https://shrimpdev.win/ko/programs/renamebox/
- 日本語: https://shrimpdev.win/ja/programs/renamebox/
- 简体中文: https://shrimpdev.win/zh/programs/renamebox/

Drag and drop files or folders (including subfolders) into the window, pick a preset or combine rules, verify the highlighted preview, and rename in one click.

| One-click undo & history | Regex & pattern examples | Settings & 4 languages |
|---|---|---|
| ![Immediate undo bar and 50-session history](docs/screenshots/renamebox-undo.png) | ![Built-in regex and text cleanup examples](docs/screenshots/renamebox-regex.png) | ![Conflict resolution, theme, and 4-language settings](docs/screenshots/renamebox-settings.png) |

## Features

- **Real-time diff preview:** Side-by-side before/after table highlights every changed character in green before touching a single file.
- **9 built-in presets + custom rules:** Combine dates, EXIF photo capture timestamps, sequential numbering, find/replace, regex patterns, bracket cleanup, whitespace normalization, and case/extension rules—and save your own presets.
- **Folder & subfolder support:** Drop entire folders and toggle recursive subfolder inclusion with one switch.
- **Automatic conflict resolution:** Prevents accidental overwrites by auto-numbering colliding names and sanitizing Windows-illegal characters (or switch to stop/skip in Settings).
- **Persistent 50-step undo:** Undo immediately with `Ctrl+Z` or restore any of your last 50 rename sessions from local SQLite history even after closing and reopening the app.
- **Safe with cloud & external drives:** Works cleanly on USB drives, network shares, and cloud-synced folders without forcing cloud file content downloads.
- **100% offline, 4 UI languages:** No account, no telemetry, no network calls. Supports Korean, English, Japanese, and Simplified Chinese with Light & Dark themes.

## Build from source

Prerequisites: Windows 10/11, [Node.js](https://nodejs.org/) 22+, [Rust](https://rustup.rs/) (stable, Edition 2024), and WebView2 Runtime.

```powershell
npm ci
npm run check:locales
npm run typecheck
npm test
npm run test:rust
npm run build
```

To run the desktop app in development mode:

```powershell
npx tauri dev
```

## License

Copyright © 2026 shrimpdev.

Licensed under the GNU General Public License v3.0 only ([LICENSE](LICENSE)).
