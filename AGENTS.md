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