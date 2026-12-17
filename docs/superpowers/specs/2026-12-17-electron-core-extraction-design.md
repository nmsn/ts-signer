# Electron 化与 core 抽取设计分析

日期：2026-12-17  
状态：分析 / 提案（未实施）  
关联：[`2026-10-14-ts-signer-design.md`](./2026-10-14-ts-signer-design.md)、[`2026-11-17-sqlite-sign-history-design.md`](./2026-11-17-sqlite-sign-history-design.md)

## 0. 结论摘要

- CLI 的 v1 主循环已经完成且可运行：登录、配置向导、cron 调度、发文本 / 点按钮、SQLite 历史、回复观测。当前 `pnpm test` 为 45 个 core 单测 + 2 个 CLI 单测全绿，`pnpm build` 通过，工作区干净。
- 未完成的是**产品层**：回复确认与积分解析、图表统计、持久日志、多账号管理、可取消的运行时、GUI 可用的登录流与配置编辑。
- `core` 已经是「领域内核」，但还不是「无头应用服务」：账号管理、登录流、运行时编排、日志、统计查询仍有一部分留在 CLI，或完全缺失。
- 建议新增 `packages/shared`（纯 DTO + zod + IPC 契约），把 `core` 变成 headless application layer，CLI 与 Electron 都作为薄适配层；**不要**把 Electron 逻辑写进 CLI，也不要复制签到逻辑到 Electron。
- Electron 首版聚焦：账号管理、群组管理（虚拟滚动 / 搜索 / 批量操作）、调度控制、实时运行日志、历史与折线图。多账号并行、自动更新放后续。

## 1. 当前 CLI 阶段评估

### 1.1 现状证据

| 项 | 现状 |
|---|---|
| 分支 / 提交 | `main`，最新 `03fb2d4 feat: add SQLite sign history and reply logging` |
| 工作区 | `git status` 干净，无未提交改动 |
| 构建 | `pnpm build` 通过 |
| 测试 | core 9 个文件 45 个用例通过；CLI 1 个文件 2 个用例通过 |
| 代码量 | core `src` 约 2,185 行、测试约 870 行；CLI `src` 约 933 行、测试约 95 行 |
| 本地数据 | `.dev-signer/` 有 `config.json`、`state.json`、`session/`，没有 `history.sqlite` |

最后一条说明：SQLite 历史是最近一次提交才加入的，开发目录里尚未实际跑过一轮带历史的签到；同时 `SqliteSignRecordStore` 目前没有任何单测（`store.test.ts` 只测了旧 JSON adapter）。

### 1.2 已实现能力矩阵

| 能力 | 实现 | 位置 | 状态 |
|---|---|---|---|
| 账号 profile | base workdir + `accounts/<name>` | `core/paths.ts`、CLI `account` | 完成 |
| 凭据 | env / `.env` / `credentials.json`（0600） | `core/credentials.ts`、CLI | 完成 |
| 登录 | MTCute + readline 交互 | `core/client.ts`、CLI `login` | 完成，但绑定终端 |
| 对话列表 | 最近对话 id/name/type | `core/client.ts` | 完成，但每次新建并销毁 client |
| 配置 | zod schema、时间/cron 解析、load/save | `core/config.ts` | 完成 |
| 初始化向导 | recent / batch / manual 三种选群方式 | `cli/wizard.ts` | 完成 |
| 签到执行 | `send_text` + `click_keyboard_by_text` | `core/signer.ts` | 完成 |
| 调度 | cron + 随机延迟 + 日检查点 | `core/schedule.ts`、`core/scheduler.ts` | 完成 |
| 历史存储 | SQLite schema v1 | `core/store.ts` | 完成，但无测试 |
| 回复观测 | 10 秒窗口、sender 分类、direct/time_window | `core/signer.ts`、`core/client.ts` | 完成 |
| 历史展示 | 最近 20 / 最多 100 轮 | CLI `history` | 完成，但无过滤 |
| 优雅退出 | SIGINT/SIGTERM | CLI `run` | 完成 |

### 1.3 未完成 / 缺口（按影响排序）

**P0：阻塞 Electron 或产品闭环**

1. **回复确认与积分解析缺失**：`confirmation_status` 永远是 `unverified`，无法展示「签到成功 / 失败」和积分；折线图没有可用的数据维度。
2. **运行时不可复用、不可观测**：`run` 的 client 生命周期、store、scheduler、sleep/wake、signal 全部写在 `packages/cli/src/cli.ts`；`signOnce` 只返回最终结果，没有进度事件、没有取消、没有结构化日志。
3. **登录流绑定终端**：`@mtcute/node` 的 `client.start()` 在未传回调时默认用 readline 询问手机号 / 验证码 / 2FA，Electron 渲染进程无法使用。
4. **账号管理不完整**：只有 `account add/list/logout`，没有删除、重命名、session 有效性校验；`account list` 只判断 session 文件是否存在。
5. **历史查询能力不足**：只有 `listRuns(limit)`，没有日期 / 群组 / 状态过滤、没有分页、没有统计聚合，无法直接支撑折线图。

**P1：体验与可维护性**

6. **没有持久日志**：`run` 只打印控制台，失败后无法回看每轮日志；这正是「CLI 看日志麻烦」的根因之一。
7. **没有 per-action 历史**：数据库只保存 chat 级错误摘要，无法定位具体哪个 action 失败；SQLite 设计文档也把 `sign_run_actions` 列为后续项。
8. **调度 UX 缺失**：没有 `status` / next-run / pause / resume / dry-run / 时区设置；`runScheduler` 在 tick 失败后固定 30 秒重试，GUI 的「下次运行时间」会不稳定。
9. **配置编辑受限**：recent / batch 模式只能给所有新群应用同一组 actions；没有按群启用 / 停用；没有单群编辑；`saveConfig` 是直接覆盖写，不是原子写。
10. **对话发现受限**：没有搜索、类型过滤、头像；`loginAndListDialogs` 每次都建立并销毁 client。
11. **测试缺口**：SQLite store 0 测试、config load/save 测试缺失、CLI 命令无测试、没有 E2E。

