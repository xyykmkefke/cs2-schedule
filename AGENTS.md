# AGENTS.md — cs2-schedule

## 技术形态
- 纯静态单页 PWA：`index.html` + 外部 `app.css` / `app.js`（hash 路由），无构建步骤、前端零依赖。
- `sw.js` 为 Service Worker（预缓存外壳与静态资源）；数据是静态 JSON，位于 `data/`（`schedule.json` 首屏，另有 `events.json`、`teams.json` 等）。
- 数据由 `scripts/fetch.mjs` 从 Liquipedia 抓取生成，运行需 Node >= 20（依赖全局 `fetch`）。
- `.pwa-kit` 是 git submodule，提供 `check-csp.mjs` / `bump.mjs` 等共享脚本。

## 门禁
- `npm test`：176 条单元测试（node --test），必须全绿。
- `npm run e2e`：无头 Chrome + CDP 端到端验收。**e2e 依赖数据时间窗**——若 `data/schedule.json` 内的比赛不在当前展示窗口，首屏可能为空导致断言失败，这属既有现象，不是代码回归。
- CI（`.github/workflows/ci.yml`）：npm ci → npm test → e2e，另含 `index.html`+`app.js` 体积预算断言。

## 坑 / 约定
- **e2e 首屏空**：数据陈旧、展示窗口内无比赛时出现，属既有问题；排查前先确认数据时效，勿误判为前端 bug。
- submodule：克隆与 CI 需 `--recursive`（`git submodule update --init --recursive`）。
- 版本 bump 用 `.pwa-kit/bump.mjs`（规则见 `.pwabump.json`），勿手改版本号。
- **`data/` 自动刷新，勿手改**：云端定时任务每轮覆盖；数据异常查 `scripts/` 或 workflow 运行日志，不要编辑 `data/`。
- 行尾统一 LF（`.gitattributes`：`* text=auto eol=lf`）。
## 前端设计硬底线（2026-12-19 落地）

工作区守则：`../../frontend-opt/design-rules-and-references.md`。改动用户可见界面时至少守住：

- **字号**：正文默认档 ≥14px、任何可见文字 ≥12px、移动端表单输入 ≥16px（防 iOS Safari 聚焦自动缩放）。
- **命中区**：桌面 ≥24×24 CSS px、触屏 ≥44×44、相邻 ≥8px；视觉元素可以小，用 padding 撑命中区。
- **对比度**：正文 ≥4.5:1、大字与非文本部件（含焦点指示器）≥3:1；状态不能只靠颜色。
- **响应式**：320 CSS px 宽度无横向滚动；键盘全流程可达，焦点可见且不被吸顶/浮层遮挡。
- **裁决顺序**：可访问性与可读性硬底线 > 既有题材身份 > 新增装饰。不达标又必须保留的，按守则 §4 在本仓 `STATUS.md` / 交接文档登记豁免（写清哪条、为什么、影响面、复查时间）。

机检（工作区根执行，四视口 1280/1024/390/320，产出 `audit.json` 与截图）：
`node frontend-opt/tools/audit-rules.mjs .repos/<本仓> "" frontend-opt/evidence/rules-audit-<日期>`
