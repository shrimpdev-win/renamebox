<div align="center">

<img src="docs/screenshots/renamebox-icon.png" width="112" alt="리네임박스 아이콘">

# 리네임박스 (RenameBox)

사진과 문서 이름을 실시간으로 미리 보며 한 번에 바꾸고, 클릭 한 번으로 안전하게 되돌리는 무료 오프라인 Windows 파일 이름 일괄 변경 도구

[![다운로드 — shrimpdev.win](https://img.shields.io/badge/%EB%8B%A4%EC%9A%B4%EB%A1%9C%EB%93%9C-shrimpdev.win-FF7A59)](https://shrimpdev.win/ko/programs/renamebox/)
[![Checks](https://github.com/shrimpdev-win/renamebox/actions/workflows/check.yml/badge.svg)](https://github.com/shrimpdev-win/renamebox/actions/workflows/check.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-blue)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.0-informational)](https://shrimpdev.win/ko/programs/renamebox/)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-lightgrey)
![Stack](https://img.shields.io/badge/stack-Tauri%202%20%C2%B7%20React%2019-24C8DB)
![Languages](https://img.shields.io/badge/UI-%ED%95%9C%EA%B5%AD%EC%96%B4%20%C2%B7%20English%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E%20%C2%B7%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-lightgrey)

**[공식 사이트 및 Windows 다운로드 (shrimpdev.win)](https://shrimpdev.win/ko/programs/renamebox/)**

[English](README.md) | **한국어**

</div>

<p align="center">
  <img src="docs/screenshots/renamebox-main.png" alt="변경 전과 후 파일 이름을 실시간 초록색 강조로 비교하는 리네임박스 메인 화면">
</p>

## 다운로드 및 설치

Windows 10·11용 공식 설치 파일은 개발새우 사이트에서 내려받을 수 있습니다.

- 한국어: https://shrimpdev.win/ko/programs/renamebox/
- English: https://shrimpdev.win/en/programs/renamebox/
- 日本語: https://shrimpdev.win/ja/programs/renamebox/
- 简体中文: https://shrimpdev.win/zh/programs/renamebox/

파일이나 폴더를 창에 끌어다 놓고 프리셋이나 규칙을 고른 뒤, 실시간 미리보기를 확인하고 버튼 한 번으로 이름을 바꿀 수 있습니다.

| 원클릭 되돌리기 · 기록 | 정규식 · 패턴 예시 | 환경설정 · 4개 언어 |
|---|---|---|
| ![실행 직후 되돌리기 버튼과 최근 50건 작업 기록](docs/screenshots/renamebox-undo.png) | ![자주 쓰는 날짜·괄호·번호 정리 패턴 예시](docs/screenshots/renamebox-regex.png) | ![겹치는 이름 자동 해결, 테마, 4개 언어 설정](docs/screenshots/renamebox-settings.png) |

## 주요 기능

- **실시간 변경 미리보기:** 바꾸기 전·후 이름을 나란히 보여 주고 달라지는 글자만 초록색으로 강조해 실수를 방지합니다.
- **기본 프리셋 9종 + 규칙 조합:** 사진 촬영일(EXIF) 자동 읽기, 일련번호, 단어 바꾸기, 정규식 패턴, 괄호·공백·대소문자·확장자 정리 규칙을 자유롭게 조합하고 나만의 프리셋으로 저장합니다.
- **폴더 및 하위 폴더 일괄 추가:** 폴더째 끌어다 놓고 하위 폴더 포함 여부를 스위치 하나로 켜고 끌 수 있습니다.
- **겹치는 이름 자동 해결:** 같은 이름이 생기거나 Windows에서 쓸 수 없는 문자가 포함되면 자동으로 번호를 붙이거나 정리해 기존 파일을 안전하게 보호합니다.
- **프로그램을 꺼도 남는 최근 50회 되돌리기:** 실행 직후 `Ctrl+Z`로 되돌릴 수 있고, 앱을 닫았다 다시 열어도 최근 50건의 작업 기록에서 원하는 시점을 복구할 수 있습니다.
- **완전 오프라인 · 4개 언어 · 밝음/어두움 테마:** 인터넷 연결 없이 PC 안에서만 동작하며 한국어·English·日本語·简体中文을 지원합니다.

## 소스에서 직접 빌드하기

필수 도구: Windows 10/11, [Node.js](https://nodejs.org/) 22+, [Rust](https://rustup.rs/) (stable, Edition 2024), WebView2 Runtime.

```powershell
npm ci
npm run check:locales
npm run typecheck
npm test
npm run test:rust
npm run build
```

개발 모드 실행:

```powershell
npx tauri dev
```

## 라이선스

Copyright © 2026 shrimpdev.

GNU General Public License v3.0 only ([LICENSE](LICENSE))에 따라 공개됩니다.