**P2：v1 明确不做，但 Electron 需要决策**

12. 代理、话题、AI 动作、多账号并行、自动更新、托盘、打包签名。

### 1.4 判断

CLI 不是「写了一半」，而是 **v1 领域闭环已完成，产品层尚未开始**。这正好适合在引入 Electron 之前做一次 core 抽取，而不是把 Electron 逻辑继续堆在 CLI，或者把签到逻辑复制到 Electron。

## 2. 目标架构

### 2.1 分层与边界

```
┌─────────────┐   ┌──────────────────┐
│  CLI (citty)│   │ Electron Renderer │   ← UI 适配层（薄）
└──────┬──────┘   └─────────┬──────────┘
       │                    │ typed IPC / zod
       │              ┌─────▼──────────┐
       │              │ Electron Main   │   ← 进程生命周期、托盘、IPC、原生模块
       │              └─────┬──────────┘
       └──────────┬─────────┘
                  │
         ┌────────▼─────────┐
         │ @ts-signer/core  │   ← 领域 + 无头应用服务（Node only）
         └────────┬─────────┘
                  │
         ┌────────▼─────────┐
         │ @ts-signer/shared│   ← DTO + zod + IPC 契约（环境无关）
         └──────────────────┘
```

边界规则：

- `core` 不 import `@clack/*`、`citty`、`electron`；不直接写 `console`（通过 logger 注入）。当前 core 只有两处 `console`（`store.ts` 的 legacy 导入警告、`scheduler.ts` 的 tick 错误），需要改成注入。
- renderer 只 import `shared`，**绝不** import `core`。`core` 依赖 `@mtcute/node` 和 `better-sqlite3`，无法进入浏览器 bundle。
- main 是唯一能接触 session、credentials、Telegram client、SQLite 的地方。
- 所有 IPC 边界用 `shared` 的 zod schema 校验。

### 2.2 包职责

| 包 | 职责 | 依赖 |
|---|---|---|
| `shared` | DTO、zod schema、IPC channel 常量、契约版本 | 无（纯 TS） |
| `core` | 领域模型、配置、存储、Telegram、运行时、统计 | `shared` + Node 原生 |
| `cli` | 命令、向导、终端输出、readline auth | `core` + citty/clack |
| `electron` | main / preload / renderer、托盘、打包 | `core` + `shared` + electron |

### 2.3 为什么需要 `shared`

如果 DTO 和 zod schema 放在 `core`：

- renderer 只 `import type` 可以被擦除，但 zod schema 是运行时值，必须真实打包；
- 一旦 renderer 从 `core` import 任何运行时值，Vite 会尝试打包 `@mtcute/node` / `better-sqlite3`，直接失败；
- IPC 的入参校验需要 main 和 renderer 使用同一份 schema，放在 `shared` 最自然。

`shared` 保持零 Node 依赖，只放纯类型、zod、常量。`core` 和 `electron` 都依赖它，renderer 也只依赖它。

### 2.4 数据存放与清理

#### 2.4.1 三类数据，三个位置

| 类别 | 位置 | 能否删除 | 说明 |
|---|---|---|---|
| 业务数据（workdir） | 默认 `~/.ts-signer/`，可在设置中更改 | 只能由用户显式清空 | config、history、session、credentials、多账号 profile |
| 应用状态 | Electron `userData`（macOS `~/Library/Application Support/ts-signer`） | 可随时删除，不备份 | 窗口位置、主题、上次页面、日志环形缓冲、更新缓存 |
| 程序本体 | `process.resourcesPath`（asar 内） | 只读 | 不写入任何数据 |

决策：**默认 workdir 保持 `~/.ts-signer`，与 CLI 完全一致**，不做迁移。理由：零迁移成本、CLI 与 Electron 共用同一份数据、路径可预期、可用 CLI 直接排查。

用户在设置里选择的 workdir 路径写入 Electron 的 `settings.json`（位于 `userData`），**不写进 workdir 自身**，避免配置自己引用自己。

禁止写入应用安装目录：打包后 `app.asar` 只读，签名 / 公证的 app 也不能在运行时改写自己的 bundle。

#### 2.4.2 目录树

```
~/.ts-signer/                        ← workdir（业务数据，可备份、可迁移）
├── config.json                      # 调度 + 群组 + 动作 + 确认规则
├── history.sqlite                   # 签到历史 + 调度检查点（0600）
├── history.sqlite-journal           # 临时 side 文件，正常关闭后不残留
├── state.json                       # 旧版遗留，仅作迁移备份
├── credentials.json                 # apiId/apiHash（0600，可选）
├── session/                         # MTCute 会话（0700）
│   └── telegram.session             # 登录凭证，敏感
├── workdir.lock                     # 新增：防 CLI 与 Electron 同时调度
└── accounts/<profile>/              # 多账号，各自一套上述文件
```

#### 2.4.3 `history.sqlite` 存什么

schema `user_version = 1`，四张表，全部为本地单文件、无网络：

| 表 | 内容 |
|---|---|
| `sign_state` | 单行调度检查点：`last_signed_date`、`last_signed_at` |
| `sign_runs` | 轮次：id、开始 / 结束时间、触发方式、执行状态 |
| `sign_run_chats` | 每轮每群：chat_id、名称、序号、耗时、动作状态、确认状态、错误摘要 |
| `sign_run_replies` | 发送后 10 秒窗口内观察到的消息：发送者类别、是否直接回复、文本（截断 2000 字） |

明确不存：签到发送的文本、按钮 callback 数据、API 凭据、Telegram session。

`session/telegram.session` 虽然也是 SQLite 文件，但它是 MTCute 的**登录凭证**，与历史无关：删它会掉登录，删 `history.sqlite` 只丢历史。

#### 2.4.4 删除行为

- **不随应用卸载删除**：workdir 在应用之外，删除 / 重装 Electron 不影响 `~/.ts-signer/`。
- 只在两种情况消失：设置页「清空历史」、或用户手动删文件。
- 首版无自动清理，数据只增不减；按当前量级文件很小。

