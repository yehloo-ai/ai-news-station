"""
飞翔的AI资讯站 — 数据生成脚本
每 2 小时运行，生成各频道 JSON + 全站 feed.xml
输出：data/featured.json, data/official.json, data/videos.json,
      data/products.json, data/design.json, data/all.json, feed.xml
"""

import requests
import feedparser
import json
import os
import re
import hashlib
from pathlib import Path
from html import unescape
from urllib.parse import urlparse, urljoin, unquote, parse_qsl, urlencode
from datetime import datetime, timezone
from email.utils import format_datetime, parsedate_to_datetime
from xml.sax.saxutils import escape

# ── 路径 ──────────────────────────────────────────────
ROOT = os.path.dirname(os.path.dirname(__file__))
DATA_DIR = os.path.join(ROOT, 'data')
os.makedirs(DATA_DIR, exist_ok=True)

def read_json(filename, fallback):
    try:
        with open(os.path.join(DATA_DIR, filename), encoding='utf-8') as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return fallback

SOURCE_CACHE = read_json('source-cache.json', {})
TRANSLATIONS = read_json('translations.json', {})
SOURCE_HEALTH = {}
RUN_CACHE = {}

# Translation runs on the data writer, never on a visitor's device.
# Exact, reviewed headlines take precedence over cached machine translations.
with Path(__file__).with_name('reviewed_titles.json').open(encoding='utf-8') as reviewed:
    REVIEWED_TITLES = json.load(reviewed)
NAME_SOURCES = {'GitHub Trending', 'Futurepedia', 'Product Hunt', 'Kimi', '智谱', 'WaytoAGI'}

TRANSLATOR = None
TRANSLATION_UNAVAILABLE = False

def is_english(text):
    if not text or re.search(r'[\u3400-\u9fff]', text):
        return False
    alpha = sum(1 for c in text if c.isalpha())
    if alpha == 0:
        return False
    latin = sum(1 for c in text if c.isascii() and c.isalpha())
    return latin >= 3 and latin / alpha > 0.7

def translation_text(text):
    text = unescape(re.sub(r'<[^>]+>', ' ', text or ''))
    text = re.sub(r'^arXiv:\S+\s+Announce Type:.*?Abstract:\s*', '', text, flags=re.S)
    return re.sub(r'\s+', ' ', text).strip()

def valid_translation(result, original):
    return isinstance(result, str) and result != original and bool(re.search(r'[\u3400-\u9fff]', result)) and not re.search(r'<[^>]+>|[\u2581\u2047]', result)

def translation_terms(result, original):
    result = result.replace('\u2581', ' ').strip()
    # Disambiguate recurring AI terms; keep corrections conditional on the source.
    terms = [
        (r'\bAI\b', '大赦国际', '人工智能'),
        (r'causal', '致病', '因果'),
        (r'multimodal', '多式联运', '多模态'),
        (r'\bagents?\b', '代理商', '智能体'),
        (r'\bagents?\b', '特工', '智能体'),
        (r'\bQwen', 'Quen', 'Qwen'),
        (r'\bAirtable\b', '气表', 'Airtable'),
        (r'\bAirtable\b', '空表', 'Airtable'),
        (r'\bChatGPT\b', '聊天GPT', 'ChatGPT'),
        (r'\bLovable\b', '可爱的', 'Lovable'),
        (r'\bpull requests?\b', '拉动请求', '拉取请求'),
        (r'\bgenerative\b', '基因人工智能', '生成式人工智能'),
        (r'\btransformers?\b', '变形器', 'Transformer'),
        (r'reinforcement learning', '加强学习', '强化学习'),
        (r'\bpolic(?:y|ies)\b', '政策', '策略'),
        (r'few-shot', '极少的热降解', '少样本性能下降'),
        (r'embodied agents', '健康人员', '具身智能体'),
    ]
    for pattern, wrong, correct in terms:
        if re.search(pattern, original, re.I):
            result = result.replace(wrong, correct)
    return result.replace('人工智能智能体', 'AI 智能体').replace('云代理公司', '云端智能体')

def translate_offline(text):
    global TRANSLATOR
    if TRANSLATOR is None:
        import ctranslate2
        import sentencepiece
        directory = Path(os.environ['TRANSLATE_MODEL_DIR'])
        engine = ctranslate2.Translator(str(directory / 'model'), device='cpu', compute_type='int8', intra_threads=2)
        tokenizer = sentencepiece.SentencePieceProcessor(model_file=str(directory / 'sentencepiece.model'))
        TRANSLATOR = (engine, tokenizer)
    engine, tokenizer = TRANSLATOR
    # Bound input chunks without silently truncating longer source summaries.
    text = re.sub(r'\bAI\b', 'artificial intelligence', text)
    tokens = tokenizer.encode(text, out_type=str)
    chunks = [tokens[i:i + 160] for i in range(0, len(tokens), 160)]
    results = engine.translate_batch(chunks, beam_size=4, max_decoding_length=512)
    return ''.join(tokenizer.decode(result.hypotheses[0]) for result in results).strip()

