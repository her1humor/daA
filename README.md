# 盘面联动 · 情绪周期仪表盘

<p align="center">
  <a href="https://nodejs.org"><img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A518-3c873a?logo=nodedotjs&logoColor=white"></a>
  <a href="server.mjs"><img alt="dependencies" src="https://img.shields.io/badge/dependencies-0-brightgreen"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://github.com/her1humor/daA/commits/main"><img alt="last commit" src="https://img.shields.io/github/last-commit/her1humor/daA?color=informational"></a>
  <a href="https://github.com/her1humor/daA/stargazers"><img alt="stars" src="https://img.shields.io/github/stars/her1humor/daA?color=yellow"></a>
</p>

一个**零依赖**的本地 A 股「一屏读完」盘面面板：把情绪周期判定、题材梯队、连板梯队、持仓实时执行层（分时 + 分钟成交额资金柱 + A/C/B/C₂ 条件卡 + 买卖点）、涨停时间轴、六战法布尔比对放在同一屏里，颜色语义在三套主题下保持一致。

灵感来自小红书上「掘投研究院·盘面联动仪表盘」的拆解笔记：原来的复盘面板能说清「昨天为什么该走」，却做不出「现在该不该减」——缺分钟级序列、缺 A/C/B/C₂、缺资金柱和买卖点，六套战法规则散落在各处，盘中人脑无法同时比对。这个项目就是补上这一层。

![总览](docs/dark.png)

## 快速开始

需要 Node.js ≥ 18（用到全局 fetch / 顶层 await），**不需要 npm install**。

```bash
# Windows：双击 start.bat
# 或命令行
node server.mjs
```

打开 <http://127.0.0.1:8137>。换端口：`set PANEL_PORT=9000 && node server.mjs`（PowerShell：`$env:PANEL_PORT=9000; node server.mjs`）。

## 页面上有什么

| 区块 | 内容 | 数据来源 |
| --- | --- | --- |
| KPI 行 | 上证/深成、两市成交额与量能变化、涨跌家数、涨停/跌停、炸板/大面、最高连板/首板、昨日涨停溢价、封板率、情绪温度（大盘 / 短线） | 东财 ulist、push2ex 涨停池、全市场分页扫描 |
| 今日热点 · 题材梯队 | 按「板块涨幅 × 涨停家数 × 连板高度」综合评分排序，配主力净流入和龙头 | 东财板块 clist（400 个行业板块分页）+ 涨停池 hybk |
| 连板梯队 · 晋级率 | 6板→1板 分列，箱体里是股票名 + 封板时间，1板只展示前 12 只 | 涨停池 lbc / fbt |
| 持仓实时仪表盘 | 现价/涨幅、成本、浮盈（比例 + 金额）、MA5、市值；分时线 + 均价虚线 + **分钟成交额资金柱** + **B/S 买卖点**；A 强势 / B 封板 / C 破位 / C₂ 开板 条件卡与结论，每张卡底部一条 **0~100 接近度进度条**，卡下写明「距达标」还差多少（如 `B 距涨停 14.3%`） | 东财 trends2 分时、腾讯 qfq 日K、ulist 实时报价 |
| 涨停时间轴 | 竞价 / 开盘抢筹 / 早盘 / 上午 / 午后 / 尾盘前 / 尾盘 分桶，条宽=家数，颜色深浅=连板高度；**点击任一分桶 → 连板 50 强只显示该时段封板的股票**（再点取消，或点筛选条上的「时段 ✕」） | 涨停池 fbt 首次封板时间 |
| 连板 50 强 · 高度分布 | 全部涨停按连板高度排序取前 50，标连板数、首次封板时间；可按题材筛选；≥3 板高亮；持有中的股票带金色圆点，点击滚动定位并闪烁持仓卡 | 涨停池 lbc / fbt / hybk |
| 交易时段节奏 | 盘前（昨日涨停溢价）/ 竞价 / 早盘 / 盘中 / 尾盘 / 盘后 的封板家数，当前时段高亮；底部秒级倒计时指向下一时段（收盘后指向下一交易日 09:15） | 涨停池 fbt 时间分桶 + 本地时间 |
| 市场周期定位 | 冰点 → 修复 → 主升 → 高潮 → 退潮 五段定位、大盘/短线温度、联动操作基调、逐条勾稽 | 本地规则 |
| 六战法条件比对 | 首板半路 / 弱转强 / 反包 / 打板 / 分歧低吸 / 空间板接力，每套 2~4 个布尔条件，全绿即「命中」 | 本地规则 |
| 历史快照 · 对比昨日 | 每次聚合都把当日收盘快照写进 `data/YYYYMMDD.json`；上一交易日快照存在时，右上角「对比昨日」按钮点亮，KPI 上追加「较昨日」差值（涨停家数、成交额、炸板率 pp、连板高度、短线温度），副标题注明对比日期 | 本地 data/ 快照 |
| 持仓操作记录 | 手动记一笔买/卖（带价格、备注、时间），落盘到 config/actions.json | 本地 JSON |
| 说明 · 数据口径 · 合规 | 口径与免责声明 | — |