#### 2.4.5 两个必须分开的操作

调度检查点和历史在同一个文件里，所以「清空历史」不能顺手把检查点也删了，否则调度器会认为今天还没签而再跑一轮。

| 操作 | `sign_runs` | `sign_run_chats` | `sign_run_replies` | `sign_state` | config / session |
|---|---|---|---|---|---|
| 清空历史 | 删除 | 级联删除 | 级联删除 | **保留** | 保留 |
| 重置调度检查点 | 保留 | 保留 | 保留 | **清空为 NULL** | 保留 |
| 删除账号 profile | 随目录删除 | 随目录删除 | 随目录删除 | 随目录删除 | 随目录删除 |
| 卸载应用 | 不变 | 不变 | 不变 | 不变 | 不变 |

行为差异：

- **清空历史**后：历史 / 图表为空，但今天不会重跑，因为检查点还在。
- **重置调度检查点**后：`last_signed_date` 为 `NULL`，`needSign()` 立即返回 `true`，下一个 tick 就会再跑一轮（当天可能重复签到）。因此必须二次确认，并在文案里说明「今日可能再次执行」。
- 级联依赖 `PRAGMA foreign_keys = ON`（当前实现已开启）；清空后可选 `VACUUM` 回收空间。

需要的 core API（当前未实现，Electron 设置页依赖它）：

```ts
interface SignHistoryStore {
  // 只清历史，保留调度检查点
  clearHistory(options?: { before?: Date }): void;
  // 只重置检查点，保留历史
  resetCheckpoint(): void;
}
```

#### 2.4.6 保留策略与备份

- v1 不做自动清理；后续可加 `retention_days` 设置，按 `started_at` 删除旧轮次。
- 备份 / 迁移：整目录拷贝即可；`history.sqlite` 可直接用 `sqlite3` 打开，也可导出 CSV。
- 敏感数据只有 `session/` 与 `credentials.json`；分享排查信息时只提供 `history.sqlite` 的导出，不要打包整个 workdir。

## 3. 从 CLI 提取到 core 的清单

### 3.0 总表

| 优先级 | 能力 | 当前位置 | 目标 |
|---|---|---|---|
| P0 | 运行时服务 + 事件 | `cli/src/cli.ts`（`run` / `run-once`） | `core/runtime.ts` |
| P0 | 登录 / 鉴权流 | `core/client.ts`（readline 默认） | `core/auth.ts` 回调式 |
| P0 | 账号档案管理 | `cli/src/cli.ts`（`account`） | `core/accounts.ts` |
| P0 | 历史查询 / 统计 | `core/store.ts`（仅 `listRuns`） | `core/history.ts` + schema v2 |
| P0 | 回复确认 / 积分 | 无 | `core/confirmation.ts` |
| P1 | 配置编辑辅助 | `cli/src/wizard.ts` | `core/config-edit.ts` |
| P1 | 日志 | `console` + CLI 打印 | `core/logger.ts` |
| P1 | 取消 / 并发 | 无 | `core/runtime.ts` |
| P1 | 时区 | 依赖 `TZ` | config v2 + `core/schedule.ts` |
| P1 | 对话发现 | `loginAndListDialogs` | `core/dialogs.ts` |
| — | 命令解析 / 向导 / 终端输出 | `cli` | 保留在 CLI |

### 3.1 P0：运行时服务（最大收益）

当前 `run` 命令把 client 启停、store 打开关闭、scheduler、sleep/wake、信号处理全部写在一起；`run-once` 又重复了一遍 client/store 生命周期。Electron 需要同样的编排，但生命周期由窗口 / 托盘 / IPC 驱动。

建议新增 `core/runtime.ts`：

```ts
export type SignEvent =
  | { type: "run_started"; runId: number; trigger: SignRunTrigger; startedAt: Date; chatCount: number }
  | { type: "chat_started"; runId: number; position: number; chatId: string; chatName: string | null }
  | { type: "action_started"; runId: number; position: number; actionIndex: number; action: SignAction }
  | {
      type: "action_finished";
      runId: number;
      position: number;
      actionIndex: number;
      action: SignAction;
      success: boolean;
      error?: string;
      durationMs: number;
    }
  | { type: "chat_finished"; runId: number; result: SignChatResult }
  | { type: "run_finished"; runId: number; result: SignRunResult }
  | { type: "log"; level: "debug" | "info" | "warn" | "error"; message: string; meta?: Record<string, unknown> }
  | { type: "error"; code: string; message: string; fatal: boolean };

export interface SignerRuntimeOptions {
  workdir: string;
  config: SignerConfig;
  store: SignHistoryStore;
  clientFactory?: (workdir: string) => TelegramClientLike;
  bridgeFactory?: (client: TelegramClientLike) => TelegramBridge;
  logger?: SignerLogger;
  getNow?: () => Date;
  random?: () => number;
  signal?: AbortSignal;
  onEvent?: (event: SignEvent) => void;
}

export class SignerRuntime {
  startScheduler(): Promise<void>;
  stopScheduler(): Promise<void>;
  runOnce(options?: { force?: boolean; trigger?: SignRunTrigger }): Promise<SignRunResult>;
  getStatus(): RuntimeStatus;
  reloadConfig(config: SignerConfig): Promise<void>;
  close(): Promise<void>;
}

export type RuntimeStatus = {
  phase: "idle" | "scheduled" | "running" | "stopping";
  runningRunId: number | null;
  nextRunAt: Date | null;
  lastRun: RunSummary | null;
  todaySigned: boolean;
  activeProfile: string;
};
```

要点：

- `signOnce` 增加可选 `signal` 与 `onEvent`，保留现有返回值，CLI 无需改动调用方式。
- runtime 内部用 `AsyncMutex` 串行化 scheduler tick 与手动 `runOnce`，避免 GUI 连点导致并发签到。
- `runScheduler` 已是通用循环，runtime 负责包一层可中断的 sleep，并在每次 tick 后重新计算 `nextRunAt`。
- tick 失败后不要固定 30 秒盲等；记录错误事件，重新计算下一次运行时间，或按退避策略重试，保证 GUI 的「下次运行」可信。
- `reloadConfig` 在运行中只标记 pending，等当前 run 结束后重启 scheduler。

