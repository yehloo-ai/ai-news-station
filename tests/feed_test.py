import importlib.util
import json
import tempfile
import unittest
from unittest.mock import patch, Mock
from pathlib import Path

spec = importlib.util.spec_from_file_location('feeds', Path(__file__).parents[1] / 'scripts/generate_feed.py')
feeds = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feeds)

class FeedTests(unittest.TestCase):
    def setUp(self):
        feeds.SOURCE_CACHE = {}
        feeds.SOURCE_HEALTH = {}
        feeds.RUN_CACHE = {}
        feeds.TRANSLATIONS = {}
        feeds.TRANSLATION_UNAVAILABLE = False

    def test_invalid_dates_are_not_now(self):
        self.assertIsNone(feeds.parse_date('not-a-date'))
        self.assertIsNone(feeds.parse_date(None))

    def test_sort_uses_timestamps(self):
        values = [{'pubDate':'2026-09-16T08:00:00+08:00'}, {'pubDate':'2026-09-16T01:00:00Z'}]
        self.assertEqual(feeds.sort_items(values)[0], values[1])

    def test_failed_source_preserves_cache(self):
        url = 'https://example.test/feed'
        feeds.SOURCE_CACHE[url] = {'items':[{'title':'Old'}], 'checkedAt':'2026-09-15T00:00:00Z'}
        with patch.object(feeds.requests, 'get', side_effect=TimeoutError):
            self.assertEqual(len(feeds.fetch_rss('Example',url,'#123456')),1)
        self.assertEqual(feeds.SOURCE_HEALTH[url]['status'],'stale')

    def test_empty_html_is_not_success(self):
        response = Mock(content=b'<html>not a feed</html>')
        with patch.object(feeds.requests,'get',return_value=response):
            self.assertEqual(feeds.fetch_rss('Bad','https://example.test/bad','#123456'),[])
        self.assertEqual(feeds.SOURCE_HEALTH['https://example.test/bad']['status'],'unavailable')

    def test_empty_channel_does_not_overwrite(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(feeds,'DATA_DIR',directory):
            path = Path(directory) / 'all.json'
            old = {'updated':'2026-09-15','items':[{'title':'Saved'}]}
            path.write_text(json.dumps(old))
            self.assertEqual(feeds.save_json('all.json',[]),old['items'])
            self.assertEqual(json.loads(path.read_text()),old)

    def test_aihot_v1_items(self):
        response = Mock()
        attribution = {'name':'AIHOT','url':'https://aihot.news/items/story'}
        response.json.return_value={'schemaVersion':1,'items':[{'title':'新闻','originalTitle':'News',
            'links':{'original':'https://example.test/story','aihot':'https://aihot.news/items/story'},
            'source':{'name':'Example'},'summary':'摘要','attribution':attribution}]}
        with patch.object(feeds.requests,'get',return_value=response) as request:
            items = feeds.fetch_aihot()
        self.assertEqual(len(items),1)
        self.assertEqual(items[0]['source'],'Example')
        self.assertEqual(items[0]['link'],'https://example.test/story')
        self.assertEqual(items[0]['titleOriginal'],'News')
        self.assertEqual(items[0]['attribution'],attribution)
        self.assertEqual(request.call_args.args[0],'https://aihot.news/api/v1/items?mode=selected&window=7d&limit=30')

    def test_aihot_invalid_schema_preserves_cache(self):
        url = 'https://aihot.news/api/v1/items?mode=selected&window=7d&limit=30'
        previous = [{'title':'Saved','link':'https://example.test/saved'}]
        feeds.SOURCE_CACHE[url] = {'items':previous,'checkedAt':'2026-11-01T00:00:00Z'}
        response = Mock()
        for payload in [{'data':{'items':[]}}, {'schemaVersion':2,'items':[]}, {'schemaVersion':1,'items':'bad'}]:
            response.json.return_value = payload
            with patch.object(feeds.requests,'get',return_value=response):
                self.assertEqual(feeds.fetch_aihot(),previous)
            self.assertEqual(feeds.SOURCE_HEALTH[url]['status'],'stale')
            self.assertIn('Unsupported',feeds.SOURCE_HEALTH[url]['error'])

    def test_aihot_unsafe_sources_are_not_published(self):
        response = Mock()
        response.json.return_value = {'schemaVersion':1,'items':[None, {'title':'Bad','links':{'original':'javascript:alert(1)'}}]}
        with patch.object(feeds.requests,'get',return_value=response):
            self.assertEqual(feeds.fetch_aihot(),[])

    def test_general_news_requires_ai_relevance(self):
        items = [{'title':'今日生活资讯','description':'普通新闻','link':'https://example.test/a'},
                 {'title':'OpenAI 任命财务官','description':'公司动态','link':'https://example.test/b'}]
        with patch.object(feeds,'CHINESE_SOURCES',[('Example','https://example.test/rss','#123456')]), patch.object(feeds,'fetch_rss',return_value=items):
            self.assertEqual([item['link'] for item in feeds.gen_chinese_base()],['https://example.test/b'])

    def test_protocol_restriction(self):
        for value in ['javascript:alert(1)','data:text/html,x','https://user:pass@example.test']:
            self.assertEqual(feeds.safe_url(value),'')

    def test_translation_covers_title_and_summary_and_preserves_originals(self):
        item = {'title':'New language models', 'description':'Models can now reason.'}
        with patch.object(feeds, 'translate_offline', side_effect=['新语言模型', '模型现在能够进行推理。']):
            self.assertEqual(feeds.translate_items_en([item]), {'translated':2, 'pending':0})
        self.assertEqual(item['titleOriginal'], 'New language models')
        self.assertEqual(item['descriptionOriginal'], 'Models can now reason.')
        self.assertEqual(item['description'], '模型现在能够进行推理。')
        self.assertTrue(item['_translated'] and item['_descTranslated'])

    def test_chinese_with_product_names_is_not_retranslated(self):
        item = {'title':'Tripo 与 GPT-6 Astra 工作流', 'description':'使用 Claude Code 开发。'}
        with patch.object(feeds, 'translate_offline') as translate:
            self.assertEqual(feeds.translate_items_en([item]), {'translated':0, 'pending':0})
            translate.assert_not_called()

    def test_cached_translation_works_without_model(self):
        with patch.object(feeds, 'translate_offline', return_value='新模型') as translate:
            self.assertEqual(feeds.translate_one('New models'), '新模型')
            feeds.TRANSLATION_UNAVAILABLE = True
            self.assertEqual(feeds.translate_one('New models'), '新模型')
            translate.assert_called_once()

    def test_failed_translation_keeps_original_and_marks_pending(self):
        item = {'title':'New language models', 'description':'Models can reason.'}
        with patch.object(feeds, 'translate_offline', side_effect=RuntimeError) as translate:
            feeds.translate_items_en([item])
            translate.assert_called_once()
        self.assertEqual(item['title'], 'New language models')
        self.assertEqual(item['translationPending'], ['title','description'])
        self.assertEqual(feeds.TRANSLATIONS, {})

    def test_translation_failure_recovers_on_next_run(self):
        item = {'title':'New models', 'translationPending':['title']}
        with patch.object(feeds, 'translate_offline', return_value='新模型'):
            feeds.translate_items_en([item])
        self.assertNotIn('translationPending', item)

    def test_error_response_is_not_a_translation(self):
        for result in ['', 'RATE LIMIT', '<html>错误</html>', None, {'text':'中文'}]:
            with patch.object(feeds, 'translate_offline', return_value=result):
                self.assertEqual(feeds.translate_one('New models'), '')
        self.assertEqual(feeds.TRANSLATIONS, {})

    def test_arxiv_metadata_removed_before_translation(self):
        text = 'arXiv:2609.12345v1 Announce Type: new Abstract: Models &amp; agents.'
        self.assertEqual(feeds.translation_text(text), 'Models & agents.')

    def test_ai_terms_and_tokenizer_artifacts(self):
        self.assertEqual(feeds.translation_terms('\u2581大赦国际与多式联运', 'AI and multimodal'), '人工智能与多模态')
        self.assertEqual(feeds.translation_terms('大赦国际', 'Amnesty International'), '大赦国际')
        self.assertFalse(feeds.valid_translation('模型\u2047', 'Models'))

    def test_36kr_empty_feed_uses_article_links_only(self):
        page = Mock(url='https://36kr.com/', content=b'<a href="/p/123">OpenAI news</a><a href="/about">Contact</a>')
        with patch.object(feeds.requests, 'get', return_value=page):
            rows = feeds.read_entries('36Kr', 'https://36kr.com/feed', Mock(content=b'<html></html>'))
        self.assertEqual([x['link'] for x in rows], ['https://36kr.com/p/123'])

    def test_repeated_headline_with_different_urls(self):
        rows = [dict(title=t, source='A', link='https://a.test/'+str(i))
                for i,t in enumerate(['AI  news', 'ai NEWS', 'AI news 2'])]
        self.assertEqual(len(feeds.dedupe(rows)), 2)

    def test_item_provenance_separates_video_and_web_cache(self):
        article = dict(source='Anthropic', link='https://example.test/news', pubDate='2026-12-18T00:00:00+00:00')
        video = dict(source='Anthropic', link='https://example.test/video')
        feeds.RUN_CACHE = {'news':[article], 'video':[video]}
        feeds.SOURCE_HEALTH = {'news':{'status':'ok'}, 'video':{'status':'stale'}}
        feeds.annotate_sources([article, video])
        self.assertEqual(article['sourceFeed'], 'news')
        self.assertFalse(article['fromCache'])
        self.assertTrue(video['fromCache'])
        self.assertEqual(article['datePrecision'], 'day')
        self.assertEqual(video['datePrecision'], 'unknown')

    def test_names_stay_intact_and_reviewed_title_wins(self):
        name = dict(title='Claude', source='Futurepedia')
        post = dict(title='Migrating our Messages API to Rust')
        with patch.object(feeds, 'translate_offline') as model:
            feeds.translate_items_en([name, post])
            model.assert_not_called()
        self.assertEqual(name['title'], 'Claude')
        self.assertEqual(post['titleOriginal'], 'Migrating our Messages API to Rust')
        self.assertIn('迁移', post['title'])

    def test_google_syndication_is_one_headline(self):
        rows = [dict(source=name, title='How Gemini 4 is helping scientists accelerate their research',
                     link='https://example.test/' + str(i))
                for i, name in enumerate(['DeepMind', 'Google AI', 'Independent'])]
        self.assertEqual([r['source'] for r in feeds.dedupe(rows)], ['DeepMind', 'Independent'])

    def test_new_sources_are_unique(self):
        catalog = {**feeds.MODEL, **feeds.DESIGN, **feeds.PRODUCT, **feeds.DISCOVERY}
        self.assertEqual(len(catalog), 30)
        self.assertEqual(len(set(catalog.values())), 30)

    def test_tracking_dedup_keeps_article_anchors(self):
        links = ['https://site.test/news/?utm_source=rss', 'https://site.test/news',
                 'https://site.test/news#v1', 'https://site.test/news#v2']
        self.assertEqual(len(feeds.dedupe([dict(link=x) for x in links])), 3)

    def test_invalid_titles_fall_back_without_overwriting(self):
        url = 'https://example.test/rss'
        saved = [{'title':'Saved', 'link':'https://site.test/post'}]
        feeds.SOURCE_CACHE[url] = {'items': saved}
        entries = [dict(title=t, link='https://site.test/error') for t in
                   ['...', 'Untitled', '无标题', 'https://site.test/', 'Access denied', 'Loading…']]
        with patch.object(feeds.requests, 'get'), patch.object(feeds, 'read_entries', return_value=entries):
            self.assertEqual(feeds.fetch_rss('Example', url, '#000'), saved)
        self.assertEqual(feeds.SOURCE_HEALTH[url]['status'], 'stale')
        self.assertEqual(feeds.SOURCE_HEALTH[url]['count'], 0)

    def test_news_and_video_sharing_the_same_name(self):
        url = 'https://www.anthropic.com/news'
        response = Mock(url=url, content=b'<main><a href="/news/post"><h3>New model</h3></a></main>')
        self.assertEqual(feeds.read_entries('Anthropic', url, response)[0]['link'], url+'/post')
        with patch.object(feeds.feedparser, 'parse') as parse:
            feeds.read_entries('Anthropic', 'https://www.youtube.com/feeds/videos.xml', response)
            parse.assert_called_once()

    def test_diversity_preserves_undated_sources(self):
        rows = [dict(source='A',link='https://a.test/'+str(i),pubDate='2026-01-01') for i in range(10)]
        rows.append(dict(source='B',link='https://b.test/post'))
        self.assertEqual([x['source'] for x in feeds.diverse(rows, 2)], ['A','B'])

    def test_hf_fallback_identifies_alternate_and_handles_failure(self):
        url = 'https://huggingface.co/blog/feed.xml'
        post = feeds.entry('A new blog post', 'https://github.com/huggingface/blog/blob/main/post.md')
        with patch.object(feeds.requests, 'get', side_effect=feeds.requests.Timeout), patch.object(feeds, 'hf_posts', return_value=[post]):
            self.assertEqual(feeds.fetch_rss('HuggingFace', url, '#123')[0]['title'], post['title'])
        self.assertEqual(feeds.SOURCE_HEALTH[url]['alternate'], feeds.HF_INDEX)
        feeds.RUN_CACHE.clear()
        with patch.object(feeds.requests, 'get', side_effect=feeds.requests.Timeout):
            self.assertEqual(len(feeds.fetch_rss('HuggingFace', url, '#123')), 1)
        self.assertEqual(feeds.SOURCE_HEALTH[url]['status'], 'stale')
        self.assertNotIn('alternate', feeds.SOURCE_HEALTH[url])

    def test_cloud_timeout_retries_but_denial_does_not(self):
        url = 'https://www.microsoft.com/en-us/microsoft-cloud/blog/feed/'
        response = Mock(content=b'<rss version="2.0"><channel><item><title>Cloud update</title><link>https://example.org/news</link></item></channel></rss>')
        with patch.object(feeds.requests, 'get', side_effect=[feeds.requests.Timeout, response]) as get:
            self.assertEqual(len(feeds.fetch_rss('Microsoft Cloud', url, '#123')), 1)
            self.assertEqual(get.call_args.args[0], url+'?format=rss')
        feeds.RUN_CACHE.clear()
        with patch.object(feeds.requests, 'get', side_effect=feeds.requests.HTTPError('403')) as get:
            self.assertEqual(len(feeds.fetch_rss('Microsoft Cloud', url, '#123')), 1)
            self.assertEqual(get.call_count, 1)
        self.assertEqual(feeds.SOURCE_HEALTH[url]['status'], 'stale')

    def test_replit_changelog_and_geekpark_column(self):
        page = Mock(url='https://docs.replit.com/updates/2026/12/18/changelog',
                    content=b'<div id="content"><h3 id="studio">Studio</h3><p>New release</p></div>')
        item = feeds.read_entries('Replit', '', page)[0]
        self.assertEqual(item['link'], page.url + '#studio')
        self.assertEqual(item['published'], '2026/12/18')
        page.content = b'<article><a href="/news/1"><h3>AI news</h3></a><p>Summary</p></article>'
        item = feeds.read_entries('极客公园', 'https://www.geekpark.net/column/304', page)[0]
        self.assertEqual(item['link'], 'https://www.geekpark.net/news/1')
        self.assertEqual(item['summary'], 'Summary')

if __name__ == '__main__':
    unittest.main()
