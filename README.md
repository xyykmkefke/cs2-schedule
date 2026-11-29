# cs2-schedule

Counter-Strike 2 赛事赛程与比分 PWA。数据来自 Liquipedia，构建期抓取为静态 JSON，前端零依赖。

- 线上地址：https://xyykmkefke.github.io/cs2-schedule/
- 状态：见 [STATUS.md](STATUS.md)

## 用途

按北京时间展示 CS2 赛事赛程：即将开始、进行中、已结束三区，支持赛事/队伍筛选、关注队伍置顶高亮，并在赛后回填比分与胜者。

## 依赖与运行环境

- Node.js >= 20（使用全局 `fetch`，无第三方依赖）
- 任意现代浏览器（支持 ES2020、Intl、Service Worker）
- 无构建步骤，`npm install` 不需要

## 运行方式

```bash
# 抓取并生成 data/schedule.json
npm run fetch

# 只解析不写文件
npm run fetch:dry

# 单元测试
npm test

# 本地预览（默认 4173 端口）
npm run preview
```

## 数据与更新

- 赛事清单在 `config/tournaments.json`，新增赛事只需追加一条页面配置。
- GitHub Actions 每 6 小时执行一次抓取，数据有变化才提交，Pages 自动重新部署。
- 抓取失败或数据校验不通过时**不会覆盖**旧数据，页面继续使用上一版。
- 请求遵守 Liquipedia API 条款：自定义 User-Agent、≥2 秒请求间隔、`action=parse` 每次运行仅 1 次。
- GitHub Actions 的机房 IP 可能被 Liquipedia 限流（HTTP 429）。此时脚本会按 `Retry-After` 与指数退避重试；仍失败则保留旧数据并正常结束，不会让定时任务报红。需要立刻更新时，在本机执行 `npm run fetch` 后提交。
- 本机 `github.com:443` 偶发不可达时，首次推送使用 GitHub Git Data API 完成（远端为空仓库需先建初始提交）。

## 参考来源

- `../参考/liquipedia-api-terms.md`：API 条款要点（来源 https://liquipedia.net/api-terms-of-use ）
- `../参考/api-探针报告.md`：赛事页模板格式与队名解析方式的实测记录
- 数据来源：https://liquipedia.net/counterstrike ，内容依 CC BY-SA 3.0 使用

## 日期

- 创建：2026-11-29
- 最后更新：2026-11-29