def translate_one(text):
    global TRANSLATION_UNAVAILABLE
    key = hashlib.sha256(text.encode('utf-8')).hexdigest()
    if valid_translation(TRANSLATIONS.get(key), text):
        return translation_terms(TRANSLATIONS[key], text)
    if TRANSLATION_UNAVAILABLE:
        return ''
    try:
        result = translate_offline(translation_text(text))
        if isinstance(result, str):
            result = translation_terms(result, text)
        if valid_translation(result, text):
            TRANSLATIONS[key] = result
            return result
    except Exception as error:
        TRANSLATION_UNAVAILABLE = True
        print(f'::warning::Offline translation unavailable ({type(error).__name__}); keeping cached translations and original text')
    return ''

def translate_items_en(items):
    translated = pending = 0
    for item in items:
        remaining = []
        for field, flag in [('title', '_translated'), ('description', '_descTranslated')]:
            original = item.get(field, '')
            if field == 'title' and original in REVIEWED_TITLES:
                item['titleOriginal'] = original
                item['title'] = REVIEWED_TITLES[original]
                item['_translated'] = True
                translated += 1
                continue
            if field == 'title' and item.get('source') in NAME_SOURCES:
                continue
            if not is_english(translation_text(original)):
                continue
            zh = translate_one(original)
            if zh:
                item[field + 'Original'] = original
                item[field] = zh
                item[flag] = True
                translated += 1
            else:
                remaining.append(field)
                pending += 1
        if remaining:
            item['translationPending'] = remaining
        else:
            item.pop('translationPending', None)
    if translated or pending:
        print(f'  翻译字段：{translated} 完成，{pending} 待处理')
    return {'translated': translated, 'pending': pending}

# ── 常量 ──────────────────────────────────────────────
SITE_URL  = 'https://yehloo-ai.github.io/ai-news-station/'
FEED_URL  = 'https://yehloo-ai.github.io/ai-news-station/feed.xml'
TIMEOUT   = 20
HEADERS   = {'User-Agent': 'Mozilla/5.0 (compatible; FeixiangBot/1.0)'}

# ── 数据源定义 ────────────────────────────────────────
MODEL = {
    'DeepSeek': 'https://api-docs.deepseek.com/updates/',
    'Qwen': 'https://api.github.com/orgs/QwenLM/repos?sort=created&per_page=15',
    '智谱': 'https://docs.z.ai/release-notes/new-released',
    'Kimi': 'https://www.kimi.com/blog',
    '字节Seed': 'https://seed.bytedance.com/sitemap.xml',
    '腾讯混元': 'https://api.github.com/orgs/Tencent-Hunyuan/repos?sort=created&per_page=15',
    'MiniMax': 'https://www.minimax.io/news',
    '可灵': 'https://www.klingai.com/global/blog',
    'Google Labs': 'https://blog.google/technology/google-labs/rss/',
    'Anthropic Engineering': 'https://www.anthropic.com/engineering',
}
DESIGN = {
    'Figma Blog': 'https://www.figma.com/blog/feed/atom.xml',
    'Adobe Blog': 'https://blog.adobe.com/en/query-index.json',
    'Google Design': 'https://design.google/sitemap.xml',
    'Framer updates': 'https://www.framer.com/updates/',
    'Webflow': 'https://webflow.com/blog/rss.xml',
    'Canva Newsroom': 'https://www.canva.com/newsroom/rss/',
    'NNGroup': 'https://www.nngroup.com/feed/rss/',
}
PRODUCT = {
    'Cursor': 'https://cursor.com/changelog/rss.xml',
    'Vercel': 'https://vercel.com/atom',
    'Lovable': 'https://lovable.dev/blog',
    'Replit': 'https://docs.replit.com/updates/',
    'LangChain': 'https://www.langchain.com/blog/rss.xml',
    'GitHub Trending': 'https://github.com/trending',
    'Product Hunt': 'https://www.producthunt.com/feed',
    'There’s An AI For That': 'https://theresanaiforthat.com/rss/',
    'Futurepedia': 'https://www.futurepedia.io/discover?sort=new',
}
DISCOVERY = {
    'Hacker News': 'https://hn.algolia.com/api/v1/search_by_date?tags=story&query=AI',
    'Hugging Face Papers': 'https://huggingface.co/api/daily_papers',
    'Artificial Analysis': 'https://artificialanalysis.ai/articles',
    'WaytoAGI': 'https://www.waytoagi.com/p/',
}