三套主题：**暗色 / 浅色 / 纸感**（右上角切换，记忆在 localStorage）。语义色固定不变：`--up #e5484d` 红涨、`--down #2ea36a` 绿跌、`--warn #e6a23c` 警示、`--info #4c8bf5` 中性、`--accent #d8b26a` 强调——换主题只改背景与文字，不改红涨绿跌。

| 暗色 | 浅色 |
| --- | --- |
| ![暗色](docs/dark.png) | ![浅色](docs/light.png) |

新增的两块（连板 50 强 + 交易时段节奏）：

![连板 50 强与时段节奏](docs/row6.png)

条件卡接近度（进度条 + 距达标）：

![条件卡接近度](docs/holdings.png)

「对比昨日」开启后，KPI 副标题出现较上日的差值：

![对比昨日](docs/row7.png)

## 指标口径

- **涨停数**：东财「涨停池」（`getTopicZTPool`）当日总数；**跌停数**同理取跌停池。
- **炸板率** = 炸板数 ÷（涨停数 + 炸板数）；**封板率** = 涨停数 ÷（涨停数 + 炸板数）。
- **大面** = 全市场跌幅 ≥ 7% 的家数（全 A 约 5500 只，分 56 页扫描，8 并发，缓存 60 秒）。
- **昨日涨停溢价**：昨日涨停池个股今日涨跌幅的中位数。
- **晋级率**：昨日 2 板及以上个股今日继续涨停的比例（近似：今日连板数 ÷ 昨日连板数）。
- **情绪温度**：本地加权规则（涨跌家数 + 涨停数 + 连板高度 + 封板率 + 溢价），0~100，非官方指标。
- **周期定位**：按涨停数、炸板率、温度阈值分档：冰点 / 修复 / 主升 / 高潮 / 退潮。
- 条件卡：A 强势（涨幅≥3% 且站上分时均价）、B 封板（涨幅≈涨停且现价=最高价）、C 破位（跌破 MA5）、C₂ 开板（触及涨停后回落）。每张卡的 0~100 是**距达标的比例**（涨停幅度按代码判定：30/68 开头 20cm，其余 10cm），不是概率；「距达标」文案是当前值到触发阈值还差多少。
- **对比昨日**：差值来自 `data/<上一交易日>.json` 里保存的 market 快照，不是重新抓历史行情；所以服务第一次运行的当天没有可比值，按钮保持禁用。
- 六战法规则写在 `server.mjs` 的 `buildStrategies()` 里，改阈值即可，前端会自动显示「已通过/全部条件」。

## 持仓配置

点右上角「持仓配置」增删改，保存后写入 `config/holdings.json`（也可以在文件里手改）：

```json
[
  { "code": "000158", "name": "常山北明", "cost": 13.90, "shares": 2000, "market": 0 },
  { "code": "300750", "name": "宁德时代", "cost": 198.50, "shares": 300, "market": 0 }
]
```