### 3.2 P0：登录 / 鉴权流

当前 `loginAndListDialogs(workdir, limit)` 每次创建 client、调用 `start()`、遍历 dialogs、销毁。`start()` 未传回调时，`@mtcute/node` 会用 readline 询问 `phone >`、`code >`、`2fa password >`，GUI 无法使用。

建议拆成三层：

```ts
export type AuthCallbacks = {
  phone?: () => Promise<string>;
  code?: () => Promise<string>;
  password?: () => Promise<string>;
  qrCode?: (url: string, expiresAt: Date) => void;
  onCodeSent?: (info: { type: string; timeout?: number }) => void;
  onInvalidCode?: (kind: "code" | "password") => void;
};

export async function startTelegramClient(
  client: TelegramClient,
  auth?: AuthCallbacks,
): Promise<SelfUser>;

export function listDialogs(
  client: TelegramClient,
  options?: { limit?: number; search?: string },
): DialogSummary[];

export async function withTelegramClient<T>(
  workdir: string,
  fn: (client: TelegramClient) => Promise<T>,
): Promise<T>;

export async function checkSession(workdir: string): Promise<{
  valid: boolean;
  user?: SelfUser;
  error?: string;
}>;
```

`AuthCallbacks` 与 MTCute `start()` 的 `phone` / `code` / `password` / `qrCodeHandler` / `codeSentCallback` / `invalidCodeCallback` 一一对应：

- CLI 传入 readline 实现（或继续用默认行为）；
- Electron 传入 IPC 实现：main 发 `auth:prompt`，renderer 调 `auth:submit` 回填；
- `loginAndListDialogs` 保留为 CLI 的便捷封装，内部调用 `withTelegramClient` + `startTelegramClient` + `listDialogs`。

`checkSession` 用 `client.getMe()` 判断 session 是否仍然有效，用于账号列表显示「已登录 / 需重新登录」，而不是只看文件是否存在。

### 3.3 P0：账号 / 档案管理

当前逻辑散落在 `cli.ts` 的 `accountList`、`accountAdd`、`logout`，以及若干 `fs.existsSync`。

建议新增 `core/accounts.ts`：

```ts
export type AccountProfile = {
  name: string;
  workdir: string;
  isDefault: boolean;
  hasSession: boolean;
  hasConfig: boolean;
  hasCredentials: boolean;
  lastRunAt: string | null;
};

export function listAccountProfiles(baseWorkdir: string): AccountProfile[];
export function createAccountProfile(baseWorkdir: string, name: string): AccountProfile;
export async function removeAccountProfile(
  baseWorkdir: string,
  name: string,
  options?: { deleteData?: boolean },
): Promise<void>;
export async function logoutAccount(workdir: string): Promise<boolean>;
export function hasSession(workdir: string): boolean;
```

注意：

- `remove` 拒绝删除 `default`，并在 scheduler 运行时拒绝；
- `logout` 调 `client.logOut()` 后销毁 client，返回是否真的存在 session；
- 删除账号是否同时删除 session / config / history 需要显式选项，默认保留数据更安全；
- `listAccountProfiles` 只做文件系统检查，`lastRunAt` 可从 SQLite 读取，避免每次列表都连 Telegram。

### 3.4 P0：历史查询与图表统计

当前只有 `listRuns(limit: number): SignHistoryRun[]`，且 limit 最大 100。Electron 的折线图、筛选、分页都需要更丰富的查询。

建议扩展 `SignHistoryStore`（或新增 `core/history.ts` 查询层）：

```ts
export type RunFilter = {
  limit?: number; // 默认 50，最大 500
  offset?: number;
  chatId?: string;
  from?: Date;
  to?: Date;
  status?: SignExecutionStatus;
  trigger?: SignRunTrigger;
};

listRuns(filter?: RunFilter): { runs: SignHistoryRun[]; total: number };
getRun(runId: number): SignHistoryRunDetail | null;
getDailyStats(options?: {
  from?: Date;
  to?: Date;
  chatId?: string;
  timezone?: string;
}): DailyStat[];
getChatStats(options?: { chatId?: string }): ChatStat[];
getChatTimeline(chatId: string, limit?: number): ChatTimelinePoint[];
exportRunsCsv(filter?: RunFilter): string;
```

DTO 建议：

```ts
type DailyStat = {
  date: string;
  total: number;
  success: number;
  partial: number;
  failed: number;
  confirmed: number;
  points: number;
};

type ChatStat = {
  chatId: string;
  chatName: string | null;
  total: number;
  success: number;
  failed: number;
  successRate: number;
  currentStreak: number;
  lastSuccessAt: string | null;
  points: number;
};

type ChatTimelinePoint = {
  runId: number;
  at: string;
  status: SignExecutionStatus;
  confirmation: ConfirmationStatus;
  points: number | null;
};
```

实现要点：

- 时间戳在 SQLite 里是 UTC ISO；按天聚合必须使用 profile 的时区，否则跨时区会出现「昨天 / 今天」错位。
- 数据量不大时，过滤和分页用 SQL，聚合在 core 的 JS 里做，便于统一时区与「部分成功」语义。
- 为按群查询加索引：`sign_run_chats(chat_id, started_at)`。
- schema v2 增加 `sign_run_actions` 与 `points` 字段，历史详情才能展示每个动作的结果。

### 3.5 P0：回复确认与积分解析（产品闭环）

这是「CLI 功能没有完成」里最关键的一块，也是折线图的数据来源。目前 `confirmation_status` 固定为 `unverified`，`signer.ts` 只记录回复文本，不做判断。

建议 config v2：