# Select only post links, excluding navigation, category pages and empty image links.
CARDS = {
    'Kimi': 'a[href^="/en/blog/"]',
    'MiniMax': 'a[href^="/blog/"], a[href^="/news/"]',
    '可灵': 'a[href^="/blog/"]',
    'Framer updates': 'a[href*="updates/"]',
    'Lovable': 'a[href^="/blog/"]',
    'Anthropic Engineering': 'main a[href^="/research/"]:not([href*="/team/"]), main a[href^="/engineering/"]',
    'Anthropic': 'main a[href^="/news/"]:has(h3), main a[href^="/news/"]:has(h2)',
    'Artificial Analysis': 'a[href^="/articles/"]',
    'Futurepedia': 'a[href^="/tool/"]',
    'WaytoAGI': 'a.poster[href^="/p/model-archive/"]',
    'GitHub Trending': 'article.Box-row h2 a',
}
AI_TOPIC = re.compile(r'(?<![a-z])(?:ai|llms?|gpt|agents?|claude|gemini|llama|meta ai)(?![a-z])|machine learning|artificial intelligence|generative|neural|diffusion|人工智能|大模型', re.I)

def entry(title, link, date=None, summary=''):
    return dict(title=title, link=link, published=date, summary=summary or '')

HF_INDEX = 'https://api.github.com/repos/huggingface/blog/contents/_blog.yml'

def public_get(url, timeout=TIMEOUT):
    response = requests.get(url, timeout=timeout, headers=HEADERS)
    response.raise_for_status()
    return response

def hf_posts():
    """Use the publisher's Markdown originals if the blog feed times out."""
    import base64
    import yaml
    def read_file(url):
        return base64.b64decode(public_get(url, 8).json()['content']).decode('utf-8')
    index = yaml.safe_load(read_file(HF_INDEX))
    posts = []
    for record in reversed(index[-5:]):
        slug = record.get('local', '')
        if not re.fullmatch(r'[a-zA-Z0-9_-]+', slug):
            continue
        raw = read_file(HF_INDEX.rsplit('/', 1)[0] + '/' + slug + '.md')
        header = raw.split('---', 2)
        if len(header) == 3:
            title = yaml.safe_load(header[1]).get('title')
            if title:
                posts.append(entry(title, 'https://github.com/huggingface/blog/blob/main/' + slug + '.md',
                                   record.get('date')))
        if len(posts) == 3:
            break
    return posts

def seed_posts(response):
    import xml.etree.ElementTree as ET
    from bs4 import BeautifulSoup
    posts = []
    for node in ET.fromstring(response.content):
        link = node.findtext('{*}loc', '')
        if not link.startswith('https://seed.bytedance.com/blog/'):
            continue
        page = public_get(link.replace('/blog/', '/zh/blog/'), 10)
        doc = BeautifulSoup(page.content.decode('utf-8'), 'html.parser')
        heading = doc.select_one('h1')
        if heading:
            date = re.search(r'(\d{4}) 年 (\d{1,2}) 月 (\d{1,2}) 日', doc.get_text(' ', strip=True))
            posts.append(entry(heading.get_text(strip=True), page.url,
                               '-'.join(date.groups()) if date else None))
        if len(posts) == 3:
            break
    return posts

