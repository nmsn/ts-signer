# Electron 桌面版开发设计

2026-12-17 复审并启动。Phase 0 已在本机完成。

[CLI v1 设计](./2026-10-14-ts-signer-design.md) · [SQLite 历史设计](./2026-11-17-sqlite-sign-history-design.md) · [已选定的 Linear 风格原型](../../../packages/electron/design/ui.html) · [试用观察与下阶段规划](../plans/2026-12-23-trial-observation-and-next-phase.md)

## 1. 项目基线与首版范围

CLI 已有登录与 profile、群组配置向导、定时及手动运行、发文本与点按钮、SQLite 历史与回复观测。Electron Phase 0 已建立 main、preload 和 React renderer，接入 core 并验证开发态与本地 app 启动。原型中的数字、确认状态和积分都是示例，真实界面的口径见 §3.5。

| 现有模块 | 可复用能力 | 首版需要补齐 |
|---|---|---|
| `core/paths.ts`、`credentials.ts` | workdir / profile 路径、凭据校验与存取 | 统一 profile 操作、同一 profile 的跨进程互斥 |
| `core/client.ts`、`signer.ts` | MTCute、顺序执行、动作结果与同群回复观测 | 登录回调、会话生命周期、运行事件、取消 |
| `core/config.ts`、`schedule.ts`、`scheduler.ts` | 配置校验、cron、随机延迟、检查点 | 原子保存、启停与下次执行时间、时区 |
| `core/store.ts` | 轮次、群结果、回复、旧检查点导入 | 可测试的升级、动作明细、分页与统计 |
| `cli/cli.ts`、`cli/wizard.ts` | CLI 命令与配置交互 | 提取资源编排、批量输入与群组配置合并逻辑 |

本机基线为 macOS arm64、Node `24.16.0`、Electron `45.6.1`、pnpm `9.15.0`。当前完整 workspace 回归共 94 项。Phase 1 的 core 测试覆盖 profile 跨进程锁、v1 config/history 升级、清理、分页与统计、action 记录、取消恢复、runtime 调度、认证回调、对话搜索/分页和档案合并。Phase 2 已开始接通 workspace/profile 启动读取与切换。

| 首版功能 | 交付范围 |
|---|---|
| 账号 | 复用默认/命名 profile，创建、切换、登录、登出，单活跃账号 |
| 群组 | 可搜索、筛选的虚拟列表，从对话或粘贴 ID 批量添加，单群编辑动作，批量启停与从配置移除 |
| 运行 | cron、时区、启停、立即运行、取消、实时进度与诊断 |
| 历史 | 筛选分页，按轮次查看群组结果、动作和观察到的回复 |
| 统计 | 按日期与群组查看**动作执行**折线图 |
| 设置与交付 | 工作目录、清空历史、重置检查点、本机 macOS arm64 安装包 |

开工默认采用 Electron + electron-vite + React/TypeScript，虚拟列表采用 TanStack Virtual，折线图采用 ECharts。CLI 继续作为同一套 core 的终端入口。后续优先验证回复确认与积分，再考虑按群重跑、CSV 导出、热力图、多账号并行、QR 登录、账号删除/重命名、托盘、开机启动、通知和自动更新。Windows、Linux 与对外签名分发独立验收。

## 2. 架构与本地数据

### 2.1 进程与包职责

- `packages/core` 提供配置、账号、登录、运行、历史与统计的 Node 端接口。CLI 与 Electron main 共用同一实现。
- `packages/cli` 保留命令解析、终端提示、输出、退出码、进程信号和 `.env` 加载。原命令、`--profile`、`--workdir` 和 `history --limit` 用回归测试校验。
- `packages/electron` 中，main 持有 core 实例，负责窗口、profile 切换、IPC 校验与系统对话框。preload 用 `contextBridge` 暴露命名方法。renderer 持有页面状态，调用 preload 接口并呈现结果。

### 2.2 接口的放置

