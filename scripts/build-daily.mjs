// 生成 AI 日报静态页 + 站点 sitemap，供搜索引擎与 AI 引擎抓取
// 数据源：AI HOT API（与站内日报频道同源）；历史数据缓存在 data/daily/*.json，
// 即使 API 只保留近 10 天，已生成的日报页也会永久存档。

import { writeFileSync, mkdirSync, readdirSync, readFileSync, existsSync, renameSync } from 'node:fs';
import core from '../assets/station-core.js';

import {checkEdition, retry, shanghai} from './daily-sync.mjs';

const SITE = 'https://yehloo-ai.github.io/ai-news-station';
const AIHOT = 'https://aihot.news/api/v1';
const FETCH_DAYS = 10;
const HEADERS = {
  'Accept': 'application/json',
  'User-Agent': `ai-news-station/1.0 (+${SITE})`,
};

// 北京时间日期（UTC+8）
const started = Date.now();
function bjDate(offsetDays = 0) {
  return new Date(started + 8 * 3600e3 + offsetDays * 86400e3).toISOString().slice(0, 10);
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function fetchDaily(date) {
  const path = `/dailies/${date}`;
  try {
    const res = await fetch(`${AIHOT}${path}`, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
    if (res.status === 404) {
      console.warn(`::warning::Daily ${date}: upstream has no report (HTTP 404)`);
      return null;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    const report = payload?.report;
    if (payload?.schemaVersion === 1 && report?.date === date && Array.isArray(report.sections)
        && report.sections.every(section => typeof section?.label === 'string' && Array.isArray(section.items) && !section.items.length)) {
      console.log(`Daily ${date}: upstream published an empty report; not creating a news edition`);
      return null;
    }
    const data = core.normalizeDailyResponse(payload, date);
    if (!data) throw new Error(`Unusable v1 report: date=${payload?.report?.date || 'missing'}, schemaVersion=${payload?.schemaVersion ?? 'missing'}`);
    return data;
  } catch (error) {
    throw new Error(`Daily ${date} fetch failed: ${error.message}`, {cause: error});
  }
}

// ── 1. 拉取近 N 天数据，缓存到 data/daily/ ──
mkdirSync('data/daily', { recursive: true });
const today = bjDate(0);
const corrections = [];
const online = !process.argv.includes('--offline');
if (online) {
  const previous = ['data/daily-latest.json', `data/daily/${today}.json`]
    .filter(path => existsSync(path)).map(path => JSON.parse(readFileSync(path, 'utf8')));
  try {
    const edition = await retry(async () => checkEdition(await fetchDaily(today), today, previous));
    checkEdition(edition, shanghai().date, previous);
    const path = `data/daily/${today}.json`;
    writeFileSync(path + '.tmp', JSON.stringify(edition, null, 2) + '\n');
    renameSync(path + '.tmp', path);
  } catch (error) {
    console.error(`::error::Shanghai daily expected ${today}, retained ${previous[0]?.date ?? 'none'}: ${error.message}`);
    throw error;
  }
}
for (const file of readdirSync('data/daily').filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))) {
  const data = JSON.parse(readFileSync(`data/daily/${file}`, 'utf8'));
  if (core.validSnapshot(data, file.slice(0, 10))) continue;
  mkdirSync('data/review/daily', { recursive: true });
  const backup = `data/review/daily/${file}`;
  if (existsSync(backup)) throw new Error(`Review backup already exists: ${backup}`);
  renameSync(`data/daily/${file}`, backup);
  corrections.push({requested: file.slice(0, 10), actual: core.validSnapshot(data) ? data.date : null});
  console.warn(`::warning::Quarantined invalid archive ${file}`);
}
for (let i = 1; online && i < FETCH_DAYS; i++) {
  const date = bjDate(-i);
  const cachePath = `data/daily/${date}.json`;
  if (existsSync(cachePath)) continue;
  const data = await fetchDaily(date).catch(error => {
    console.warn('::warning::' + error.message);
    return null;
  });
  if (data) {
    writeFileSync(cachePath, JSON.stringify(data, null, 2) + '\n');
    console.log(`fetched ${date}: ${data.sections.reduce((n, s) => n + (s.items?.length || 0), 0)} items`);
  } else {
    console.log(`skip ${date}: no data`);
  }
}

// ── 2. 从缓存渲染所有日报页 ──
const dates = readdirSync('data/daily').filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
  .map((f) => f.slice(0, 10)).sort().reverse();
if (online && dates[0] !== today) throw new Error("Unexpected archive date " + dates[0]);

const PAGE_CSS = `
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif;
    background:#f4f6f8; color:#111827; line-height:1.7; }
  .wrap { max-width:760px; margin:0 auto; padding:28px 18px 60px; }
  .top { font-size:13px; margin-bottom:18px; }
  .top a { color:#6b7280; text-decoration:none; }
  .top a:hover { color:#d92b2b; }
  h1 { font-size:24px; margin-bottom:6px; }
  .sub { font-size:13px; color:#6b7280; margin-bottom:24px; }
  h2 { font-size:16px; margin:28px 0 12px; padding-left:10px; border-left:3px solid #d92b2b; }
  article { background:#fff; border:1px solid #e5e7eb; border-radius:10px; padding:14px 16px; margin-bottom:10px; }
  article h3 { font-size:15px; margin-bottom:6px; }
  article h3 a { color:#111827; text-decoration:none; }
  article h3 a:hover { color:#d92b2b; }
  article p { font-size:13.5px; color:#4b5563; }
  .src { font-size:12px; color:#6b7280; margin-top:6px; }
  .nav { display:flex; justify-content:space-between; margin-top:32px; font-size:13px; }
  .nav a { color:#d92b2b; text-decoration:none; }
  ul.archive { list-style:none; }
  ul.archive li { background:#fff; border:1px solid #e5e7eb; border-radius:10px; margin-bottom:8px; }
  ul.archive a { display:block; padding:12px 16px; color:#111827; text-decoration:none; font-size:14px; }
  ul.archive a:hover { color:#d92b2b; }
  ul.archive .count { color:#9ca3af; font-size:12px; margin-left:8px; }
  footer { margin-top:40px; font-size:12px; color:#9ca3af; text-align:center; }
  footer a { color:#6b7280; }
`;

function pageShell({ title, description, canonical, body, jsonLd }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="article">
<meta property="og:image" content="${SITE}/assets/share-cover.png">
<link rel="icon" href="${SITE}/assets/favicon.svg" type="image/svg+xml">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
<style>${PAGE_CSS}</style>${body.includes('<article>') ? '\n<link rel="stylesheet" media="(max-width: 768px)" href="../assets/daily-reading.css">' : body.includes('class="archive"') ? '\n<link rel="stylesheet" media="(max-width: 768px)" href="../assets/daily-reading.css">\n<script defer src="../assets/archive-mobile.js"></script>' : ''}
</head>
<body>
<div class="wrap">
<div class="top"><a href="${SITE}/">← 飞翔的AI资讯站</a> · <a href="${SITE}/daily/">日报存档</a></div>
${body}
<footer>由 <a href="${SITE}/">飞翔的AI资讯站</a> 自动整理 · <a href="${SITE}/about/">来源与纠错</a></footer>
</div>
</body>
</html>
`;
}

// Keep archived text and source destinations intact on desktop.
function articleText(item) {
  const source = core.safeURL(item.sourceUrl);
  const link = (href, label) => href ? `<a href="${esc(href)}" rel="noopener" target="_blank">${esc(label)}</a>` : esc(label);
  const bare = text => /^https?:\/\/\S+$/i.test(String(text || '').trim()) && core.safeURL(text);
  const titleUrl = bare(item.title);
  const summaryUrl = bare(item.summary);
  const title = link(source, item.title);
  const summary = esc(item.summary);
  const mobile = html => `<span hidden class="mobile-reading">${html}</span>`;
  const desktop = html => `<span class="desktop-reading">${html}</span>`;
  const references = [...new Set([titleUrl, summaryUrl])].filter(url => url && url !== source);
  const links = references.map(url => mobile(link(url, '查看引用 · ' + new URL(url).hostname + ' ↗'))).join(' ');
  return `<h3>${titleUrl ? desktop(title) + mobile(link(source, '查看 ' + (item.sourceName || new URL(titleUrl).hostname) + ' 原文 ↗')) : title}</h3>
<p>${summaryUrl ? desktop(summary) : summary}${links}</p>`;
}

function renderDay(date, data, prev, next) {
  const items = data.sections.flatMap((s) => s.items || []);
  const description = `${date} AI日报（${items.length} 条）：` +
    items.slice(0, 3).map((i) => i.title).join('；').slice(0, 130);

  let body = `<h1>AI 日报速览 · ${date}</h1>
<div class="sub">共 ${items.length} 条 · 自动整理 · <a href="../daily-share/?date=${date}">分享长图</a></div>`;

  const lead = typeof data.lead === 'string' ? data.lead : data.lead?.leadParagraph || data.lead?.title;
  if (lead) body += `<details hidden class="mobile-reading"><summary>本期导读</summary><p>${esc(lead)}</p></details>
<p class="desktop-reading" style="font-size:14px;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px 16px;margin-bottom:8px;">${esc(lead)}</p>`;

  for (const sec of data.sections) {
    if (!sec.items?.length) continue;
    body += `<h2>${esc(sec.label)}</h2>`;
    for (const it of sec.items) {
      body += `<article>
${articleText(it)}
<div class="src">来源：${esc(it.sourceName || '未知')}</div>
</article>`;
    }
  }

  for (const fl of data.flashes || []) {
    const t = typeof fl === 'string' ? fl : fl.title || fl.text || '';
    if (t) body += `<article><p>⚡ ${esc(t)}</p></article>`;
  }

  body += `<div class="nav">
<span>${prev ? `<a href="${prev}.html">← ${prev}</a>` : ''}</span>
<span>${next ? `<a href="${next}.html">${next} →</a>` : ''}</span>
</div>`;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: `AI 日报 ${date}`,
    datePublished: date,
    inLanguage: 'zh-CN',
    description,
    author: { '@type': 'Organization', name: '飞翔的AI资讯站', url: `${SITE}/` },
    mainEntityOfPage: `${SITE}/daily/${date}.html`,
  };

  return pageShell({
    title: `AI日报 ${date}：今日AI行业大事汇总 | 飞翔的AI资讯站`,
    description,
    canonical: `${SITE}/daily/${date}.html`,
    body,
    jsonLd,
  });
}

mkdirSync('daily', { recursive: true });
dates.forEach((date, i) => {
  const data = JSON.parse(readFileSync(`data/daily/${date}.json`, 'utf8'));
  const prev = dates[i + 1] || null; // 更早一天
  const next = dates[i - 1] || null; // 更晚一天
  writeFileSync(`daily/${date}.html`, renderDay(date, data, prev, next));
});
for (const correction of corrections) {
  if (dates.includes(correction.requested)) continue;
  const actual = dates.includes(correction.actual) ? correction.actual : null;
  writeFileSync(`daily/${correction.requested}.html`, pageShell({
    title: `日报日期更正 · ${correction.requested}`, description: '本期原有归档日期错误，现已更正。',
    canonical: `${SITE}/daily/${actual ? actual + '.html' : ''}`,
    body: `<h1>日报日期已更正</h1><p>${esc(correction.requested)} 的原归档日期与内容不一致，已停止展示错日内容。</p>${actual ? `<p><a href="${actual}.html">查看正确期号：${actual}</a></p>` : '<p><a href="./">查看有效归档</a></p>'}`
  }));
}

// ── 3. 存档索引页 ──
const archiveItems = dates.map((date) => {
  const data = JSON.parse(readFileSync(`data/daily/${date}.json`, 'utf8'));
  const n = data.sections.reduce((s, x) => s + (x.items?.length || 0), 0);
  return `<li><a href="${date}.html">AI 日报 · ${date}<span class="count">${n} 条</span></a></li>`;
}).join('\n');

writeFileSync('daily/index.html', pageShell({
  title: 'AI 日报存档 — 每日 AI 行业大事汇总 | 飞翔的AI资讯站',
  description: '飞翔的AI资讯站每日自动汇总 AI 行业重要动态：产品发布、行业新闻、论文研究、技巧观点，按日期存档，可追溯查阅。',
  canonical: `${SITE}/daily/`,
  body: `<h1>AI 日报存档</h1>
<div class="sub">每日自动汇总 AI 行业大事，持续更新 · 共 ${dates.length} 期</div>
<ul class="archive">
${archiveItems}
</ul>`,
  jsonLd: {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'AI 日报存档',
    inLanguage: 'zh-CN',
    url: `${SITE}/daily/`,
  },
}));

// ── 3.5 日期索引：站内日报频道用它发现永久存档 ──
if (!dates.length) throw new Error('No valid daily snapshots; refusing to publish an empty archive');
writeFileSync('data/daily-latest.json', readFileSync(`data/daily/${dates[0]}.json`, 'utf8'));
const latest = JSON.parse(readFileSync('data/daily-latest.json','utf8'));
const prerender = '<!-- prerender:start -->\n<h1>AI 日报速览</h1><p>' + esc(latest.date) +
  ' · <a href="daily/' + latest.date + '.html">完整日报</a> · <a href="daily/">历史存档</a></p>' +
  latest.sections.map(section => '<section><h2>' + esc(section.label) + '</h2><ul>' +
    section.items.map(item => '<li><a href="' + esc(core.safeURL(item.sourceUrl)) + '" rel="noopener">' +
      esc(item.title) + '</a></li>').join('') + '</ul></section>').join('') + '\n<!-- prerender:end -->';
const home = readFileSync('index.html','utf8');
if (!home.includes('<!-- prerender:start -->')) throw new Error('Missing homepage prerender marker');
const snapshot = '<script id="dailySnapshot" type="application/json">' + JSON.stringify(latest).replace(/</g, '\\u003c') + '</script>';
const rendered = home.replace(/<!-- prerender:start -->[\s\S]*?<!-- prerender:end -->/,prerender);
writeFileSync('index.html', rendered.includes('id="dailySnapshot"')
  ? rendered.replace(/<script id="dailySnapshot" type="application\/json">[\s\S]*?<\/script>/, () => snapshot)
  : rendered.replace('<script src="assets/station-core.js', () => snapshot + '\n<script src="assets/station-core.js'));
writeFileSync('data/daily-index.json', JSON.stringify(
  dates.map((date) => {
    const data = JSON.parse(readFileSync(`data/daily/${date}.json`, 'utf8'));
    return { date, count: data.sections.reduce((s, x) => s + (x.items?.length || 0), 0) };
  })
) + '\n');

// ── 4. sitemap.xml + robots.txt ──
const urls = [
  { loc: `${SITE}/`, freq: 'hourly', pri: '1.0' },
  { loc: `${SITE}/daily/`, freq: 'daily', pri: '0.9' },
  { loc: `${SITE}/timeline/`, freq: 'weekly', pri: '0.9' },
  { loc: `${SITE}/funding/`, freq: 'weekly', pri: '0.9' },
  { loc: `${SITE}/tools/`, freq: 'weekly', pri: '0.9' },
  ...dates.map((d) => ({ loc: `${SITE}/daily/${d}.html`, freq: d === today ? 'daily' : 'monthly', pri: '0.7', date: d })),
];
writeFileSync('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${u.loc}</loc>${u.date ? `<lastmod>${u.date}</lastmod>` : `<lastmod>${today}</lastmod>`}<changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`).join('\n')}
</urlset>
`);

writeFileSync('robots.txt', `User-agent: *
Allow: /

Sitemap: ${SITE}/sitemap.xml
`);

console.log(`generated: ${dates.length} 日报页 + 存档页 + sitemap（${urls.length} URL）`);