def read_entries(name, url, response):
    from bs4 import BeautifulSoup
    if name == '字节Seed':
        return seed_posts(response)
    if name == '极客公园':
        doc = BeautifulSoup(response.content.decode('utf-8'), 'html.parser')
        return [entry(h.get_text(strip=True), urljoin(url, h.parent['href']), None,
                      h.find_parent('article').p.get_text(strip=True) if h.find_parent('article').p else '')
                for h in doc.select('article a[href^="/news/"] > h3')]
    if name == 'Replit':
        doc = BeautifulSoup(response.content.decode('utf-8'), 'html.parser')
        date = re.search(r'/updates/(\d{4}/\d{2}/\d{2})/', response.url)
        return [entry(h.get_text(' ', strip=True), response.url + '#' + h['id'],
                      date[1] if date else None, h.find_next_sibling('p').get_text(' ', strip=True)
                      if h.find_next_sibling('p') else '') for h in doc.select('#content h3[id]')]
    if url.startswith('https://api.github.com/orgs/'):
        return [entry('开源项目 · ' + r['full_name'], r['html_url'], r['created_at'], r['description'])
                for r in response.json() if not r['fork'] and not r['archived']]
    if name == 'Hacker News':
        return [entry(r['title'], safe_url(r.get('url')) or 'https://news.ycombinator.com/item?id=' + r['objectID'], r['created_at'])
                for r in response.json()['hits'] if AI_TOPIC.search(r.get('title') or '')]
    if name == 'Hugging Face Papers':
        return [entry(r['paper']['title'], 'https://huggingface.co/papers/' + r['paper']['id'],
                      r.get('publishedAt'), r['paper'].get('summary')) for r in response.json()]
    if name == 'Adobe Blog':
        posts = []
        for row in response.json()['data']:
            match = re.match(r'/en/publish/(\d{4}/\d{2}/\d{2})/', row['path'])
            if match and row.get('title'):
                posts.append(entry(row['title'], urljoin(url, row['path']), match[1], row.get('description')))
        return sorted(posts, key=lambda p: p['published'], reverse=True)
    if name == 'Google Design':
        import xml.etree.ElementTree as ET
        posts = []
        for node in ET.fromstring(response.content):
            link = node.findtext('{*}loc', '')
            if link.startswith('https://design.google/library/'):
                # Sitemap timestamps describe edits, not publication dates.
                title = unquote(link.rstrip('/').split('/')[-1]).replace('-', ' ')
                posts.append((node.findtext('{*}lastmod', ''), entry(title, link)))
        latest = [post for _, post in sorted(posts, key=lambda pair: pair[0], reverse=True)[:4]]
        for post in latest:
            page = requests.get(post['link'], headers=HEADERS, timeout=TIMEOUT)
            page.raise_for_status()
            meta = BeautifulSoup(page.content, 'html.parser').select_one('meta[property="og:title"]')
            if meta and meta.get('content'):
                post['title'] = meta['content']
        return latest
    if 'youtube.com/' in url or (name not in CARDS and name not in ('智谱', 'DeepSeek')):
        feed = feedparser.parse(response.content)
        if name == '36Kr' and not feed.entries:
            # The RSS endpoint sometimes returns an HTML landing page with HTTP 200.
            page = requests.get('https://36kr.com/', headers=HEADERS, timeout=TIMEOUT)
            page.raise_for_status()
            doc = BeautifulSoup(page.content.decode('utf-8'), 'html.parser')
            return [entry(a.get_text(' ', strip=True), urljoin(page.url, a['href']))
                    for a in doc.select('a[href^="/p/"]') if len(a.get_text(strip=True)) >= 6]
        if name == 'Meta AI':
            return [e for e in feed.entries if AI_TOPIC.search(e.get('title','') + ' ' + e.get('summary',''))]
        return feed.entries

    doc = BeautifulSoup(response.content.decode('utf-8'), 'html.parser')
    if name == 'DeepSeek':
        return [entry(h.get_text(strip=True).strip('\u200b'), url + '#' + h['id'],
                      h.find_previous('h2').text.strip('\u200b').removeprefix('Date: '))
                for h in doc.select('article h3[id]') if h.find_previous('h2')]
    if name == '智谱':
        return [entry(parts[1], url + '#' + node['id'], node['id'], ' '.join(parts[2:]))
                for node in doc.select('.update[id]') if len(parts := list(node.stripped_strings)) > 1]
    posts = []
    for card in doc.select(CARDS[name]):
        title = (card.select_one('h2,h3,h4,b') or card).get_text(' ', strip=True)
        if not title or title.lower() in ('view details', 'read more'):
            continue
        summary = card.select_one('p') or (card.select_one('span:last-child') if name == 'WaytoAGI' else None)
        if name == 'GitHub Trending':
            summary = card.find_parent('article').select_one('p')
            if not AI_TOPIC.search(title + ' ' + (summary.text if summary else '')):
                continue
        time_node = card.select_one('time')
        if name in ('Anthropic Engineering', 'Anthropic'):
            container = card.find_parent(['article','li']) or card.parent
            time_node = container.select_one('time')
        date = (time_node.get('datetime') or time_node.get_text(strip=True)) if time_node else None
        if name == '可灵':
            match = re.search(r'[A-Z][a-z]{2} \d{1,2}, \d{4}$', card.get_text(' ', strip=True))
            if not match:  # Skip featured banners without a date.
                continue
            date = match[0]
        posts.append(entry(title, urljoin(response.url, card['href']), date,
                           summary.get_text(' ', strip=True) if summary else ''))
    return posts

def valid_title(text):
    return bool(re.search(r'\w', text)) and not re.fullmatch(
        r'(?:https?://\S+|untitled|undefined|null|none|n/a|loading[.…]*|access denied|just a moment[.…]*|无标题|暂无标题|加载中[.…]*|403 forbidden|404 not found)', text.strip(), re.I)

def collect_group(group, category, official=False):
    result = []
    for name, url in group.items():
        for item in fetch_rss(name, url, '#5579c6', 4):
            item['official'] = official
            if category:
                item['_aiCat'] = category
            result.append(item)
    return result

def diverse(items, limit):
    ordered = sort_items(dedupe(items))
    first = {}
    for item in ordered:
        first.setdefault((item.get('source'), item.get('category') == 'video'), item)
    return sort_items(dedupe(list(first.values()) + ordered)[:limit])

