# @ts-signer/electron

Phase 0 provides the Electron main/preload/React renderer shell and verifies the actual desktop IPC bridge, SQLite history, MTCute session storage, and a local macOS arm64 app bundle.

```bash
pnpm --filter @ts-signer/electron dev
pnpm --filter @ts-signer/electron typecheck
pnpm --filter @ts-signer/electron test
pnpm --filter @ts-signer/electron package:mac
```

The UI prototype remains available at [`design/ui.html`](./design/ui.html). The local app bundle is unsigned and intended for development verification. Distribution signing and notarization remain release tasks. The Phase 0 sequence and later implementation scope are documented in [`docs/superpowers/specs/2026-12-17-electron-core-extraction-design.md`](../../docs/superpowers/specs/2026-12-17-electron-core-extraction-design.md).

The original Pearl Gray pigeon [source PNG](./src/renderer/public/app-icon.png) is the default icon and the macOS bundle icon. Settings → General lets users switch to the [dark variant](./src/renderer/public/app-icon-dark.png) for the sidebar, favicon, and running macOS Dock icon. The choice is saved in the app's local settings across profiles. The original [generation prompt](./design/app-icon.prompt.txt) is retained with the design.

See the [shadcn/ui integration and migration priorities](./design/shadcn-ui.md) for renderer component conventions.
