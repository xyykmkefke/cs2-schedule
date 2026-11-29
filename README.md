# cs2-schedule

Counter-Strike 2 赛事赛程与比分 PWA。数据来自 Liquipedia，构建期抓取为静态 JSON，前端零依赖。

- 线上地址：https://xyykmkefke.github.io/cs2-schedule/
- 状态：见 [STATUS.md](STATUS.md)

## 用途

按北京时间展示 CS2 赛事赛程：按日期分组，并用「全部 / 进行中 / 未开始 / 已结束 / 待定」状态页签筛选；支持赛事/队伍筛选、关注队伍高亮，并在赛后回填比分与胜者。

v1.1 起额外提供（不含任何直播/转播链接）：

- 赛事概览：总奖金、主办方、线下/线上、日期、城市、场馆、队伍数、地图池、奖金分配。
- 积分榜：按已结束比赛统计胜-负、地图小分与晋级/淘汰状态（非官方排名，页面有标注）。
- 淘汰赛对阵图：按轮次展示对阵、比分、时间与 HLTV 链接。
- 参赛队伍与阵容：32 支队伍、选手角色/替补/未上场标记，以及队伍地区、Logo 与当前阵容。
- 比赛卡片：地图半场比分、HLTV 外链、弃权标记。

v1.2 起参考 5EPlay 赛事数据中心的信息层级（只借鉴布局与密度，不复制素材）：

- 状态页签带数量，比赛按日分组，日期头吸顶显示「今天 / 明天 / 具体日期」与场次数。
- 比赛卡改为时间优先：首行 `HH:mm · BO · 状态`，队名/比分居中，赛事与地图信息下移。
- 赛事面板新增进行中/未开始/已结束状态词与参赛队 Logo 墙。
- 队伍抽屉新增赛事概况、本届排名与最近 5 场战绩。
- 中性深灰表面层级、更紧凑的标签与表格、键盘方向键切换状态页签。

## 依赖与运行环境

- Node.js >= 20（使用全局 `fetch`，无第三方依赖）
- 任意现代浏览器（支持 ES2020、Intl、Service Worker）
- 无构建步骤，`npm install` 不需要

## 运行方式

```bash
# 抓取并生成 data/schedule.json、data/events.json、data/teams.json
npm run fetch

# 只解析不写文件
npm run fetch:dry

# 单元测试
npm test

# 本地预览（默认 4173 端口）
npm run preview
```

## 数据与更新

- 赛事清单在 `config/tournaments.json`：`eventPage` 指向赛事主页，`stages` 列出各阶段子页；新增赛事追加一个对象。
- 生成三个数据文件，按需加载以保护首屏：
  - `data/schedule.json`：比赛列表（首屏）
  - `data/events.json`：赛事信息、参赛队、奖金、积分榜、对阵图（选中赛事时加载）
  - `data/teams.json`：队伍地区、阵容与 Logo 路径（打开队伍详情时加载，每周刷新）
  - `data/logos/`：队伍 Logo 本地缩略图（160px，约 400KB；Liquipedia 禁止外站热链，故本地托管）
- GitHub Actions 每 6 小时执行一次抓取，数据有变化才提交，Pages 自动重新部署。
- 抓取失败或数据校验不通过时**不会覆盖**旧数据，页面继续使用上一版。
- 请求遵守 Liquipedia API 条款：自定义 User-Agent、≥2 秒请求间隔。常规每轮 2 次请求（赛事+阶段页、队名解析），队伍页每周额外 1 次批量请求 + 1 次 commons 图片地址请求，并下载 31 张 160px Logo 缩略图。
- 队伍 Logo 版权归各战队所有，仅用于赛事识别；不做商用。
- GitHub Actions 的机房 IP 可能被 Liquipedia 限流（HTTP 429）。此时脚本会按 `Retry-After` 与指数退避重试；仍失败则保留旧数据并正常结束，不会让定时任务报红。队伍页刷新失败会沿用旧缓存，不影响赛程更新。
- 积分榜由脚本依据已结束比赛自行统计（`format=swiss3` → 3 胜晋级），同战绩按 Buchholz 简单排序；页面明确标注"非官方排名"。
- 本机 `github.com:443` 偶发不可达时，首次推送使用 GitHub Git Data API 完成（远端为空仓库需先建初始提交）。

## 参考来源

- `../参考/liquipedia-api-terms.md`：API 条款要点（来源 https://liquipedia.net/api-terms-of-use ）
- `../参考/api-探针报告.md`：赛事页模板格式与队名解析方式的实测记录
- `../参考/v1.1-扩展数据探针报告.md`：赛事信息、参赛队、奖金、积分榜、对阵图、队伍页的实测结构与降级项
- `../参考/5eplay-设计观察.md`：5EPlay 赛事数据中心的页面结构、色板、密度与交互观察，以及借鉴/不照搬清单
- 数据来源：https://liquipedia.net/counterstrike ，内容依 CC BY-SA 3.0 使用

## 日期

- 创建：2026-11-29
- 最后更新：2026-11-29（v1.2.0）