```json
{
  "version": 2,
  "sign_at": "0 8 * * *",
  "random_seconds": 60,
  "sign_interval": 1,
  "timezone": "Asia/Shanghai",
  "chats": [
    {
      "chat_id": -1001234567890,
      "name": "示例群",
      "enabled": true,
      "delete_after": null,
      "action_interval": 1,
      "actions": [{ "type": "send_text", "text": "签到" }],
      "expect": {
        "sender": "bot",
        "success_keywords": ["签到成功", "已签到"],
        "failure_keywords": ["签到失败", "请先关注"],
        "points": { "pattern": "获得\\s*(\\d+)\\s*积分", "group": 1 }
      }
    }
  ]
}
```

建议 core：

```ts
export type ConfirmationStatus = "unverified" | "confirmed" | "rejected" | "timeout";

export type Expectation = {
  sender?: SignReplySenderType;
  successKeywords?: string[];
  failureKeywords?: string[];
  points?: { pattern: string; group?: number };
};

export function evaluateReplies(
  replies: SignReply[],
  expectation?: Expectation,
): {
  confirmation: ConfirmationStatus;
  points: number | null;
  matchedMessageId?: number;
};
```

判定规则建议：

1. 没有 `expect` → `unverified`（保持现有行为）。
2. 有规则但没有任何回复 → `timeout`。
3. 有回复，先匹配失败关键词 → `rejected`（失败优先，避免「签到失败，但包含成功字样」被误判）。
4. 再匹配成功关键词 → `confirmed`。
5. 有回复但都不匹配 → `unverified`。
6. 优先看 `direct_reply`，其次 `time_window`。
7. `points` 从命中的回复（或任意回复）里按正则提取，解析失败为 `null`。

落地改动：

- `SignChatResult` 增加 `confirmationStatus`、`points`；
- `signOnce` 在收完回复后调用 `evaluateReplies`；
- `sign_run_chats` 增加 `points INTEGER`，`confirmation_status` 已有列直接写入；
- SQLite schema 升到 v2，迁移时旧行保持 `unverified` / `points = NULL`；
- CLI `history` 显示确认状态与积分；Electron 用它画图。

### 3.6 P1：配置编辑辅助（向导与 GUI 共用）

`wizard.ts` 里的 `parseChatId`、`parseChatTargets`、`selectRecentChats` 的合并逻辑，本质是领域规则，不是终端 UI。Electron 的「从最近对话选群」也需要同样逻辑。

建议提取到 `core/config-edit.ts`：

```ts
export function parseChatTarget(value: string): number | string;
export function parseChatTargets(input: string): ChatTarget[];
export function normalizeChatKey(chatId: number | string): string;
export function mergeChatSelection(options: {
  existing: SignChat[];
  selected: ChatTarget[];
  createChat: (target: ChatTarget) => SignChat;
}): SignChat[];
export function createDefaultChat(
  target: ChatTarget,
  options?: { actions?: SignAction[]; deleteAfter?: number | null },
): SignChat;
```

另外建议：

- `SignChat` 增加 `enabled?: boolean`（默认 `true`），`signOnce` 跳过停用的群；Electron 才能提供「临时停用某个群」而不删除配置。
- `saveConfig` 改为「写临时文件 + rename」的原子写，避免 Electron 保存时崩溃留下半个 JSON。
- config v1 → v2 在 `loadConfig` 内自动迁移：补 `timezone`、`enabled`，保留原有字段；保存时写 v2。

### 3.7 P1：日志与可观测性

当前 core 有两处 `console`，CLI 的输出逻辑在 `printSignResult` / `printHistory`。Electron 需要的是结构化事件流，而不是解析 stdout。

建议：

```ts
export interface SignerLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}
```

- runtime 通过 `onEvent` 发 `log` 事件；CLI 用 console logger，Electron 用 ring buffer + IPC 推送。
- 首版 Electron 可只保留最近 500 条内存日志 + 最近 N 轮的持久化；后续再加 `run_logs` 表。
- core 错误使用稳定的 error code（如 `AUTH_REQUIRED`、`CONFIG_INVALID`、`SESSION_INVALID`、`FLOOD_WAIT`、`BUTTON_TIMEOUT`、`NETWORK`），CLI 打印英文，Electron 按 code 做中文文案，避免 UI 依赖英文错误字符串。

### 3.8 P1：取消、超时、并发

- `signOnce({ signal })`：在 chat / action 之间检查 `signal`，中断 sleep、`watchIncoming`、`waitForIncoming`；返回 `aborted` 状态。
- runtime 用 `AsyncMutex` 保证 scheduler tick 与手动 run 不重叠；运行中再次点击返回 `RUN_IN_PROGRESS`。
- `SignChatResult` / `SignActionResult` 增加 `startedAt`、`finishedAt`、`durationMs`，历史详情和进度条都需要。
- 可选整轮超时（例如 30 分钟），避免某个群卡死后整个 scheduler 永远不结束。

### 3.9 P1：时区

当前「今天」依赖 `TZ` 环境变量和系统本地时区。Electron 作为 GUI 应用，用户不会设置 `TZ`，必须在配置里显式提供时区。

建议：

- config v2 增加 `timezone?: string`（IANA，如 `Asia/Shanghai`），默认系统时区；
- `needSign` 的日期 key、`computeNextRun` 的 Croner 实例、统计聚合都使用同一个时区；
- 优先级：`config.timezone` > `TZ` > 系统时区，并在 README 说明；
- Croner 10 支持 `timezone` 选项，改动成本低。

### 3.10 P1：对话发现

当前 `loginAndListDialogs` 每次建连 / 销毁，且只返回 id/name/type。Electron 需要可复用、可搜索的对话列表。

建议：

```ts
export type DialogSummary = {
  id: number;
  name: string;
  type: "user" | "bot" | "group" | "supergroup" | "channel";
  username?: string;
};

export function listDialogs(
  client: TelegramClient,
  options?: { limit?: number; search?: string; types?: DialogSummary["type"][] },
): DialogSummary[];

export async function resolveChat(
  client: TelegramClient,
  idOrUsername: number | string,
): Promise<DialogSummary>;
```

- `withTelegramClient` 复用已有连接，避免每次选群都重新登录；
- 搜索先做客户端过滤（对话数通常几百以内），后续需要再加分页；
- 头像可选，首版用首字母 / 类型图标即可，避免引入文件缓存复杂度。

