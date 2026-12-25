# 飞翔的 AI 资讯站

[线上网站](https://yehloo-ai.github.io/ai-news-station/) · [日报归档](https://yehloo-ai.github.io/ai-news-station/daily/) · [来源与纠错](https://yehloo-ai.github.io/ai-news-station/about/) · [RSS](https://yehloo-ai.github.io/ai-news-station/feed.xml)

静态资讯站，保留 PC 侧栏与移动端五个入口：日报、精选、动态、大事记、工具库。不需要数据库或浏览器端跨域代理。

## 数据与更新

- 日报的唯一来源是 `data/daily/YYYY-MM-DD.json`。首页的 `daily-latest.json`、HTML 归档和分享图都由同一份快照生成。上游返回的日期必须与请求一致。
- 日报每天计划抓取三次；资讯频道每小时计划抓取。GitHub Actions 排程与上游发布均可能延迟，不承诺实时或准点。
- 精选是自动汇总，不代表逐条人工推荐。英文标题与摘要在构建端离线翻译成中文，按原文哈希缓存；卡片标注“机译”，保留原文字段与来源链接。翻译失败保留内容并标注“待翻译”，不把错误响应当译文。浏览器不发翻译请求。
- 抓取使用明确超时与 HTTP 检查，RSS/API 结构不符会记录失败；每个源保留上次有效结果。状态保存在 `data/source-health.json`，原始缓存保存在 `data/source-cache.json`。
- 全部动态按来源保留代表条目，再按时间补齐至 100 条。无公开日期的内容标为日期未标注，排行榜和工具目录不代表新品发布。Qwen、腾讯混元取自官方 GitHub 组织的新建公开仓库，字节 Seed 取中文博客，Replit 取官方更新日志，极客公园取 AI 新浪潮观察专栏，Meta AI 取自 Meta 新闻室的 AI 相关内容，Hacker News 使用 Algolia 的公开搜索接口。
- 部分官网采用专用 HTML 解析器。仅在 36Kr 的 RSS 成功返回但没有文章时读取公开首页。Hugging Face 博客超时可从官方 GitHub 博客原稿读取，微软云博客超时重试同站 RSS。访问受限、无有效内容或超时会在来源页标注，用户设备无需直接请求各源。
- 数据源返回错误、非预期页面或空结果不会被当成有效新资讯覆盖旧频道；故障可能影响覆盖范围，不代表网站已获得所有来源的最新内容。
- AIHOT 采集使用 `https://aihot.news/api/v1`（旧接口于 2026-10-31 停服）。日报读取 `report`，资讯读取 `items`，保留原文链接和归属信息；接口结构异常会明确报错或记录为源故障，不会覆盖有效缓存。空日报不伪造条目。
- 首页内嵌最近一期有效日报，与预渲染内容一同构建。数据请求失败时显示明确日期的保存版；无缓存请求最多重试一次，手动刷新绕过旧响应。该机制不能解决整个 GitHub Pages 域名无法连接，也不代表离线时获得了最新数据。
- 工具价格和地区信息不是实时计费查询，以官网为准。未核验的字段不要填写虚假的核验时间。

## 审核流程

模型、融资的自动抽取只进入 `data/model-candidates.json`、`data/funding-candidates.json`，不会自动发布。

审核候选时需要提供 `status: "approved"`、`reviewedBy`、`reviewedAt`（YYYY-MM-DD）、原文证据 `evidence`，以及规范化的 `entry`。模型事件类型支持 `release/update/preview/open-weights`；资本事件支持 `funding/debt/secondary/acquisition/ipo`，并用 `stage` 区分完成、协议宣布、IPO 申请等状态。IPO 申请未定价或并购未披露金额时，`amount`、`currency` 均为 null，不填零、不拿估值代替金额。

新候选的 `observedDate` 只是日报观察日期，不能直接用作正式 `entry.date`；发布日期以原始公告为准。抽取检查近 30 期和跨栏目模型发布，避免只有“模型”栏目才进入审核。审核人应如实填写，自动辅助核验不冒充人工审核。

本次官方来源核验保存在 `data/review/timeline-2026-11-03.json`，包括补录内容、证据和被更正的条目标识。可用 `node scripts/apply-timeline-review.mjs data/review/timeline-2026-11-03.json` 幂等应用，再运行 `npm run build`。未确认候选仍保留，不声称行业事件已完整覆盖。

`node scripts/merge-candidates.mjs` 只接受上述字段齐全的记录。按事件而不是只按公司去重；同公司的后续轮次可以新增。没有被接收的记录保留原因，不自动丢弃旧候选。

历史明显错配记录保存在 `data/review/`；其他历史自动记录显示待复核，不再自动标成里程碑。修正记录时应回到原文核对，不能仅凭标题猜测。

## 开发与检查

Node 22、Python 3.11。依赖版本在 lockfile / requirements.txt 中固定。

```sh
npm ci
python -m pip install -r requirements.txt
npm test
python -m unittest discover -s tests -p '*_test.py'
npx playwright install chromium webkit
TEST_WEBKIT=1 npm run test:browser
npm run build
python -m http.server 8765
```

打开 http://localhost:8765/。请通过 HTTP 服务预览；直接双击 `index.html` 的 file URL 不适用于 JSON fetch。

测试覆盖日期一致性、同源请求缓存、失败刷新、候选审核、跨时区排序、内部链接、PC/窄屏布局、快速日期切换、筛选恢复、返回导航、PNG 导出。浏览器测试默认屏蔽第三方请求，不能代替真实网络、微信或邮件送达测试。

## 文件结构

频道工作流安装 `requirements-translation.txt`，下载并校验固定版本 Argos en-zh 1.9 模型，再用 CTranslate2 在 CPU 上生成中文。约 68 MB 的模型保存在专用 GitHub Release 与 Actions 缓存，不进入源码历史、不增加网页下载体积。依赖或模型不可用时，现有译文仍从 `data/translations.json` 复用；模型准备失败会让任务明确报错，不把缓存回退冒充翻译服务正常。

本地回填已有频道（保留原 `updated` 时间）：

```sh
python -m pip install -r requirements-translation.txt
export TRANSLATE_MODEL_DIR=/tmp/ai-station-en-zh
python scripts/setup_translation.py
python scripts/translate_channels.py
```

模型来源：[Argos Translate](https://github.com/argosopentech/argos-translate)；推理方式：[CTranslate2](https://opennmt.net/CTranslate2/quickstart.html)。模型原样再分发，原始 OPUS 模型采用 CC-BY 4.0；保留包内署名以及 Release 中对 Jorg Tiedemann 和 Santhosh Thottingal、EAMT 2020 论文的归属说明。机器翻译可能误译术语，不等同于内容事实审核；纠正译文时同时更新原文哈希对应的缓存。

- `index.html`：静态壳、预渲染日报、元信息。
- `assets/station-core.js`：前后端共享的 schema、安全输出、日期和缓存工具。
- `assets/app.js`：现有导航、视图与交互。历史隐藏频道尚未删除，避免破坏旧依赖。
- `assets/station-base.css`、`station.css`：原有样式及修复层，可分别缓存。
- `daily-share/`：按日期读取快照，导出 PNG，按浏览器能力提供系统分享。
- `scripts/`：采集、构建、审核合并、验证与受控提交。
- `tests/`：Node/Python 单元测试和 Playwright 回归。

## 发布与统计

写回数据的工作流使用同一并发组、明确的文件范围、发布前验证和非强制 rebase/push。人工代码提交触发回归检查；GitHub Pages 的实际部署结果以 Actions 为准。

`admin.html` 仅链接到 Umami/百度统计的真实登录页。前端口令不构成权限保护，`data/stats.json` 不再包含统计数据，定时公开导出已停止。手动统计脚本要求输出到仓库外，切勿提交到公开站点。此前已公开的历史提交不会因这次修改自动消失；需要单独评估历史清理和服务商分享权限。

[本次修复记录与边界](docs/REPAIR-2026-09-16.md)

### 日报选题时如何核验

以 `data/all.json` 的 `items` 为候选，结合 `data/official.json`、`data/design.json`，按原文 URL 跨频道去重，再对同一事件人工归并。通过 `sourceFeed` 关联 `data/source-health.json` 中的 `url`，检查 `status`、`lastSuccessAt`、`alternate` 和条目的 `fromCache`。未更新的旧快照可能没有这些字段。不要把文件的 `updated`、健康检查时间或缓存读取时间当作新闻发布时间。

`datePrecision` 为 `timestamp` 时按 `pubDate` 的时区换算。零时日期保守标为 `day`，需核实原文时分。未知时间标为 `unknown`，仓库创建时间为 `repository-created`，两者不可直接推断为当日发布。标题、摘要可切换回原文核对。频道健康不代表每条外链都能访问，正式入选前仍须打开原文核查日期、事实及独立证据。
