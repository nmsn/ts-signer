# @ts-signer/electron

Desktop shell for ts-signer (post-v1).

- Design analysis: [`docs/superpowers/specs/2026-12-17-electron-core-extraction-design.md`](../../docs/superpowers/specs/2026-12-17-electron-core-extraction-design.md)
- UI mockup: [`design/ui.html`](./design/ui.html) — open directly in a browser; supports `?page=dashboard|groups|history|charts|settings` for deep links.

This package will depend on `@ts-signer/core` (never duplicate signing logic).