### 3.11 保留在 CLI 的内容

- citty 命令定义、参数解析、退出码；
- `@clack/prompts` 向导与凭据输入；
- 终端表格 / 文本格式化（`printSignResult`、`printHistory`）；
- SIGINT / SIGTERM 处理；
- readline 版 `AuthCallbacks`；
- `.env` 加载（`process.loadEnvFile()`）。

CLI 推荐保留，不要删除：它是无头环境、调试、打包前验证的最佳工具；抽取 core 后 CLI 只剩薄适配，维护成本很低。

## 4. Electron 功能设计

高保真静态稿：[`packages/electron/design/ui.html`](../../../packages/electron/design/ui.html)（浏览器直接打开；`?page=dashboard|groups|history|charts|settings` 深链接）。

### 4.1 技术栈

结合本机已有项目（`page-dock`：Electron 45 + React 19 + better-sqlite3 + electron-builder；`agent-echo`：electron-vite），建议：

| 层 | 选型 | 说明 |
|---|---|---|
| 壳 | Electron 45.6（本机验证） | 内置 Node 24.23 / ABI 150，与 core `engines >=24` 匹配 |
| 构建 | electron-vite | main / preload / renderer 三端一套配置，HMR 方便 |
| UI | React 19 + TypeScript | 与 `page-dock` / `agent-echo` 一致 |
| 状态 | TanStack Query + 轻量 event store | IPC 查询用 Query，事件流用订阅 |
| 样式 | Tailwind + shadcn/ui | 表格、抽屉、表单组件齐全 |
| 图表 | ECharts | 折线图、热力图、按群筛选都成熟 |
| 列表 | `@tanstack/react-virtual` | 群组很多时必须虚拟滚动 |
| 原生 | `better-sqlite3` 13.x + `@electron/rebuild` | `page-dock` 已验证这条路径 |
| 打包 | electron-builder | `asarUnpack: "**/*.node"`，mac 先出 zip/dmg |

### 4.2 信息架构（页面）

1. **账号 Accounts**
   - profile 列表（默认 + 命名）、登录状态、最近运行、快捷切换；
   - 添加账号：手机号 → 验证码 → 2FA；可选 QR；
   - 登出 / 删除 / 重命名；凭据状态（env / file / missing）。
2. **仪表盘 Dashboard**
   - 当前账号、调度状态、下次运行、今日状态、上次运行摘要；
   - 启动 / 停止调度、立即运行；
   - 最近运行动态（事件流）。
3. **群组 Chats**
   - 虚拟滚动列表（很多群），搜索（名称 / ID / @username），筛选（全部 / 启用 / 失败 / 未确认）；
   - 从最近对话批量添加、按 ID / @username 添加；
   - 每群抽屉：名称、启用、动作列表、删除延时、动作间隔、确认规则 / 积分规则；
   - 批量操作：启用 / 停用、应用共享动作、删除。
4. **计划 Schedule**
   - 时间 / cron、随机延迟、群间隔、时区、下次运行预览、启动即检查。
5. **历史 History**
   - 运行列表（日期范围 / 群组 / 状态 / 触发方式筛选，分页）；
   - 运行详情：每群结果、每动作结果、错误、观察到的回复、确认状态、积分；
   - 导出 CSV / JSON。
6. **统计 Charts**
   - 折线图：每日成功 / 部分 / 失败次数（可按群筛选）；
   - 折线图：积分趋势（按群）；
   - 成功率趋势、连续签到天数、热力图。
7. **设置 Settings**
   - workdir 选择、主题、语言、通知、开机启动、托盘行为。
8. **托盘 / 后台**
   - 关闭到托盘、单实例、失败系统通知、快速运行一次。

### 4.3 面向「群组很多」的交互设计

这是 Electron 相对 CLI 的核心价值，建议优先做：

- **虚拟滚动表格**：一行一个群，列包括名称、今日状态、上次结果、积分、启用开关、上次运行时间、动作数；几百个群也不卡。
- **搜索与筛选**：名称 / ID / @username 搜索；「只看失败」「只看未确认」「只看停用」一键过滤；按上次结果排序。
- **批量操作**：全选失败项 → 立即重跑；批量启停；批量应用共享动作；批量删除。
- **状态矩阵**：仪表盘用颜色块 / 小卡片展示今日各群状态，一眼看出哪些群没跑、哪些失败、哪些未确认。
- **详情抽屉**：点击群打开右侧抽屉，展示该群配置、最近 N 次结果、回复摘要、积分趋势；不离开列表。
- **键盘操作**：上下选择、空格启停、回车打开详情、`/` 聚焦搜索。
- **运行中进度**：显示当前第 N / M 个群、当前动作、已耗时、预计剩余；可取消。
- **失败重跑**：按群或按轮次重跑，不必整轮重跑（需要 runtime 支持 `runOnce({ chatIds })`，可作为 P1）。

### 4.4 关键流程

**登录**

1. Renderer 调 `accounts:create` / `auth:start(profile)`；
2. Main 创建 client，调用 `client.start({ phone: () => prompt("phone"), code: ..., password: ... })`；
3. Main 发 `auth:prompt { requestId, kind }`，renderer 展示表单，用户提交后调 `auth:submit(requestId, value)`；
4. 成功后 main 调 `getMe()` + `listDialogs()`，renderer 进入仪表盘；
5. 验证码错误时 `invalidCodeCallback` 触发重新提示；支持取消（`AbortSignal`）。

**添加群组**

1. Renderer 调 `dialogs:list({ search })`，main 复用当前 client；
2. 用户多选，renderer 用 core 的 `createDefaultChat` / `mergeChatSelection` 构造配置；
3. 调 `config:update`，main 用 zod 校验并原子保存；
4. runtime `reloadConfig`，scheduler 重启并刷新下次运行时间。

**运行**

1. Renderer 调 `runs:once` 或 `scheduler:start`；
2. Main runtime 发事件，renderer 实时更新进度和日志；
3. 结束后刷新历史与图表。

### 4.5 IPC 契约

参考 `page-dock` 的白名单 preload 模式，但用 `shared` 的 zod 做入参校验：

