# ts-signer

Minimal Telegram **user-account** check-in tool: log in via MTProto (MTCute), run cron-driven sign flows (send text, optionally tap inline keyboard buttons), and track whether today’s run already happened.

Inspired by the Python [tg-signer](https://github.com/nmsn/tg-signer) project, v1 is a deliberately small CLI subset with isolated account profiles and local SQLite run history.

## Requirements

- **Node.js 24+**
- **[pnpm](https://pnpm.io/) 9** (monorepo; see `packageManager` in root `package.json`)

## Monorepo layout

| Package | Role | v1 |
|---------|------|-----|
| [`packages/core`](packages/core) (`@ts-signer/core`) | Config, MTCute client, scheduler, actions, storage | Implemented |
| [`packages/cli`](packages/cli) (`@ts-signer/cli`) | CLI entry (`ts-signer` bin) | Implemented |
| [`packages/electron`](packages/electron) (`@ts-signer/electron`) | Electron desktop shell | Phase 0 shell; see [Electron design](docs/superpowers/specs/2026-12-17-electron-core-extraction-design.md) |

Design and scope: [`docs/superpowers/specs/2026-10-14-ts-signer-design.md`](docs/superpowers/specs/2026-10-14-ts-signer-design.md).

## Work directory

**Product default (personal use):** `~/.ts-signer/`
Override anytime: `ts-signer --workdir <path> …`

**Development (this repo):** keep generated data under **`./.dev-signer/`** so nothing lands in your home directory by accident. Root scripts pass `--workdir ./.dev-signer` automatically. Additional account profiles are isolated under `./.dev-signer/accounts/<profile>/`.

Typical layout:

```
<workdir>/
├── config.json          # schedule + chats + actions
├── history.sqlite       # sign runs, channel outcomes, observed replies
├── state.json           # imported once if migrating from an older version
└── session/             # MTCute session storage (sensitive)
```

Get Telegram API credentials from [my.telegram.org](https://my.telegram.org/) (or use env vars — see design doc §5.1).

For local development, copy `.env.example` to `.env` and set `TG_API_ID` and `TG_API_HASH`. The CLI and the Electron development app load `.env` from the repository root; `.env` is gitignored and existing shell variables take precedence. In the desktop app these credentials are app-level: one pair is shared by every profile, shown masked in Settings → Account, and saved to the Electron userData directory (`credentials.json`, mode `0600`) when entered in the UI. They are never copied into profile directories.

## Setup

```bash
pnpm install
pnpm build
```

## Commands (development)

From the repo root (uses `./.dev-signer`):

| Script | CLI command | Purpose |
|--------|-------------|---------|
| `pnpm signer:login` | `login` | Sign in; print recent dialogs (ids/names) for manual `chat_id` |
| `pnpm signer:logout` | `logout` | Revoke the selected profile's Telegram session |
| `pnpm ts-signer account list` | `account list` | List profiles and whether each has a local session file |
| `pnpm ts-signer account add <name>` | `account add <name>` | Create an isolated profile and sign in a new Telegram account |
| `pnpm signer:init` | `init` | Interactive wizard to create/overwrite `config.json`; choose recent chats, paste IDs in bulk, or enter them one at a time |
| `pnpm signer:run-once` | `run-once` | Run one sign round now; failed actions are reported and the round is not recorded as signed |
| `pnpm signer:run` | `run` | Long-running cron scheduler |
| `pnpm signer:history` | `history` | Show recent runs, channel outcomes, and observed replies |

The initial CLI flow is `login` → `init` → `run-once` → `run`. In `init`, you can select multiple chats from the 50 most recent dialogs, paste multiple IDs or `@usernames` separated by lines/commas/semicolons/spaces, or keep entering chats manually. Recent-chat selection and bulk input use one shared set of actions for all selected chats; manual entry retains per-chat setup. The first send-text action defaults to `签到` and can be edited. Sent-message cleanup is a shared choice of keep, 10, 30, or 60 seconds, defaulting to 10 seconds. The scheduler marks a day complete only when every configured Telegram action succeeds; a missing callback button or Telegram error is shown against its chat/action.

After each text send, the CLI observes incoming messages in that chat for up to 10 seconds and records their text, sender category (bot, human, channel, anonymous, or unknown), and whether they directly replied to the sent message. These observations also appear in `run-once` output and `history` (latest 20 runs by default; use `--limit 1–100`). This identifies who sent a message, but does not determine whether the check-in succeeded: without group-specific response rules, the result remains “sent, unconfirmed.” Messages are limited to 2,000 characters and only collected during the response window; unrelated messages in that window may be logged as time-window observations.

`history.sqlite` is local to each workdir/profile and is created with restrictive file permissions. On first use, an older `state.json` is imported as the scheduling checkpoint and left in place as a backup. Future state updates go to SQLite.

When editing an existing configuration, confirm overwrite and choose **recent Telegram dialogs** to manage chats with checkboxes. Currently configured chats start checked; uncheck one to remove it and check a new one to add it. Retained chats keep their existing actions and cleanup settings. Schedule and random delay start with their saved values.

To use another Telegram account, add a named profile. This starts the phone/code login flow and saves that account's session, config, and state separately:

```bash
pnpm ts-signer account add work
pnpm ts-signer account list
pnpm ts-signer --profile work init
pnpm ts-signer --profile work run-once
pnpm ts-signer --profile work run
pnpm ts-signer --profile work logout
```

`--profile` selects an account for that command; it does not change a persistent global active account. Use `--profile work login` to sign in again after logging out. The existing base work directory remains the `default` profile. Profiles share API credentials from `.env`/the shell when set; otherwise credentials are prompted and saved inside the profile directory. `account list` only reports whether a local session file exists; Telegram may have invalidated a session remotely.

Low-level entry (same dev workdir):

```bash
pnpm ts-signer --help
pnpm ts-signer login
```

For production, build then invoke the CLI with default or explicit workdir, e.g.:

```bash
pnpm --filter @ts-signer/cli exec node ./dist/cli.js login
# or: … --workdir ~/.ts-signer run
```

Other root scripts: `pnpm test`, `pnpm build`.

## Electron development

```bash
pnpm --filter @ts-signer/electron dev
pnpm --filter @ts-signer/electron package:mac
```

Electron uses Node.js 24 in the main process, React in the renderer, and the shared core package. The macOS arm64 packaging command creates a local app directory and runs Phase 0 startup checks. The desktop app is designed to use `~/.ts-signer` so it can share data with the CLI as core integration proceeds. The Electron package README lists its build and Phase 0 test commands.

The local `.app` is unsigned and is intended for development verification. Distribution signing and notarization are later release tasks.

Timezone for “today” checks: set `TZ` (e.g. `TZ=Asia/Shanghai`) if needed.

## Cleanup checklist (after development)

Before sharing the repo or switching to personal use, verify ([design §2.3](docs/superpowers/specs/2026-10-14-ts-signer-design.md#23-清理提醒开发结束必查)):

- [ ] Check whether `.dev-signer/` still exists in the repo (includes session data)
- [ ] If you no longer need it, delete the entire `.dev-signer/` directory
- [ ] Confirm no session files or credentials were committed to git
- [ ] For daily use, switch to `~/.ts-signer/` or pass `--workdir` explicitly

`.gitignore` already excludes `.dev-signer/`, `.ts-signer/`, and common secret paths — do not remove those entries.

## Risks and session safety

- Automating a **user** session over MTProto is a **gray area**; Telegram’s documented path is the Bot API. Use at your own risk on accounts you control.
- The same account can stay logged in on the official app and this tool (multiple sessions), but abusive or high-volume automation can still affect the account.
- Treat `session/` and API credentials like passwords: never commit them, back them up carefully, and rotate if leaked.

## Out of scope in v1 (planned later)

Not implemented in this release; see [design §10](docs/superpowers/specs/2026-10-14-ts-signer-design.md#10-后续计划不在-v1-实现):

- **Electron** desktop UI (`packages/electron` is reserved)
- **Points / reply parsing** from sign-in bot messages

Also excluded in v1: automatic success/failure interpretation of bot replies, proxy UI, automatic account switching across one config, topics, monitor/automation/WebUI, AI actions, and migration from the Python project — full list in the design doc §1.2.

## License

See repository license file when published.