跨进程 DTO、IPC 通道和入参 schema 放在 `packages/electron/src/shared/`，由应用内三个进程入口共用。首版沿用现有三个 workspace 包。core 持有持久化格式和业务校验规则，main 把领域结果转换成允许展示的 DTO。renderer 的运行时依赖限于浏览器可用的代码。CLI 与 Electron 的复用点是 core 接口。

### 2.3 同一 profile 的进程互斥

- 按 profile workdir 的规范化真实路径取独占锁。CLI 与 Electron 在创建/打开可写 session、发起运行、保存配置、升级或清理数据库前取锁。`run` 在等待 cron 时也持有锁。结束任务并关闭 client、存储和监听后才释放锁。
- 首版使用独立的 SQLite `workdir.lock` 文件，通过零等待的 `BEGIN IMMEDIATE` 持有占用，冲突时返回 `WORKDIR_BUSY`。锁文件可保留，所有权随连接/进程结束释放。业务数据库保持短事务。退出、崩溃恢复及路径别名的互斥需用独立子进程验证。
- 账号列表可从文件系统读取。已有历史以只读方式查询，历史文件缺失时显示空态。现有库需升级时由持锁的写入口处理。Electron 的单实例锁用于窗口行为，跨端互斥由 core 的 profile 锁负责。
- 切换 profile 或工作目录前结束旧运行时并释放资源，再加载目标目录。切换后显示目标账号和调度状态，由用户启动调度。开发和发行环境都以本地文件系统为准。

### 2.4 数据存放与清理

#### 2.4.1 路径与生命周期

| 数据 | 位置 | 用途 |
|---|---|---|
| 业务数据 | 默认 `~/.ts-signer/`，可在设置中指定其他 workdir | 档案、配置、登录会话、历史与调度检查点 |
| 桌面设置 | `app.getPath("userData")`，macOS 通常为 `~/Library/Application Support/<应用名>/` | `settings.json` 保存选定的 workdir、活跃 profile 和窗口偏好 |
| 程序文件 | 应用安装目录与 ASAR | 可替换的只读资源 |