```
app:getInfo / app:getSettings / app:updateSettings / app:selectWorkdir
accounts:list / accounts:create / accounts:remove / accounts:switch / accounts:logout
auth:start / auth:submit / auth:cancel / auth:prompt(event) / auth:qr(event) / auth:status(event)
dialogs:list / dialogs:resolve
config:get / config:update / config:validate
scheduler:start / scheduler:stop / scheduler:status / scheduler:events(event)
runs:list / runs:get / runs:once / runs:cancel / runs:export
stats:daily / stats:chats / stats:timeline
```

约定：

- 每个 `invoke` 的参数在 main 用 zod 校验，失败返回结构化错误；
- 事件 payload 在 `shared` 定义类型，renderer 边界可选校验；
- 不把 MTCute 对象、session、credentials 直接传给 renderer，只传 DTO；
- 日期统一 ISO 字符串，chat id 统一字符串。

### 4.6 主进程 / 渲染进程职责

**Main**

- 每个 active profile 恰好一个 Telegram client；切换账号时销毁旧 client；
- scheduler 在 main 运行，暴露 status / events；
- 持有 SQLite store（每个 profile 一个连接）；
- 交互式登录的 prompt bridge；
- 单实例锁、托盘、通知、开机启动；
- 原生模块加载与重建；
- workdir 选择与权限。

**Renderer**

- 只做 UI，不使用 Node API，不 import core；
- TanStack Query 负责 IPC 查询，事件订阅负责流式更新；
- 虚拟列表、ECharts、表单校验；
- 所有写操作先在前端用 shared zod 校验，再提交 main 二次校验。

### 4.7 DTO

建议在 `shared` 定义：

```ts
AccountProfileDto
DialogDto
ConfigDto
ChatConfigDto
ActionDto
RunSummaryDto
RunDetailDto
ChatRunDto
ActionRunDto
ReplyDto
DailyStatDto
ChatStatDto
TimelinePointDto
RuntimeStatusDto
SignEventDto
```

注意：

- Telegram 的 chat id 可能超出 JS 安全整数，统一用字符串；
- 日期用 ISO 字符串，renderer 用 date-fns / dayjs 格式化；
- 错误用 `{ code, message, details? }`，不要只传字符串。

### 4.8 安全

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；
- preload 只暴露白名单函数（参考 `page-dock`）；
- credentials / session 永不离开 main，renderer 只看到 `credentialsSource`；
- IPC 入参全部 zod 校验；
- workdir 权限保持 session `0700`、credentials / db `0600`（现有实现已具备）；
- 日志不记录 credentials、session、验证码；手机号可脱敏；
- renderer 配置 CSP，不加载远程内容。

### 4.9 原生模块与打包

- `better-sqlite3` 升级到 13.x，`postinstall` 跑 `electron-rebuild -f -w better-sqlite3`；
- `asarUnpack: "**/*.node"`，否则打包后找不到 native binding；
- `@mtcute/node` 只在 main 使用，Vite 配置里 externalize；
- Electron 45.6 内置 Node 24.23 / ABI 150，与 core 的 `engines >=24` 一致，不需要放宽；
- 先 mac（当前开发机），再考虑 Windows / Linux；
- 自动更新、签名 / notarization 放 Phase 3。

## 5. 实施阶段

### Phase 0 — core 抽取与补齐（CLI 保持可用）

- 新增 `packages/shared`，放 DTO / zod / IPC 契约；
- 抽取 runtime 服务 + 事件 + 取消 + mutex；
- 抽取登录回调、dialog 列表、账号管理；
- 扩展历史查询 / 统计 / schema v2（actions、points、confirmation）；
- 实现回复确认 / 积分纯函数 + config v2 迁移；
- 补 SQLite / config load-save / runtime 测试；
- CLI 改成 runtime 的薄适配，增加 `status`、`history --json`。

验收：CLI 行为不变；core 无 `console` / `@clack`；新 API 有单测；Electron 可以直接消费。

### Phase 1 — Electron 壳 + 核心流程

- electron-vite + React + preload + IPC 脚手架；
- 账号、登录（手机号 / 验证码 / 2FA）、对话、配置编辑；
- 虚拟滚动群组列表、搜索 / 筛选 / 批量操作；
- scheduler 启停、立即运行、实时进度与日志。

验收：能登录、添加群、启停调度、运行一次、看到实时进度。

### Phase 2 — 历史、图表、确认 / 积分

- 历史筛选 / 分页 / 详情、CSV 导出；
- ECharts 每日成功折线、积分趋势、按群统计、热力图；
- 确认 / 拒绝 / 超时状态展示，图表接入积分。

验收：图表从真实 SQLite 数据渲染；确认状态与积分可见。

### Phase 3 — 打磨与分发

- 托盘、开机启动、通知、单实例、设置；
- electron-builder 打包、native rebuild、签名 / notarization（可选）、自动更新。

验收：打包后的 app 能用现有 workdir 正常运行；CLI 仍可用。

## 6. 风险与开放问题

1. **主进程长跑稳定性**：MTCute 断线重连、睡眠唤醒、网络切换；runtime 需要重连 / 退避策略。
2. **better-sqlite3 ABI**：Electron 45 ABI 150；`page-dock` 已用 `@electron/rebuild` 验证，升级 13.x 后需重新确认。
3. **同一 workdir 双进程**：CLI 和 Electron 同时打开同一 workdir 会重复调度；建议 core 增加 `workdir.lock`（PID + 失效检测）。
4. **多账号**：首版 Electron 建议「一次只激活一个账号」，多账号并行后续用 `utilityProcess` 每 profile 一个进程。
5. **回复规则误判**：关键词 / 正则按机器人配置；默认 `unverified`；UI 必须明确「动作成功 ≠ 签到成功」。
6. **时区**：`config.timezone` > `TZ` > 系统时区；需要在 UI 和 README 明确。
7. **群组数量大**：dialog 拉取上限、搜索、虚拟滚动；整轮运行时间可能很长，需要进度和取消。
8. **数据迁移**：schema v2 前先备份 `history.sqlite`；迁移测试覆盖 v1 fixture。
9. **安全**：session / credentials 在 workdir；renderer 隔离；IPC 校验；日志脱敏。
10. **合规**：MTProto 用户自动化仍是灰区，保留 README 风险说明。

