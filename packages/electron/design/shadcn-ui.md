# shadcn/ui 接入与替换顺序

Electron renderer 使用 shadcn/ui 的 Radix 组件，组件源码放在 `src/renderer/components/ui/`。Tailwind CSS v4 接在 electron-vite 的 renderer 构建里。`ui.css` 把组件颜色映射到现有 Linear 风格的深色变量，并省略 Tailwind Preflight。Tailwind 的扫描范围从组件目录和已迁移的签到时间选择器开始，迁移其他页面时再按需扩大。

已接入的组件是 `Select`、`Switch`、`Input` 和 `InputGroup`。签到小时和分钟、顶部档案切换使用同一套弹出列表、键盘操作和选中标记；群组启用开关使用 Radix `Switch`；调度页的群间隔、随机延迟和回复等待使用 shadcn `InputGroup` 组合的 `NumberStepper`，带减号/加号按钮并隐藏浏览器原生上下箭头。保存仍走已有调度配置接口。

在仓库根目录可用 `pnpm dlx shadcn@latest add switch --cwd packages/electron --dry-run` 预览新增组件。接入时复用 `@/lib/utils.js` 的 `cn`，本地 TypeScript 导入继续按 NodeNext 约定使用 `.js` 后缀。

| 优先级 | 现有控件 | 建议 | 迁移时关注 |
| --- | --- | --- | --- |
| 高 | 历史触发方式、执行结果等短列表 | 复用 `Select`，统一展开菜单和键盘操作 | 「全部」使用独立选项值，再映射为不筛选 |
| 高 | 群组详情抽屉 | 使用 `Sheet`，补齐 Esc、焦点管理和关闭后返回触发位置 | 保留动作编辑、删除和保存语义 |
| 高 | 删除群组、清空历史、重置检查点、登出确认 | 使用 `AlertDialog`，展示受影响的数据，并给取消按钮默认焦点 | 系统退出确认继续由 Electron main 调用 |
| 中 | 群组启用开关、选中和全选 | 使用 `Switch` / `Checkbox`，统一焦点反馈，给部分选中增加明确状态 | 保留虚拟行渲染、批量操作及保存逻辑 |
| 中 | 档案切换、历史和统计的群组筛选 | 选项足够多时使用可搜索的 `Combobox` | 复用现有过滤、分页和虚拟滚动，避免一次渲染所有群组 |
| 中 | 全局错误与保存反馈 | 由 `Sonner` 统一展示跨页面反馈，字段错误留在表单旁 | 去重并区分操作失败与后台运行日志 |
| 低 | 普通按钮、输入框、状态标签、设置分类 | 修改相应页面时逐步迁移 `Button`、`Input`、`Badge` 和 `Tabs` | 优先维持现有信息密度与行为 |

主侧栏、现有群组虚拟列表、图表和品牌图标继续按现有方案使用。日历日期输入可等到历史页需要范围选择时，再评估 `Date Picker`。

官方参考见 [Vite 接入](https://ui.shadcn.com/docs/installation/vite)、[Select](https://ui.shadcn.com/docs/components/radix/select) 和 [Tailwind Preflight](https://tailwindcss.com/docs/preflight#disabling-preflight)。
