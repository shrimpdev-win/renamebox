# Contributing

Thanks for your interest in RenameBox.

- **Bugs and ideas:** open an issue with the app version, Windows version, and steps to reproduce.
- **Pull requests:** keep each change focused. Before opening one, run:

  ```powershell
  npm ci
  npm run check:locales
  npm run typecheck
  npm test
  npm run test:rust
  npm run build
  ```

- **UI text:** keep all four locale files (`ko`, `en`, `zh`, `ja`) in sync; `npm run check:locales` verifies message parity.

By contributing you agree that your contribution is licensed under GPL-3.0-only.