OFFICIAL_SOURCES = [
    ('OpenAI',       'https://openai.com/blog/rss.xml',          '#10a37f'),
    ('Anthropic',    'https://www.anthropic.com/news',            '#d97706'),
    ('DeepMind',     'https://deepmind.google/blog/rss.xml',      '#4285f4'),
    ('HuggingFace',  'https://huggingface.co/blog/feed.xml',     '#ff9d00'),
    ('Meta AI',      'https://about.fb.com/news/feed/',            '#1877f2'),
    ('Microsoft Cloud', 'https://www.microsoft.com/en-us/microsoft-cloud/blog/feed/', '#00a1f1'),
    ('Google AI',    'https://blog.google/technology/ai/rss/',   '#ea4335'),
]

VIDEO_SOURCES = [
    ('OpenAI',           'https://www.youtube.com/feeds/videos.xml?channel_id=UCXZCJLdBC09xxGZ6gcdrc6A', '#10a37f'),
    ('DeepMind',         'https://www.youtube.com/feeds/videos.xml?channel_id=UCP7jMXSY2xbc3KCAE0MHQ-A', '#4285f4'),
    ('Anthropic',        'https://www.youtube.com/feeds/videos.xml?channel_id=UCrDwWp7EBBv4NwvScIpBDOA', '#c75b39'),
    ('Two Minute Papers','https://www.youtube.com/feeds/videos.xml?channel_id=UCbfYPyITQ-7l4upoX8nvctg', '#ef4444'),
]

DESIGN_YT_SOURCES = [
    ('Matt Wolfe',       'https://www.youtube.com/feeds/videos.xml?channel_id=UChpleBmo18P08aKCIgti38g', '#f59e0b'),
    ('AI Explained',     'https://www.youtube.com/feeds/videos.xml?channel_id=UC_HhOkzorAO4_rRsTiiHZ_w', '#8b5cf6'),
    ('Runway',           'https://www.youtube.com/feeds/videos.xml?channel_id=UCUBqu_z5uP0AZhYtuyFZB3g', '#06b6d4'),
    ('Two Minute Papers','https://www.youtube.com/feeds/videos.xml?channel_id=UCbfYPyITQ-7l4upoX8nvctg', '#ef4444'),
]

ARXIV_SOURCES = [
    ('ArXiv AI',  'https://rss.arxiv.org/rss/cs.AI',  '#e67e22'),
    ('ArXiv ML',  'https://rss.arxiv.org/rss/cs.LG',  '#e74c3c'),
    ('ArXiv NLP', 'https://rss.arxiv.org/rss/cs.CL',  '#1abc9c'),
]