`market`：0 = 深市（secid `0.xxxxxx`），1 = 沪市（secid `1.xxxxxx`）；6/9 开头的代码会自动判定为沪市。没有 `config/holdings.json` 时使用 `server.mjs` 里的 `DEFAULT_HOLDINGS`。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/panel` | 整个面板的 JSON（缓存 6s，可用 `?force=1` 强刷） |
| GET | `/api/stream` | SSE 推送：连上先推一帧，之后服务端每 8 秒构建并广播一帧；带心跳注释，断线浏览器自动重连 |
| GET | `/api/quote?code=000158` | 单只股票实时报价（配置持仓时补名称用） |
| GET | `/api/holdings` · POST | 读取 / 覆盖持仓配置 |
| GET | `/api/log` · POST | 读取 / 追加操作记录（`{"action":"clear"}` 清空） |

## 数据源

只读公开接口，无需任何 Key：

- 指数 / 批量报价：`push2.eastmoney.com/api/qt/ulist.np/get`
- 涨停 / 炸板 / 跌停池：`push2ex.eastmoney.com/getTopic{ZT,ZB,DT}Pool`
- 行业板块排行：`push2.eastmoney.com/api/qt/clist/get`（`fs=m:90+t:2`，pz 上限 100，已做分页）
- 分时：`push2his.eastmoney.com/api/qt/stock/trends2/get`（241 个 1 分钟点）
- 日K（算 MA5）：`web.ifzq.gtimg.cn/appstock/app/fqkline/get`（腾讯前复权）

前端优先用 EventSource 订阅 `/api/stream`，页面上的「推送 Ns」就是距上一帧的秒数；SSE 断开超过 30 秒会自动退回 `/api/panel` 轮询，恢复后再切回推送。

服务端 8 秒一轮，按数据变化速度分层缓存：

| 数据 | 缓存 | 说明 |
| --- | --- | --- |
| 指数 | 6s | 上证/深成/创业板等 |
| 个股报价、分时 | 10s | 持仓卡与买卖点 |
| 涨停/炸板/跌停池 | 每轮 | 池子本身按交易日取，成本低 |
| 行业板块（400 个，4 页） | 60s | 题材梯队与龙头 |
| 全市场宽度（56 页） | 60s | 8 并发扫描，涨跌家数/大面 |

非交易时段展示最近一个交易日的收盘数据（服务端用交易日历向前回退，跳过周末）。

## 目录

```
ashare-panel/
├── server.mjs          # 零依赖 HTTP 服务：抓数 / 聚合 / 规则 / 静态文件 / JSON 存储
├── web/
│   ├── index.html      # 单页结构
│   ├── styles.css      # 三套主题 + 网格布局
│   └── app.js          # 渲染、SVG 分时图（含资金柱与买卖点）、主题、弹窗、SSE 推送
├── config/             # holdings.json / actions.json（运行时生成，已 gitignore）
├── data/               # YYYYMMDD.json 每日收盘快照（运行时生成，已 gitignore）
├── docs/               # 截图
└── start.bat           # Windows 一键启动
```

## 部署

**本机 / 局域网**：`node server.mjs` 只监听 `127.0.0.1`；要让手机或另一台电脑看，把 listen 地址改成 `0.0.0.0`（server.mjs 顶部 `HOST`），再放行 8137 端口。

**云服务器**（1C1G 足够，纯内存无数据库）：

```bash
# 建议用 pm2 常驻
npm i -g pm2
PANEL_PORT=8137 pm2 start server.mjs --name ashare-panel
pm2 save && pm2 startup
# 前面挂 Nginx 反代 8137，加 basic auth 再对外
```

**GitHub**：仓库已发布在 <https://github.com/her1humor/daA>，克隆即用（无需构建）：

```bash
git clone https://github.com/her1humor/daA.git
cd daA && node server.mjs        # 打开 http://127.0.0.1:8137
```

自己 fork 后推分支：

```bash
git remote add upstream https://github.com/her1humor/daA.git
git push origin main
```

## 已知限制

- 只用公开接口，**没有 Level-2 逐笔和真实竞价数据**；「竞价」时段统计的是 09:25 就以涨停价成交（一字板 / 竞价封板）的家数，不等于竞价成交额或竞价强度。
- 情绪温度、周期、六战法都是本地阈值规则，不是任何机构的官方指标，也不预测涨跌。
- 非交易时段的数据是最近一个交易日快照；节假日（如国庆长假）会回退到节前最后一个交易日。
- 「大面」需要扫全部 A 股（56 页），冷启动约 3~5 秒，之后走 60 秒缓存（宽度最坏滞后 1 分钟）。
- 「对比昨日」依赖本服务自己攒的快照：`data/` 里没有上一交易日的文件时按钮不可用；快照只存当日 market 汇总，不回溯补齐历史。

## 许可

[MIT](LICENSE) © 2026 her1humor —— 可自由使用、修改、分发，保留版权声明即可。

## 免责声明

本项目只做数据展示与规则比对，不构成任何投资建议。数据来自第三方公开接口，可能有延迟或误差；据此交易的风险自负。
