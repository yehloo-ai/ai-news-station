const {chromium,webkit,devices}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http=require('node:http'), fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'), output=process.env.TEST_OUTPUT || path.join(root,'test-results');
fs.mkdirSync(output,{recursive:true});
const server=http.createServer((req,res)=>{
  let file=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
  if (!file.startsWith(root + path.sep) && file!==root) {res.writeHead(403).end();return;}
  if (fs.existsSync(file)&&fs.statSync(file).isDirectory()) file=path.join(file,'index.html');
  if (!fs.existsSync(file)) {res.writeHead(404).end();return;}
  const type={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.xml':'application/xml'}[path.extname(file)]||'text/plain';
  res.writeHead(200,{'Content-Type':type});fs.createReadStream(file).pipe(res);
});
const results=[];
async function checkLayout(page,label) {
  await page.waitForTimeout(120);
  const result=await page.evaluate(()=>({
    width:innerWidth,scrollWidth:document.documentElement.scrollWidth,
    headings:document.querySelectorAll('h1').length,
    brokenImages:[...document.images].filter(e=>e.complete&&!e.naturalWidth&&e.getBoundingClientRect().width).map(e=>e.src),
    cards:document.querySelectorAll('.card,.tl-card,.tool-card').length,
  }));
  assert(result.scrollWidth<=result.width+1,label+': horizontal overflow');
  assert(result.headings>=1,label+': missing main heading');
  await page.screenshot({path:path.join(output,label+'.png')});
  results.push({label,...result});
}
// Wait on browser state, not a transient Promise handle that Chromium can
// collect while a large channel is rendering. Preserve any navigation error.
async function switchAndWait(page, id) {
  await page.evaluate(tab => {
    window.__tabResult = null;
    switchTab(tab).then(
      () => { window.__tabResult = {ok: true}; },
      error => { window.__tabResult = {ok: false, message: String(error)}; }
    );
  }, id);
  await page.waitForFunction(() => window.__tabResult !== null);
  const result = await page.evaluate(() => window.__tabResult);
  assert(result.ok, id + ': ' + result.message);
}

async function run(browserType,name,options,base) {
  const browser=await browserType.launch({headless:true});
  try {
    const context=await browser.newContext({...options,hasTouch:!!options.isMobile,timezoneId:'Asia/Shanghai'});
    await context.addInitScript(()=>localStorage.setItem('ai_station_analytics','off'));
    await context.route('**/*',route=>new URL(route.request().url()).origin===new URL(base).origin ? route.continue() : route.abort());
    const page=await context.newPage(),errors=[],requests=[];
    page.on('pageerror',error=>errors.push(error.message));page.on('request',r=>requests.push(r.url()));
    await page.goto(base);await page.locator('.dnp-row').first().waitFor();
    assert.equal(await page.title(),'飞翔的AI资讯站');
    await checkLayout(page,name+'-daily');
    const edition=JSON.parse(fs.readFileSync(path.join(root,'data/daily-latest.json'),'utf8'));
    if (options.isMobile) {
      assert((await page.locator('#calendarBtn').innerText()).includes(edition.date.replaceAll('-', '/')));
      const bar = await page.locator('#mobileNav').boundingBox();
      assert.equal(await page.locator('.mobile-header-title').innerText(),'日报');
      assert.equal(await page.locator('#mobMorePanel').isVisible(),false);
      const checkTabs = () => page.locator('#mobileNav .mob-tab-btn').evaluateAll(buttons =>
        buttons.length === 5 && buttons.every(button => getComputedStyle(button,'::after').content === 'none'));
      assert(await checkTabs(),name+': tab indicator should not be drawn');
      assert(Math.abs(bar.x * 2 + bar.width - page.viewportSize().width) <= 1);
      assert(bar.width / 5 >= 44 && bar.width <= 330);
      assert(bar.height >= 60 && bar.x >= 20 && bar.y + bar.height <= page.viewportSize().height - 12);
      assert.equal(await page.locator('#dailyBody .dnp-actions:visible, .edition-latest:visible').count(), 0);
      assert(await page.locator('.edition-arrow').last().isDisabled());
      await page.locator('.edition-arrow').first().tap();
      await page.locator('.edition-latest').waitFor();
      assert((await page.locator('#calendarBtn').innerText()).includes(new URL(page.url()).searchParams.get('date').replaceAll('-', '/')));
      await page.locator('.edition-latest').tap();
      await page.locator('.edition-latest').waitFor({state:'hidden'});
      await page.locator('#main:not([aria-busy=true]) #calendarBtn').waitFor();
      // Tap the top edge, where mobile hit adjustment can otherwise open a story.
      const second = await page.locator('.mob-tab-btn').nth(1).boundingBox();
      await page.touchscreen.tap(second.x + second.width - 2,bar.y + 3);
      await page.locator('.feat-tl-card').first().waitFor();
      await page.locator('.mob-tab-btn').first().tap();
      await page.locator('#calendarBtn').waitFor();
    } else {
      assert((await page.locator('.dnp-dateline').innerText()).includes(String(Number(edition.date.slice(5,7)))));
    }
    assert.equal(await page.locator('.dnp-row').count(),edition.sections.reduce((n,s)=>n+s.items.length,0));
    for (const id of ['featured','all','timeline','funding','tools']) {
      await switchAndWait(page, id);
      await page.waitForFunction(id=>activeTab===id&&!document.querySelector('#main .loading'),id);
      assert.equal(await page.title(),'飞翔的AI资讯站');
      if (options.isMobile) {
        const title = {featured:'精选',all:'动态',timeline:'大事件',funding:'大事件',tools:'工具库'}[id];
        assert.equal(await page.locator('.mobile-header-title').innerText(),title);
        assert.equal(await page.locator('.mob-tab-btn.active .mob-tab-label').innerText(),title);
        assert.equal(await page.locator('.mob-tab-btn.active').evaluate(b=>getComputedStyle(b,'::after').content),'none');
        assert.equal(await page.locator('#mobMorePanel').isVisible(),false);
        assert.equal(await page.locator('.mobile-header .chronicle-tabs').isVisible(),title==='大事件');
        if (title==='大事件') assert.equal(await page.locator('.chronicle-tab.active').getAttribute('data-channel'),id);
      }
      await checkLayout(page,name+'-'+id);
      if (['featured','all'].includes(id)) {
        const expected=JSON.parse(fs.readFileSync(path.join(root,'data/'+id+'.json'))).items;
        assert.equal(await page.locator('#main a.card').count(),expected.length,name+': truncated '+id);
        const translated=expected.filter(item=>item._translated);
        assert(translated.length>0,name+': missing translated data in '+id);
        const visible=await page.locator('#main a.card').allTextContents();
        for(const item of translated){
          assert(/[\u3400-\u9fff]/.test(item.title),name+': translated title is not Chinese');
          assert(visible.some(text=>text.includes(item.title)&&text.includes('机译')),name+': missing Chinese title');
          assert(await page.locator('#main a.card [title]').evaluateAll((els,title)=>els.some(e=>e.title===title),item.titleOriginal),name+': missing original title');
        }
        if(id==='all'){
          const toggle=page.locator('#originalText');
          await toggle.click();
          assert((await page.locator('#allListWrap').innerText()).includes(translated[0].titleOriginal));
          await toggle.click();
          assert((await page.locator('#allListWrap').innerText()).includes(translated[0].title));
        }
        if(id==='featured'){
          await page.locator('.feat-tl-card').filter({has:page.locator('.translation-label')}).first().scrollIntoViewIfNeeded();
          await page.screenshot({path:path.join(output,name+'-featured-translated.png')});
        }
      }
    }
    if (options.isMobile) {
      const search = await page.locator('#toolSearch').boundingBox();
      const free = await page.locator('#toolFreeChip').boundingBox();
      assert(Math.abs(search.y - free.y) < 2);
      await page.locator('.more-filter').click();
      assert(await page.locator('dialog select').evaluateAll(nodes=>nodes.length===2 && nodes.every(n=>n.getBoundingClientRect().height>=44)));
      await page.locator('dialog select[name=cat]').selectOption({index:1});
      await page.locator('dialog select[name=source]').selectOption('海外');
      await page.locator('dialog .confirm').click();
      assert(await page.locator('.tool-card:visible').count() > 0);
      assert(await page.locator('.tool-card:visible').evaluateAll(cards=>cards.every(card=>card.dataset.region==='海外')));
      await page.locator('.applied button').last().click();
    }
    await page.locator('#toolSearch').fill('Claude');
    await page.reload();await page.locator('#toolSearch').waitFor();
    assert.equal(await page.locator('#toolSearch').inputValue(),'claude');
    assert((await page.locator('.tool-card:visible').count()) >= 1);
    assert(await page.locator('.tool-card:visible').evaluateAll(els=>els.every(e=>e.dataset.search.includes('claude'))));
    await page.locator('#toolSearch').fill('');
    await page.locator('#toolFreeChip').click();
    const freeBad=await page.locator('.tool-card:visible').evaluateAll(els=>els.filter(e=>e.dataset.free!=='1').length);
    assert.equal(freeBad,0);
    await switchAndWait(page, 'all');await page.locator('#allListWrap').waitFor();
    const allText=await page.locator('#allListWrap').innerText();
    await context.route('**/data/all.json*',route=>route.abort());
    await page.evaluate(()=>manualRefresh());
    assert.equal(await page.locator('#allListWrap').innerText(),allText,name+': offline refresh lost content');
    await context.unroute('**/data/all.json*');
    await switchAndWait(page, 'daily');await page.locator('.dnp-row').first().waitFor();
    const archive=JSON.parse(fs.readFileSync(path.join(root,'data/daily-index.json')));
    const slow=archive[1].date,fast=archive[2].date;
    await context.route('**/data/daily/'+slow+'.json',async route=>{await new Promise(r=>setTimeout(r,700));await route.continue();});
    await page.evaluate(([a,b])=>{loadDailyDate(a);loadDailyDate(b);},[slow,fast]);
    await page.waitForTimeout(1000);
    assert.equal(await page.evaluate(()=>archiveActiveDate),fast,name+': stale date response won');
    assert.equal(new URL(page.url()).searchParams.get('date'),fast);
    await switchAndWait(page, 'featured');await page.locator('#main .card').first().waitFor();
    await page.goBack();await page.locator('.dnp-row').first().waitFor();
    assert.equal(await page.evaluate(()=>archiveActiveDate),fast);
    if (options.isMobile) {
      await switchAndWait(page, 'all');
      await page.locator('#allListWrap').waitFor();
      // Let the tab's scheduled scroll restoration finish before the simulated scroll.
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      await page.locator('#allListWrap a.card').last().scrollIntoViewIfNeeded();
      await page.waitForFunction(()=>window.scrollY>400);
      await page.waitForFunction(()=>document.getElementById('backToTop').classList.contains('visible'),null,{timeout:5000});
      const scrollInfo=await page.evaluate(()=>({y:scrollY,body:document.body.scrollHeight,doc:document.documentElement.scrollHeight,main:document.querySelector('#main').scrollTop,daily:document.querySelector('#dailyContentCol')?.scrollTop}));
      assert(await page.locator('#backToTop').evaluate(e=>e.classList.contains('visible')),JSON.stringify(scrollInfo));
      const hit=await page.locator('#backToTop').evaluate(e=>{const r=e.getBoundingClientRect();const target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {rect:r.toJSON(),hit:target?.outerHTML.slice(0,400),viewport:{width:innerWidth,height:innerHeight,visualWidth:visualViewport?.width,visualHeight:visualViewport?.height},top:scrollY};});
      results.push({label:name+'-back-to-top-hit',...hit});
      await page.screenshot({path:path.join(output,name+'-bottom.png')});
      assert(await page.locator('.mobile-header #backToTop').isVisible());
      await page.locator('#backToTop').click();
      await page.waitForFunction(()=>scrollY===0);
    }
    await page.goto(base+'daily-share/?date='+fast);
    await page.waitForFunction(()=>!document.getElementById('downloadBtn').disabled);
    await checkLayout(page,name+'-share');
    assert((await page.locator('#datePill').innerText()).includes(String(Number(fast.slice(8)))));
    const old=JSON.parse(fs.readFileSync(path.join(root,'data/daily/'+fast+'.json')));
    assert((await page.locator('#timeline').innerText()).includes(old.sections.find(s=>s.items.length).items[0].title));
    const download=page.waitForEvent('download');
    await page.locator('#downloadBtn').click();
    const file=await download;await file.saveAs(path.join(output,name+'-share-export.png'));
    assert(fs.statSync(path.join(output,name+'-share-export.png')).size>10000,'PNG is blank');
    await page.goto(base+'daily-share/?date=2099-01-01');
    await page.waitForFunction(()=>document.getElementById('datePill').textContent==='本期暂不可用');
    assert(await page.locator('#downloadBtn').isDisabled());
    for (const file of ['about/','subscribe/','tools/','timeline/','funding/','admin.html']) {
      await page.goto(base+file);await checkLayout(page,name+'-static-'+file.replace(/[/.]/g,''));
    }
    await page.evaluate(()=>localStorage.clear());
    await context.route('**/data/**',route=>route.abort());
    await page.goto(base);
    await page.locator('.dnp-row').first().waitFor();
    await page.waitForFunction(()=>document.getElementById('dataStatus').textContent.includes('已保存'));
    assert.equal(await page.locator('.dnp-row').count(),edition.sections.reduce((n,s)=>n+s.items.length,0));
    await checkLayout(page,name+'-first-visit-offline');
    await page.goto(base+'?tab=daily&date=2099-01-01');
    await page.getByRole('heading',{name:'本期日报暂不可用'}).waitFor();
    assert.equal(await page.locator('.dnp-row').count(),0,name+': wrong edition substituted');
    await page.goto(base+'?tab=featured');
    await page.getByRole('heading',{name:'数据暂时无法加载'}).waitFor();
    assert(await page.getByRole('link',{name:'阅读静态存档'}).isVisible());
    await context.unroute('**/data/**');
    await page.getByRole('button',{name:'重新加载',exact:true}).click();
    await page.locator('#main .card').first().waitFor();
    results.push({label:name+'-cold-start-and-retry',passed:true});
    assert.deepEqual(errors,[],name+': JavaScript errors');
    assert(!requests.some(url=>/translate\.googleapis|allorigins|rss2json/.test(url)),name+': external browser data/translation dependency');
    results.push({label:name+'-interaction-tests',passed:true,requests:requests.length,errors});
    await context.close();
  } finally {await browser.close();}
}
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=process.env.TEST_BASE || 'http://127.0.0.1:'+server.address().port+'/';
  try {
    for (const [name,options] of [['desktop',{viewport:{width:1440,height:1000}}],['mobile',{viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:1}],['narrow',{viewport:{width:320,height:740},isMobile:true,deviceScaleFactor:1}]]) await run(chromium,name,options,base);
    if (process.env.TEST_WEBKIT==='1') await run(webkit,'webkit',devices['iPhone 13'],base);
  } finally {server.close();fs.writeFileSync(path.join(output,'browser-report.json'),JSON.stringify(results,null,2));}
  console.log(JSON.stringify(results,null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