CHINESE_SOURCES = [
    ('The Verge AI', 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', '#e40045'),
    ('量子位',       'https://www.qbitai.com/feed',             '#bc8cff'),
    ('爱范儿',       'https://www.ifanr.com/feed',              '#3fb950'),
    ('机器之心',     'https://www.jiqizhixin.com/rss',          '#58a6ff'),
    ('极客公园',     'https://www.geekpark.net/column/304',            '#ffa657'),
    ('少数派',       'https://sspai.com/feed',                  '#8b949e'),
    ('36Kr',         'https://36kr.com/feed',                   '#1677ff'),
    ('虎嗅',         'https://www.huxiu.com/rss/0.xml',         '#e67e22'),
    ('新智元',       'https://xinzhiyuan.com/feed',             '#8b5cf6'),
]

# 产品/设计关键词过滤
PRODUCT_KW = ['产品', '发布', '上线', '功能', '版本', '更新', 'launch', 'product', 'release', 'feature',
              'app', 'tool', '工具', 'API', 'GPT', 'Claude', 'Gemini', 'Copilot', 'Sora', 'Midjourney']
DESIGN_KW  = ['设计', '创作', '生图', '图像', 'design', 'creative', 'image', 'video', 'visual',
              'Runway', 'Midjourney', 'DALL', 'Stable Diffusion', 'Figma', 'UI', 'UX', '审美', 'art']


# ── 工具函数 ──────────────────────────────────────────
def now_iso():
    return datetime.now(timezone.utc).isoformat()

def parse_date(raw):
    if not raw:
        return None
    try:
        from dateutil import parser as dp
        dt = dp.parse(str(raw))
        return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt
    except Exception:
        return None

def safe_url(value):
    try:
        parsed = urlparse(str(value))
        return str(value) if parsed.scheme in ('https', 'http') and parsed.netloc and not parsed.username else ''
    except ValueError:
        return ''

def source_result(name, url, items, error=None):
    previous = SOURCE_CACHE.get(url, {})
    checked = now_iso()
    if items:
        SOURCE_CACHE[url] = {'name': name, 'checkedAt': checked, 'items': items}
    result = items or [i for i in previous.get('items', []) if valid_title(i.get('title', ''))]
    SOURCE_HEALTH[url] = {
        'name': name, 'url': url, 'checkedAt': checked,
        'status': 'ok' if items else ('stale' if result else 'unavailable'),
        'count': len(items), 'cachedCount': len(result) if not items else 0,
        'lastSuccessAt': checked if items else previous.get('checkedAt'),
        'error': str(error or ('No usable entries' if not items else ''))[:240],
    }
    if not items:
        print(f'::warning::{name}: {SOURCE_HEALTH[url]["status"]}; {SOURCE_HEALTH[url]["error"]}')
    RUN_CACHE[url] = result
    return result

def extract_thumbnail(entry):
    """从 YouTube RSS entry 提取缩略图 URL"""
    # feedparser 把 media:thumbnail 放在 media_thumbnail
    thumbs = getattr(entry, 'media_thumbnail', None)
    if thumbs and isinstance(thumbs, list) and thumbs:
        return thumbs[0].get('url', '')
    # 备选：从 summary 里提取
    summary = entry.get('summary', '')
    m = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', summary)
    return m.group(1) if m else ''

def strip_html(text):
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', '', text or '')).strip()[:300]

def fetch_rss(name, url, color, limit=15):
    """拉取单个 RSS 源，返回 item 列表"""
    if url in RUN_CACHE:
        return [dict(item) for item in RUN_CACHE[url][:limit]]
    items, error, alternate = [], None, None
    try:
        try:
            response = public_get(url, 10 if name == 'HuggingFace' else TIMEOUT)
        except (requests.Timeout, requests.ConnectionError):
            if name == 'HuggingFace':
                alternate = HF_INDEX
                entries = hf_posts()
            else:
                if name == 'Microsoft Cloud':
                    alternate = url + '?format=rss'
                entries = read_entries(name, url, public_get(alternate or url))
        else:
            entries = read_entries(name, url, response)
        if not entries:
            raise ValueError('No matching public entries')
        is_yt = 'youtube.com' in url
        for e in entries[:60]:
            title = ' '.join(strip_html(e.get('title') or '').split())
            link  = safe_url(e.get('link', '').strip())
            if not valid_title(title) or not link:
                continue
            desc  = strip_html(e.get('summary', ''))
            pub   = parse_date(e.get('published', e.get('updated', '')))
            item  = {
                'title': title,
                'link': link,
                'description': desc,
                'pubDate': pub.isoformat() if pub else None,
                'source': name,
                'color': color,
            }
            if is_yt:
                item['image'] = extract_thumbnail(e)
                item['category'] = 'video'
            items.append(item)
        items = dedupe(items)[:30]
    except Exception as ex:
        error = f'{type(ex).__name__}: {ex}'
    else:
        print(f'  ✓ {name}: {len(items)} 条')
    result = source_result(name, url, items, error)
    if alternate and items:
        SOURCE_HEALTH[url]['alternate'] = alternate
    return [dict(item) for item in result[:limit]]

def fetch_aihot(path='/items?mode=selected&window=7d&limit=30'):
    """从 AI HOT API 拉取精选内容"""
    items, error = [], None
    url = f'https://aihot.news/api/v1{path}'
    try:
        r = requests.get(url,
                         timeout=TIMEOUT, headers={**HEADERS, 'User-Agent': f'ai-news-station/1.0 (+{SITE_URL})', 'Accept': 'application/json'})
        r.raise_for_status()
        data = r.json()
        if not isinstance(data, dict) or data.get('schemaVersion') != 1 or not isinstance(data.get('items'), list):
            raise ValueError('Unsupported AIHOT v1 items response')
        for e in data['items']:
            if not isinstance(e, dict):
                continue
            title = e.get('title', '')
            links = e.get('links') if isinstance(e.get('links'), dict) else {}
            source = e.get('source') if isinstance(e.get('source'), dict) else {}
            link  = safe_url(links.get('original'))
            desc  = e.get('summary', '')
            pub   = parse_date(e.get('publishedAt'))
            if isinstance(title, str) and valid_title(title) and link:
                items.append({
                    'title': title,
                    'link': link,
                    'description': str(desc)[:300],
                    'pubDate': pub.isoformat() if pub else None,
                    'source': str(source.get('name') or 'AI HOT'),
                    'aggregator': 'AI HOT',
                    'aggregatorUrl': safe_url(links.get('aihot')),
                    'attribution': e.get('attribution'),
                    'titleOriginal': e.get('originalTitle') or title,
                    '_aiCat': e.get('category') if e.get('category') in ('industry', 'ai-products', 'tip', 'paper', 'funding', 'opensource', 'ai-models', 'design', 'video') else None,
                    'color': '#d01922',
                })
        print(f'  ✓ AI HOT{path}: {len(items)} 条')
    except Exception as ex:
        error = f'{type(ex).__name__}: {ex}'
    return source_result('AI HOT', url, items, error)

def dedupe(items):
    seen, out = set(), []
    for item in items:
        parts = urlparse(item['link'])
        query = urlencode([(k,v) for k,v in parse_qsl(parts.query, keep_blank_values=True)
                           if not k.lower().startswith('utm_') and k.lower() not in ('fbclid','gclid')
                           and (k,v) != ('f','rss')])
        key = parts._replace(netloc=parts.netloc.lower(), path=parts.path.rstrip('/'), query=query).geturl()
        title = ' '.join((item.get('titleOriginal') or item.get('title') or '').casefold().split())
        publisher = item.get('source')
        if publisher in ('Google AI', 'DeepMind') and len(title) >= 30:
            publisher = 'Google AI'
        headline = (publisher, title)
        if key not in seen and headline not in seen:
            seen.add(key)
            if title:
                seen.add(headline)
            out.append(item)
    return out

def sort_items(items):
    return sorted(items, key=lambda x: (parse_date(x.get('pubDate')) or datetime.min.replace(tzinfo=timezone.utc)).timestamp(), reverse=True)

def keyword_filter(items, keywords):
    """保留标题或描述包含关键词的条目"""
    result = []
    for item in items:
        text = (item.get('title', '') + ' ' + item.get('description', '')).lower()
        if any(kw.lower() in text for kw in keywords):
            result.append(item)
    return result

def annotate_sources(items):
    # Link each card to its own health record, including aggregators and shared names.
    origins = {}
    for url, rows in RUN_CACHE.items():
        for row in rows:
            origins.setdefault((row.get('source'), row.get('link'), row.get('aggregator')), url)
    for item in items:
        key = (item.get('source'), item.get('link'), item.get('aggregator'))
        url = origins.get(key)
        health = SOURCE_HEALTH.get(url, {})
        item['sourceFeed'] = url or item.get('sourceFeed')
        item['fromCache'] = health.get('status') != 'ok'
        stamp = item.get('pubDate')
        if not stamp:
            precision = 'unknown'
        elif item.get('source') in ('Qwen', '腾讯混元') and (url or '').startswith('https://api.github.com/orgs/'):
            precision = 'repository-created'
        elif re.search(r'T00:00:00(?:[.+-]|Z|$)', stamp):
            precision = 'day'
        else:
            precision = 'timestamp'
        item['datePrecision'] = precision

def save_json(filename, items):
    previous = read_json(filename, {})
    failed_names = {source['name'] for source in SOURCE_HEALTH.values() if source['status'] != 'ok'}
    preserved = [item for item in previous.get('items', []) if item.get('source') in failed_names and valid_title(item.get('title',''))]
    limit = max(len(items), len(previous.get('items', [])))
    if items and preserved:
        items = diverse(items + preserved, limit)
    # A failed run must not replace the last readable edition with an empty list.
    if not items:
        print(f'::warning::{filename}: no items; preserving previous snapshot')
        return previous.get('items', [])
    items = [dict(item) for item in items]
    annotate_sources(items)
    translate_items_en(items)
    path = os.path.join(DATA_DIR, filename)
    previous_items = previous.get('items', [])
    payload = {'updated': previous.get('updated') if previous_items == items else now_iso(), 'items': items,
               'degradedSources': sorted(failed_names)}
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, separators=(',', ':'))
    print(f'→ {filename}: {len(items)} 条')
    return items