## 7. 下一步建议

1. 先做 Phase 0 的 core 抽取，不改 UI，CLI 回归测试通过后再动 Electron；
2. Electron 先打通「登录 → 添加群 → 运行 → 看日志」主链路，再做图表；
3. 回复确认 / 积分解析与图表一起做，否则折线图只有「动作成功 / 失败」，产品价值有限；
4. 需要确认的决策：
   - UI 框架：React（推荐，和 `page-dock` / `agent-echo` 一致）还是 Vue；
   - 多账号：首版是否只支持单活跃账号；
   - CLI 是否长期保留（建议保留）；
   - 打包目标：仅 macOS 还是三平台；
   - 是否需要自动更新。

## 附录 A：core 接口草案（汇总）

```ts
// core/runtime.ts
export class SignerRuntime {
  startScheduler(): Promise<void>;
  stopScheduler(): Promise<void>;
  runOnce(options?: { force?: boolean; trigger?: SignRunTrigger }): Promise<SignRunResult>;
  getStatus(): RuntimeStatus;
  reloadConfig(config: SignerConfig): Promise<void>;
  close(): Promise<void>;
}

// core/auth.ts
export type AuthCallbacks = {
  phone?: () => Promise<string>;
  code?: () => Promise<string>;
  password?: () => Promise<string>;
  qrCode?: (url: string, expiresAt: Date) => void;
  onCodeSent?: (info: { type: string; timeout?: number }) => void;
  onInvalidCode?: (kind: "code" | "password") => void;
};
export function startTelegramClient(client: TelegramClient, auth?: AuthCallbacks): Promise<SelfUser>;
export async function checkSession(workdir: string): Promise<{ valid: boolean; user?: SelfUser; error?: string }>;

// core/accounts.ts
export function listAccountProfiles(baseWorkdir: string): AccountProfile[];
export function createAccountProfile(baseWorkdir: string, name: string): AccountProfile;
export async function removeAccountProfile(baseWorkdir: string, name: string, options?: { deleteData?: boolean }): Promise<void>;
export async function logoutAccount(workdir: string): Promise<boolean>;
export function hasSession(workdir: string): boolean;

// core/dialogs.ts
export function listDialogs(client: TelegramClient, options?: { limit?: number; search?: string }): DialogSummary[];
export async function resolveChat(client: TelegramClient, idOrUsername: number | string): Promise<DialogSummary>;

// core/history.ts
export function listRuns(filter?: RunFilter): { runs: SignHistoryRun[]; total: number };
export function getRun(runId: number): SignHistoryRunDetail | null;
export function getDailyStats(options?: StatsOptions): DailyStat[];
export function getChatStats(options?: { chatId?: string }): ChatStat[];
export function getChatTimeline(chatId: string, limit?: number): ChatTimelinePoint[];
export function exportRunsCsv(filter?: RunFilter): string;
// 见 §2.4.5：两个操作必须分开
clearHistory(options?: { before?: Date }): void;
resetCheckpoint(): void;

// core/confirmation.ts
export function evaluateReplies(replies: SignReply[], expectation?: Expectation): EvaluationResult;

// core/config-edit.ts
export function parseChatTarget(value: string): number | string;
export function parseChatTargets(input: string): ChatTarget[];
export function mergeChatSelection(options: MergeOptions): SignChat[];
export function createDefaultChat(target: ChatTarget, options?: DefaultChatOptions): SignChat;
```

## 附录 B：IPC channel 草案

```ts
export const IPC = {
  invoke: {
    appGetInfo: "app:get-info",
    appGetSettings: "app:get-settings",
    appUpdateSettings: "app:update-settings",
    appSelectWorkdir: "app:select-workdir",
    accountsList: "accounts:list",
    accountsCreate: "accounts:create",
    accountsRemove: "accounts:remove",
    accountsSwitch: "accounts:switch",
    accountsLogout: "accounts:logout",
    authStart: "auth:start",
    authSubmit: "auth:submit",
    authCancel: "auth:cancel",
    dialogsList: "dialogs:list",
    dialogsResolve: "dialogs:resolve",
    configGet: "config:get",
    configUpdate: "config:update",
    configValidate: "config:validate",
    schedulerStart: "scheduler:start",
    schedulerStop: "scheduler:stop",
    schedulerStatus: "scheduler:status",
    runsList: "runs:list",
    runsGet: "runs:get",
    runsOnce: "runs:once",
    runsCancel: "runs:cancel",
    runsExport: "runs:export",
    statsDaily: "stats:daily",
    statsChats: "stats:chats",
    statsTimeline: "stats:timeline",
  },
  event: {
    authPrompt: "auth:prompt",
    authQr: "auth:qr",
    authStatus: "auth:status",
    schedulerEvents: "scheduler:events",
  },
} as const;
```

## 附录 C：SQLite schema v2 草案

```sql
-- 在 v1 基础上增量迁移，user_version = 2
ALTER TABLE sign_run_chats ADD COLUMN points INTEGER;
ALTER TABLE sign_run_chats ADD COLUMN confirmation_reason TEXT;

CREATE TABLE sign_run_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_run_id INTEGER NOT NULL REFERENCES sign_run_chats(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('send_text', 'click_keyboard_by_text')),
  text TEXT,
  success INTEGER NOT NULL,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  UNIQUE (chat_run_id, position)
);

CREATE INDEX sign_run_chats_chat_started_idx
  ON sign_run_chats(chat_id, started_at);
```

迁移注意：

- 先备份 `history.sqlite` 再执行；
- 旧 run 的 `points` 为 `NULL`、`confirmation_status` 保持 `unverified`；
- `sign_run_actions` 对旧 run 为空，UI 显示「无动作明细」；
- 迁移测试至少覆盖：v1 → v2、重复启动不重复迁移、旧数据可读。