CLI 与 Electron 默认打开同一 workdir，开发启动仍使用 `./.dev-signer/`，自动化验证使用临时目录。切换 workdir 表示打开另一个数据目录。普通卸载和重装保留 workdir，清除桌面设置会恢复默认路径，自定义目录可重新选择。[Electron `app.getPath`](https://www.electronjs.org/docs/latest/api/app#appgetpathname)、[ASAR 限制](https://www.electronjs.org/docs/latest/tutorial/asar-archives#archives-are-read-only)

#### 2.4.2 目录树

```text
<workdir>/
├── config.json
├── history.sqlite
├── state.json                     # 可选，旧调度状态导入来源
├── session/
│   └── telegram.session          # MTCute 登录会话
├── workdir.lock                   # 计划新增，每个 profile 一个
└── accounts/<profile>/           # 命名档案，各自有上述业务文件
```

默认 profile 使用 base workdir。SQLite 运行时可能在库旁生成 journal、WAL 或 SHM 文件。Unix 下 profile 根目录和 `session/` 以 `0700` 为目标，历史与备份以 `0600` 为目标。

Telegram API ID / API Hash 是应用级凭据，不再写入 profile：Electron 优先读取 `TG_API_ID`/`TG_API_HASH`（开发态从仓库根 `.env` 加载），否则读取 Electron userData 下的 `credentials.json`（`0600`）。设置 → 账号展示掩码值并允许更换，所有 profile 共用同一对凭据；档案目录只保留配置、历史与 session。CLI 仍按既有规则从环境变量或 profile 内 `credentials.json` 解析，保持兼容。

#### 2.4.3 `history.sqlite` 的保存内容

| 表 | 内容 |
|---|---|
| `sign_state` | 最近成功完成整轮动作的调度检查点，包括日期和时间戳 |
| `sign_runs` | 轮次 ID、开始/结束时间、触发方式及执行状态 |
| `sign_run_chats` | 每轮每群的目标 ID、名称、顺序、起止时间、动作状态、确认状态和错误摘要 |
| `sign_run_replies` | 发文本后的观测窗口内收到的消息摘要，包括发送者、关联方式和最多 2,000 字符的文本 |
| `sign_run_actions`（拟新增） | 动作类型、顺序、起止时间、结果及脱敏错误码 |

动作明细采用最小字段，排除发送正文、按钮 callback 数据、API 凭据与 session。已有历史可能含错误原文和用户消息，应当按敏感数据处理。`session/telegram.session` 是 MTCute 自己管理的登录库，登出与历史清理分开处理。

#### 2.4.4 卸载与手动删除

普通卸载保留历史、调度检查点、配置和会话。手动删除整个 `history.sqlite` 会一并删除历史和检查点。下次初始化在 `state.json` 仍存在时可能重新导入旧检查点，删除数据库与重置检查点的结果因此不同。应用内维护使用 §2.4.5 的操作。

#### 2.4.5 清空历史与重置检查点

| 操作 | 数据变化 | 界面反馈 |
|---|---|---|
| 清空历史 | 在事务中删除 `sign_runs`，外键级联删除本档案的群结果、动作和回复。保留 `sign_state` | 历史和图表清空，调度去重依据保持原样 |
| 重置检查点 | 将 `sign_state` 两个字段设为 `NULL`，保留单行记录及全部历史 | 下一次符合启动或定时检查条件时可重新执行，可能在当天重复签到 |

两个操作都要求当前 profile 停止调度、没有执行中的轮次，且已持有 profile 锁。main 在确认对话框中展示目录、档案和影响范围，确认后复核状态再操作。core 提供独立的 `clearHistory()` 与 `resetCheckpoint()`，操作完成后刷新历史或运行状态。重置动作本身只更新数据库。

#### 2.4.6 保存与备份

首版由用户管理保留周期。备份或迁移前退出使用同一目录的 CLI 和 Electron，再复制完整 workdir。在线备份历史时使用 SQLite 一致性备份。分享诊断材料时，先检查并脱敏群名、ID、发送者、回复和错误文本。[SQLite Online Backup](https://www.sqlite.org/backup.html)

## 3. core 设计

### 3.1 运行时与调度

提取 `SignerRuntime` 作为每个活跃 profile 的运行模块。它统筹资源生命周期、检查点、活动轮次与调度状态，复用 `signOnce` 和现有 cron 逻辑。其接口覆盖以下行为。

| 接口 | 行为 |
|---|---|
| `getStatus()` / `subscribe()` | 返回状态快照，订阅结构化事件并返回解除订阅函数 |
| `startScheduler()` / `stopScheduler()` | 幂等启停定时循环，启动后做一次当前检查，停止时唤醒计时等待，正在执行的轮次可继续完成 |
| `runOnce()` | 强制执行一整轮，轮次建立后返回 `runId` 和完成结果的等待句柄。CLI 等待完成，Electron main 只把 `runId` 和后续事件传到窗口 |
| `rerunChats(chatIds)` | 只执行指定群，作为独立手动轮次；始终绕过「今日已签到」，且不推进检查点 |
| `cancelRun(runId)` | 请求取消当前轮次，已完成或身份不符的轮次返回明确结果 |
| `reloadConfig()` / `close()` | 应用通过校验的配置快照，结束窗口或命令的资源使用并释放锁 |

- 状态快照分别包含调度状态（已停止、已启动或已暂停）和可空的活动轮次。活动轮次包含 `runId`、触发方式、群组进度及取消状态。没有计划时，`nextRunAt` 为空。
- 一个 profile 同时运行一轮。手动触发发现已有活动轮次时返回 `RUN_IN_PROGRESS`。定时点碰上活动轮次时记录跳过原因，继续等待下一个 cron 点。无配置或没有启用群组时显示待配置状态，生成零条历史。登录、登出、迁移与清理也要在该 profile 的运行门控内处理。
- `needSign` 保留 CLI 的启动检查与同日多 cron 判断。今日没有成功检查点时，主动启动调度可能在当日首个 cron 时间之前执行。检查点表示**整轮动作成功**，使用该轮开始时间。整轮手动运行成功同样推进检查点。跳过、部分失败、取消、异常中断和零目标都没有成功检查点。
- `nextRunAt` 直接来自 runtime 的计划时刻，包含该时段已选定的随机延迟。系统休眠唤醒后只检查一次逾期计划并重新计算下一次计划。首版打开应用、保存配置或切换账号后，由用户启动调度。
- 新配置在下一轮生效，当前轮持有原配置快照。等待期间保存调度设置会刷新计划。保存后没有启用群组时暂停后续调度，界面提示添加或启用群组。
- 复用发送文本 `send_text` 与按文案点击 `click_keyboard_by_text`。在群间、动作间、按钮/回复等待与限流等待中检查取消请求。对已经发往 Telegram 的请求等待结果或明确超时，持久化已完成动作和结果未知的动作，终结后释放等待器。取消只能停止后续操作。
- 首版保留串行执行。调度错误通过事件呈现，认证失效时暂停调度并提示重新登录。动作已经发出且结果不明时记录诊断，由用户决定是否再执行整轮。
- 持有 profile 锁后，将旧库中残留的 `running` 轮次收尾为「已中断」。已提交的群组和动作结果可以继续查看。当前轮次已经终结时，重复的完成或取消事件保持幂等。

### 3.2 登录、档案与对话

- 复用 `resolveAccountWorkdir` 和档案名校验，提取列出、创建和登出操作。session 文件存在仅用于快速提示。授权状态由恢复会话的结果决定，网络失败与会话失效分别展示。
- 凭据沿用环境变量优先、profile 文件后备。GUI 提供缺失凭据的录入表单，已保存值只显示来源状态。生产 Electron 与 CLI 分别读取各自进程的环境变量。
- 将 MTCute `start()` 的手机号、验证码和 2FA 提示适配为可取消的回调。CLI 使用终端提示。Electron 仅在用户发起登录时打开输入流程，浏览历史可离线进行，执行或查询对话前可静默恢复有效会话。
- 登出关闭运行时并撤销对应 Telegram session。重登或复用旧档案时展示已验证的账号身份和档案名称。登录成功后的对话读取独立处理，网络故障可重试读取。更换 Telegram 账号可以创建命名档案，已有配置与历史仍归原 profile。
- `listDialogs` 使用已打开的 client 异步加载，返回对话 ID、名称、类型、可用的用户名。Electron 支持继续加载，搜索范围和已加载数量在界面中可见。

### 3.3 配置与时区

- 提取 CLI 向导中的批量 ID/`@username` 校验、去重和已配置群组的合并逻辑。main 调用 core 保存配置。保留已选群的动作、清理设置与配置顺序，批量添加时为新群应用所选设置。
- 首版 `config.json` v2 增加群组 `enabled`（默认开启）和可选 IANA `timezone`，允许空群列表作为可保存的待配置状态。加载 v1 在内存中归一化，第一次显式保存到 v2 前备份已有 v1 配置。保存时在同一目录落临时文件并原子替换。无效配置显示字段错误和文件位置。
- 数字 ID 和用户名保留原有输入方式。IPC 中以字符串传递，core 在调用 SDK 前校验新输入的安全整数范围或用户名格式。同一数字 ID 的字符串和数字形式视为同一目标，用户名比较忽略大小写。历史只有旧用户名时独立按原 ID 查询，已解析为同一 Telegram 对话时方可建立别名关联。
- `config.timezone`、环境 `TZ`、系统时区依次作为有效时区。cron、检查点日期和图表日桶使用同一时区。数据库时间戳使用 UTC ISO，计算「今天」时将检查点时间戳投影到当前时区。用跨午夜、时区变更和夏令时日期验证一致性。

### 3.4 历史升级与运行诊断

历史 schema 与配置版本独立。SQLite v2 使用增量迁移。

- 为 `sign_runs` 增加可空的 `termination_reason` 与运行错误码。正常轮次沿用 `success`、`partial`、`failed`。取消和中断通过 `termination_reason` 持久化，`execution_status` 继续满足原约束，显示状态以终止原因为准。已有 `running` 轮次在取到独占锁后处理。
- 新增 `sign_run_actions`，外键指向 `sign_run_chats`，按 `(chat_run_id, position)` 唯一。保存动作类型、起止时间、执行结果（成功、失败、取消或未知）及脱敏错误信息。v1 历史的动作明细为空。按群筛选使用 `sign_run_chats(chat_id, run_id)` 索引。
- 第一次升级写入前建立数据库一致性备份。事务提交时更新 `PRAGMA user_version`。在 v1 新库、只有 `state.json` 和已有 v1 库的样本上分别验证，旧检查点只导入一次。迁移失败时保留原库并报告，检测到超出支持范围的版本时停止写入。
- CLI 与 Electron 随同一版 core 升级。切换到新版本前请关闭旧 CLI 进程。旧 CLI 遇到 v2 格式会拒绝打开，且缺少跨端锁支持。要回退，关闭两个入口后恢复对应的配置与数据库备份。
- 实时进度通过运行、群组和动作事件呈现，包含本轮 ID、顺序、时间、结果和稳定错误码。main 在内存中保留最近 500 条即时诊断，窗口重载可随状态快照取回。重启后仍可查看 SQLite 内的轮次、群组、动作与回复。

### 3.5 历史查询与折线图

- 保留 CLI 的 `listRuns(limit)` 兼容入口。Electron 使用分页摘要和按 ID 拉取详情的接口。分页按 `(started_at DESC, id DESC)` 使用游标，日期、群组、执行状态和触发方式在 SQLite 中过滤。摘要请求只返回必要列，展开时再加载动作与回复。
- 按 profile 的有效时区生成每日桶，日期筛选为本地日期起点到结束日次日零点的半开区间。正常结束的轮次按轮次开始日期计入 `成功 / 部分失败 / 失败`，一次手动或定时执行各计一轮。跳过、取消和异常中断单独展示。定时检查命中已签到或撞上活动轮次时只产生 `run-skipped` 诊断并继续等待下一个 cron 点，不写入历史轮次；取消与异常中断通过 `termination_reason` 持久化。
- 选定群组后按 `sign_run_chats` 统计 `动作成功 / 动作失败`，日期仍取对应轮次开始时间。无记录日期标注「无运行记录」，分母为零时成功率为空。图表与历史共同使用 core 的口径。
- 对每个群分别展示**动作结果**与**签到确认**。目前回复观测只提供证据，`confirmation_status` 保持 `unverified`。首版产品口径确定为「发送成功即成功」：界面显示「已发送 · 未验证结果」，不把未验证当作异常。`time_window` 消息标记为同群时间窗口观测。待接入真实签到 bot 后，再按回复样本补充成功、拒绝与超时判定。
- 后续确认规则先用真实脱敏回复样本验证指定机器人和消息关联，再定义成功、拒绝与超时。规则命中的回复才提取积分，获得积分与账户余额分别表示。积分视图需要有对应数据后再开放。
- 回复样本采集使用全局 `reply_timeout_seconds`（默认 60 秒，范围 5–300），不做单群配置。回复记录保存发送者 ID、名称、类型、关联方式和时间；群组详情展示最近一次回复原文，供人工核对样本口径。

## 4. Electron 界面与进程通信

### 4.1 页面与状态

继续以已选定的暗色原型作为布局和视觉参考，运行样例的状态由 core 数据驱动。

| 页面 | 首版交互 |
|---|---|
| 账号与引导 | 选择既有 workdir 和 profile，展示凭据/会话状态，创建档案并登录 |
| 仪表盘 | 调度状态、下一次执行、最近一轮、当前第几个群/动作、即时诊断和取消 |
| 群组 | 虚拟列表、名称/ID/用户名搜索、失败/未确认/已停用筛选，批量选群、启停和应用动作，详情抽屉编辑 |
| 历史 | 时间、触发方式、群组和结果筛选，展开动作与观察到的回复 |
| 统计 | 近 7/30 天动作执行折线图，按群组筛选，空态 |
| 设置 | workdir、时间/cron、随机延迟、动作/群间隔、时区及两项数据维护操作 |

群组表格的状态和时间取该群最近一次记录。没有本地当日结果时显示「今日未执行」，启停单独显示。从配置移除群组只影响下一轮的目标列表。

需要能区分首次启动、缺少凭据、会话失效、网络异常、配置无效、无启用目标、目录占用、历史为空与运行取消。运行状态、错误和进度在页面切换或 renderer 重载后仍能从 main 恢复。首版调度随应用进程运行，退出前提示活动轮次并按取消、资源释放流程收尾。

### 4.2 IPC 契约

以下通道统一使用 `namespace:kebab-case`，preload 为每项提供独立方法。DTO 使用字符串 ID、UTC ISO 时间和普通 JSON 数据。错误对象包含稳定 `code` 与面向用户的消息，例如 `AUTH_REQUIRED`、`WORKDIR_BUSY`、`CONFIG_INVALID` 和 `RUN_IN_PROGRESS`。

| 通道 | 约定 |
|---|---|
| `settings:get`、`settings:select-workdir` | 读取桌面设置，由 main 打开目录选择器 |
| `accounts:list`、`accounts:create`、`accounts:select`、`accounts:logout` | 创建、选择或停用当前档案的登录会话 |
| `auth:start`、`auth:submit`、`auth:cancel` | 启动登录返回 `authId`，提交带 `authId` 与当前一次性 `requestId` 的输入，取消时关闭在途提示 |
| `dialogs:list` | 有限数量的对话摘要与继续加载标识 |
| `config:get`、`config:update` | 读取配置和版本标识，更新时校验字段与基准版本，拒绝过期编辑 |
| `scheduler:get-status`、`scheduler:start`、`scheduler:stop` | 获取状态快照、最近诊断和最新事件序号，并启停调度 |
| `runs:start`、`runs:rerun-chats`、`runs:cancel` | 立即运行或按群重跑返回 `runId`，指定 `runId` 请求取消 |
| `chats:status`、`chats:latest-failed` | 每群最近一次结果；最近一轮运行中动作失败的群 ID |
| `history:list`、`history:get`、`stats:daily` | 分页摘要、单轮详情、按日聚合 |
| `history:clear`、`history:reset-checkpoint` | main 确认当前档案与范围，执行 §2.4.5 的独立操作 |
| `auth:prompt`、`auth:status`、`runtime:event` | main 向当前可信窗口推送状态和诊断 |

登录挑战绑定请求窗口、档案和登录尝试。取消、超时、切换档案或窗口销毁时终结等待中的回调并释放临时 client。输入无效时给出错误并发出新挑战。事件带有档案上下文与递增序号，窗口重载时先订阅再校对快照序号，忽略过期事件。先前打开的界面发出的写操作必须通过目标档案与版本检查。

### 4.3 IPC 安全

- 生产窗口开启 `contextIsolation` 和 `sandbox`，`nodeIntegration` 关闭。preload 打包成单一产物，只提供允许的方法与订阅，返回解除订阅函数。业务文件、MTCute、SQLite 和凭据由 main 管理。
- main 校验 IPC 参数和发送者，校对当前窗口、主 frame 与预期来源。生产使用只服务应用资源的自定义协议和 CSP，开发仅允许指定本地开发地址。限制窗口导航与新开窗口。
- 验证码、2FA、API hash 仅在提交时从表单单向传到 main。应用状态、IPC 返回、日志和报错摘要排除这些字段及会话信息。回复按纯文本渲染。
- 配置和历史的读取、写入、清理都以当前 workdir / profile 为作用范围。系统文件对话框由 main 持有路径选择权限。[Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)、[进程沙箱](https://www.electronjs.org/docs/latest/tutorial/sandbox)

### 4.4 原生依赖与打包验证

这次验证发现仅匹配 Node 主版本不足以保证可运行。

| 本机验证 | 结果 |
|---|---|
| Node `24.16.0`，ABI `137`，原依赖 `better-sqlite3@12.11.1` | 历史库读写通过 |
| Electron `45.6.1`，内置 Node `24.23.0`，ABI `150`，加载同一份原生模块 | 加载因 ABI 不同而失败 |
| 隔离副本中为 Electron `45.6.1` 重编译 `12.11.1` | 构建因 V8 接口 `GetPrototypeV2`、`HolderV2` 不匹配而失败 |
| 隔离 workspace 中通过 pnpm 定向覆盖，让 core 和 MTCute 同时解析到 `better-sqlite3@13.2.0` 的 Node-API 预构建产物 | `pnpm build` 和 47 项测试通过，两种运行时均通过历史写入/查询与 MTCute 本地 session 初始化 |

工作区已将 core 的直接依赖和根 `pnpm.overrides` 的 `@mtcute/node>better-sqlite3` 统一到 `13.2.0`。用 `12.11.1` 创建临时历史库和会话库，升级后通过 Node、Electron Node 模式和打包后的 macOS app 验证历史、检查点与会话可读。Phase 0 将本机 Electron 锁定为 `45.6.1`。该版本在本机已有可复用的安装缓存，`45.8.0` 下载 CDN 的 TLS 请求在当前环境失败。当前验证平台为 macOS arm64。[Electron 原生模块指南](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)、[Electron 45.6.1 版本说明](https://releases.electronjs.org/release/v45.6.1)、[better-sqlite3 13.2.0](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.2.0)

打包选用 electron-builder。main 正确解析 workspace core 和外部依赖。打包 smoke 已通过 main/preload 桥接调用 @ts-signer/core，core 导入同时加载 MTCute 与原生 SQLite 模块。原生库配置为 ASAR 外，并由本机 app 启动测试覆盖。本地产物未签名，供开发验证使用。对外分发签名与公证留到 Phase 3。

## 5. 开工顺序与验收

| 阶段 | 实施任务 | 通过条件 |
|---|---|---|
| Phase 0 技术验证 | 完成。建立 Electron main/preload/React shell，锁定 Electron/Vite 版本和原生依赖解析，加入 v1 config/state fixtures | pnpm build、Electron typecheck、51 项测试和 macOS package smoke 通过。electron-vite 开发态与本机 arm64 app 均能调用 main/preload，core 可读历史和初始化 MTCute session。macOS 产物未签名，只用于本机验证 |
| Phase 1 共用 core | 已完成。接入 profile 锁、runtime、认证回调、配置 v2、SQLite v2、action/history/stats 查询，并将 CLI run/run-once 改为 runtime 适配 | CLI build/test 通过。同 profile 双进程互斥，取消/中断保留已提交结果，v1 数据可读，清理操作按 §2.4.5 验证 |
| Phase 2 桌面首版 | 完成登录、群组、调度、日志、历史和动作折线图，制作 macOS arm64 安装包 | 用临时 workdir 或专用档案走完整链路。大量群组可搜索、筛选、滚动。安装包重启后仍可打开历史，各页面的数值与查询结果一致 |
| Phase 3 后续能力 | 回复确认规则暂缓；按群重跑已完成第一版；积分与后台分发体验待做 | 回复确认需代表性样本；重跑已按公开链路验收，积分和分发需分别建立验收步骤 |

Phase 1 和 Phase 2 至少覆盖以下场景。

- **数据**覆盖 v1 读取和升级、旧 `state.json` 单次导入、未来版本拒绝写入、两项清理操作和两个 profile 之间的数据隔离。
- **运行**覆盖手动和定时冲突、CLI 与 Electron 争用目录、睡眠唤醒、运行中修改配置、取消、进程异常退出和认证失效。使用假 Telegram bridge、可控时钟与临时 SQLite 库校验，检查只在整轮动作成功时推进检查点。
- **桌面**覆盖成功登录与 2FA、错误或过期验证码、登录取消、从已有配置启动、切换账号、500 个模拟群组、重启后查询和拒绝来自过期窗口或不可信 frame 的写操作。正式打包前在专用 Telegram 测试档案验收一次完整登录和手动运行。

Phase 0 桌面壳与 Phase 1 core 共用层已完成。Phase 2 第一条切片已通过测试：main 持久化 workdir/profile 设置，preload 按 `settings:get`、`accounts:list`、`accounts:select` 暴露白名单方法并返回带稳定 `code` 的错误，renderer 展示档案选择器和当前数据目录。评审修复已覆盖：`close()` 与在途连接竞争导致的资源泄漏、调度冲突与认证失败处理、`runOnce` 的 `runId` 句柄、动作结果未知状态、SDK 调用前的目标校验、IPC 通道与错误码，以及 CLI 回归测试。接下来接入档案创建与登录、配置/群组编辑、调度控制、实时日志、历史和图表。CLI 继续作为共享数据和签到行为的回归入口。

Phase 2 后续进度：档案创建与切换、登录挑战（含验证码重试和 2FA）、档案登出（先停 runtime、取消登录，再在 profile 锁内撤销 session）、配置读取/保存与 revision 冲突保护、对话游标分页/搜索、群组选择和配置保留、群组筛选（失败/未确认/已停用）、每群最近一次动作结果与「今日未执行」提示、批量选群启停与应用动作、群组详情抽屉、基于 TanStack Virtual 的虚拟列表、历史时间/触发方式/群组/结果筛选、调度启停、手动运行/取消、main 事件序号与 renderer 快照恢复、历史分页/详情、按日动作统计折线图、独立历史清理/检查点重置及 workdir/签到参数/群组动作设置均已实现。Electron smoke 通过模拟认证、500 项对话、假 runtime 和临时 SQLite 历史库验证公开 IPC 链路。macOS arm64 未签名本地产物已生成于 `packages/electron/release/mac-arm64/ts-signer.app`，打包 smoke 通过；发布签名、公证和专用 Telegram 测试档案端到端验收仍待完成。真实账号验收已用现有 session 完成：安装包手动运行向测试群发送「签到」成功，历史、按日统计与群组最近状态一致，重启后历史仍可读；期间修复了 0 字节历史库在只读打开时报 `SQLITE_ERROR` 的问题，改为在 profile 锁内初始化。

Phase 3 重跑进度：core 的 `signOnce` 支持指定群与显式检查点开关，`SignerRuntime.rerunChats(chatIds)` 以独立手动轮次执行并拒绝并发；SQLite 新增「最近一轮失败群」查询，`finishRun` 可跳过检查点更新。Electron 暴露 `runs:rerun-chats` 与 `chats:latest-failed`，群组页提供单群「重跑」和「一键重跑所有失败」，范围限定当前档案最近一轮动作失败的群。完整公开链路 smoke 已验证：单群与一键重跑分别新增独立历史，只含最近一轮失败群，原有检查点保持不变。回复确认规则继续暂缓，当前口径为「发送成功即成功，结果未验证」。

界面原型对齐进度：renderer 已从纵向堆叠改为原型约定的固定左侧导航与互斥页面，仪表盘、群组、历史、统计、设置通过侧边栏切换；群组页改为表格式虚拟列表，补齐原型开关（switch）、复选框、chip、面板、工具栏、筛选、历史折叠卡片和设置分区。样式按原型 tokens 重写，保留现有 IPC、数据加载和重跑逻辑。Electron smoke 新增导航切换与开关组件验证，当前全仓 164 项测试通过。