# ── 各频道生成 ────────────────────────────────────────
def gen_official():
    print('\n[官方动态]')
    items = []
    for name, url, color in OFFICIAL_SOURCES:
        items.extend(fetch_rss(name, url, color, 8))
    items = diverse(items + collect_group(MODEL, 'ai-models', True), 60)
    save_json('official.json', items)
    return items

def gen_videos():
    print('\n[AI 视频]')
    items = []
    for name, url, color in VIDEO_SOURCES:
        items.extend(fetch_rss(name, url, color, 8))
    items = sort_items(dedupe(items))[:30]
    save_json('videos.json', items)
    return items

def gen_chinese_base():
    """中文媒体 + The Verge 基础数据（供多频道复用）"""
    items = []
    for name, url, color in CHINESE_SOURCES:
        items.extend(fetch_rss(name, url, color, 10))
    relevant = re.compile(r'\bAI\b|人工智能|大模型|机器学习|深度学习|生成式|智能体|OpenAI|ChatGPT|Claude|Gemini|DeepSeek|Grok|Qwen|通义|豆包|文心|Kimi|Midjourney|Copilot|Sora|Runway|提示词|生图|文生视频', re.I)
    return dedupe([item for item in items if relevant.search(item.get('title','') + ' ' + item.get('description',''))])

def gen_featured(chinese_base, aihot_items):
    print('\n[精选]')
    arxiv = []
    for name, url, color in ARXIV_SOURCES:
        arxiv.extend(fetch_rss(name, url, color, 5))
    yt = []
    for name, url, color in VIDEO_SOURCES:
        yt.extend(fetch_rss(name, url, color, 4))
    items = sort_items(dedupe(aihot_items + arxiv + yt + chinese_base))[:50]
    return save_json('featured.json', items)

def gen_all(chinese_base, aihot_items):
    print('\n[全部动态]')
    arxiv = []
    for name, url, color in ARXIV_SOURCES:
        arxiv.extend(fetch_rss(name, url, color, 8))
    yt = []
    for name, url, color in VIDEO_SOURCES:
        yt.extend(fetch_rss(name, url, color, 5))
    official = []
    for name, url, color in OFFICIAL_SOURCES:
        offi = fetch_rss(name, url, color, 5)
        for it in offi:
            it['official'] = True
        official.extend(offi)
    additions = (collect_group(MODEL, 'ai-models', True) + collect_group(DESIGN, 'design')
                 + collect_group(PRODUCT, 'ai-products') + collect_group(DISCOVERY, None))
    items = diverse(additions + official + aihot_items + arxiv + yt + chinese_base, 100)
    save_json('all.json', items)
    return items

def gen_products(chinese_base, aihot_items):
    print('\n[AI 产品]')
    filtered = keyword_filter(chinese_base + aihot_items, PRODUCT_KW)
    items = diverse(filtered + collect_group(PRODUCT, 'ai-products'), 40)
    save_json('products.json', items)

def gen_design(chinese_base):
    print('\n[AI 设计]')
    yt = []
    for name, url, color in DESIGN_YT_SOURCES:
        yt.extend(fetch_rss(name, url, color, 6))
    filtered = keyword_filter(chinese_base, DESIGN_KW)
    items = diverse(yt + filtered + collect_group(DESIGN, 'design'), 40)
    save_json('design.json', items)

DAILY_SOURCES = {'量子位', '爱范儿', '极客公园', '少数派', '36Kr', '机器之心'}

def gen_daily(chinese_base):
    print('\n[AI 日报]')
    items = [it for it in chinese_base if it.get('source') in DAILY_SOURCES]
    items = sort_items(items)[:60]
    save_json('daily.json', items)

def gen_rss_xml(featured_items):
    """生成 feed.xml（向后兼容）"""
    if not featured_items:
        return
    now_rfc = format_datetime(datetime.now(timezone.utc))
    rows = []
    for item in featured_items[:20]:
        rows.append(f"""    <item>
      <title>{escape(item['title'])}</title>
      <link>{escape(item['link'])}</link>
      <description>{escape(strip_html(item.get('description','')))}</description>
      {('<pubDate>' + format_datetime(parse_date(item.get('pubDate'))) + '</pubDate>') if parse_date(item.get('pubDate')) else ''}
      <guid isPermaLink="true">{escape(item['link'])}</guid>
      <source url="{escape(item['link'], {chr(34): '&quot;'})}">{escape(item['source'])}</source>
    </item>""")
    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>飞翔的AI资讯站 · 每日精选</title>
    <link>{SITE_URL}</link>
    <description>每 2 小时自动更新的 AI 行业精选资讯</description>
    <language>zh-CN</language>
    <lastBuildDate>{now_rfc}</lastBuildDate>
    <atom:link href="{FEED_URL}" rel="self" type="application/rss+xml"/>
{chr(10).join(rows)}
  </channel>
</rss>"""
    path = os.path.join(ROOT, 'feed.xml')
    with open(path, 'w', encoding='utf-8') as f:
        f.write(xml)
    print(f'\n→ feed.xml: {len(featured_items[:20])} 条')


# ── 主流程 ────────────────────────────────────────────
def main():
    from concurrent.futures import ThreadPoolExecutor
    sources = OFFICIAL_SOURCES + CHINESE_SOURCES + ARXIV_SOURCES + VIDEO_SOURCES + DESIGN_YT_SOURCES
    sources += [(name, url, '#5579c6') for name, url in {**MODEL, **DESIGN, **PRODUCT, **DISCOVERY}.items()]
    unique = {s[1]: s for s in sources}
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda args: fetch_rss(*args), unique.values()))
    print('=== 飞翔的AI资讯站 数据更新开始 ===')

    print('\n[AI HOT API]')
    aihot_featured = fetch_aihot('/items?mode=selected&window=7d&limit=30')
    aihot_all      = fetch_aihot('/items?mode=all&window=7d&limit=60')

    print('\n[中文媒体]')
    chinese_base = gen_chinese_base()
    print(f'  中文媒体合计: {len(chinese_base)} 条')

    gen_official()
    gen_videos()
    featured = gen_featured(chinese_base, aihot_featured)
    gen_all(chinese_base, aihot_all)
    gen_products(chinese_base, aihot_all)
    gen_design(chinese_base)
    gen_daily(chinese_base)
    gen_rss_xml(featured)

    for filename, payload in [('source-health.json', {'checkedAt': now_iso(), 'sources': list(SOURCE_HEALTH.values())}), ('source-cache.json', SOURCE_CACHE), ('translations.json', TRANSLATIONS)]:
        with open(os.path.join(DATA_DIR, filename), 'w', encoding='utf-8') as handle:
            json.dump(payload, handle, ensure_ascii=False, separators=(',', ':'))

    print('\n=== 完成 ===')

if __name__ == '__main__':
    main()
