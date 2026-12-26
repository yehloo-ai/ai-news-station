// Responsive enhancements for the station. Desktop keeps its original controls.
window.MobilePanels = (() => {
  const media = matchMedia('(max-width: 768px)');
  const enabled = () => media.matches;
  const get = selector => document.querySelector(selector);
  const searchTerm = () => (new URL(location.href).searchParams.get('newsQ') || '').trim().toLowerCase();
  let panel;

  function open(trigger, title, body) {
    panel?.close();
    const dialog = document.createElement('dialog');
    panel = dialog;
    dialog.className = 'phone-panel';
    dialog.setAttribute('aria-labelledby', 'panelTitle');
    dialog.innerHTML = `<header><h2 id="panelTitle">${title}</h2><button autofocus type="button">关闭</button></header>${body}`;
    const y = scrollY;
    trigger.setAttribute('aria-expanded','true');
    dialog.querySelector('header button').onclick = () => dialog.close();
    // WebKit can skip buttons when full keyboard access is off. Keep Tab in
    // this sheet and leave native arrow navigation within radio groups intact.
    dialog.onkeydown = event => {
      if (event.key !== 'Tab' || event.altKey || event.metaKey || event.ctrlKey) return;
      const controls = [...dialog.querySelectorAll('button:enabled,select:enabled,a[href],summary,input:checked,input[type=checkbox]')]
        .filter(node => node.getClientRects().length);
      const current = controls.indexOf(document.activeElement);
      event.preventDefault();
      controls[(current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
    };
    dialog.onclick = event => {
      if (event.target === dialog && event.clientY < dialog.getBoundingClientRect().top) dialog.close();
    };
    dialog.onclose = () => {
      trigger.setAttribute('aria-expanded','false');
      dialog.remove();
      if (panel !== dialog) return;
      panel = null;
      if (trigger.isConnected && !dialog.returnValue) {
        trigger.focus({preventScroll:true});
        scrollTo(0, y);
      }
    };
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  }

  function archive(panel, date) {
    const index = archiveList.findIndex(entry => entry.date === date);
    const latest = archiveList[0].date;
    const source = get('.daily-source-mobile');
    const adjacent = (label, entry, path) => `<button class="edition-arrow" type="button"
      aria-label="${label}${entry ? ' ' + entry.date : '（无可用期次）'}" ${entry ? `data-date="${entry.date}"` : 'disabled'}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg></button>`;
    const next = index >= 0 ? archiveList[index - 1] : archiveList.filter(entry=>entry.date>date).pop();
    panel.innerHTML = `<div class="edition-stepper">
      ${adjacent('上期', archiveList.find(entry=>entry.date<date), 'M15 5l-7 7 7 7')}
      <button id="calendarBtn" aria-label="选择日报日期 ${date}" aria-haspopup="dialog">${date.replaceAll('-', '/')} ▾</button>
      ${adjacent('下期', next, 'M9 5l7 7-7 7')}
      </div><div class="edition-options">${date < latest ? `<button class="edition-latest" data-date="${latest}">回到最新</button>` : ''}</div>`;
    if (source) panel.querySelector('.edition-options').append(source);
    panel.onclick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.dataset.date) loadDailyDate(button.dataset.date);
      else calendar(button, date);
    };
  }

  function calendar(trigger, date) {
    const dates = new Map(archiveList.map(entry => [entry.date, entry.count]));
    const months = [...new Set(archiveList.map(entry => entry.date.slice(0,7)))];
    const dialog = open(trigger, '选择日报', `<div class="panel-body">
      <div class="recent-days">${archiveList.slice(0,3).map(({date},i) =>
        `<button data-date="${date}">${i ? date.slice(5) : '最新一期'}</button>`).join('')}</div>
      <div class="month-nav"><button aria-label="上个月">‹</button><select aria-label="选择月份">
      ${months.map(ym => `<option ${date.startsWith(ym) ? 'selected' : ''}>${ym}</option>`).join('')}
      </select><button aria-label="下个月">›</button></div>
      <div class="days"></div><p>有底色的日期可阅读，灰色日期暂无日报。</p>
      <a href="daily/">全部存档 · ${dates.size} 期 ↗</a></div>`);
    const select = dialog.querySelector('select');
    const [prev, next] = dialog.querySelectorAll('.month-nav button');
    function paint() {
      const ym = select.value;
      const [year, month] = ym.split('-').map(Number);
      prev.disabled = select.selectedIndex === months.length - 1;
      next.disabled = select.selectedIndex === 0;
      const cells = [...'一二三四五六日'].map(day => `<span>${day}</span>`);
      const offset = (new Date(year,month-1,1).getDay()+6)%7;
      for (let i=0;i<offset;i++) cells.push('<span></span>');
      for (let n=1;n<=new Date(year,month,0).getDate();n++) {
        const key = ym + '-' + String(n).padStart(2,'0');
        const count = dates.get(key);
        cells.push(`<button data-date="${key}" aria-label="${key} ${count == null ? '暂无日报' : count+'条'}"
          ${dates.has(key) ? '' : 'disabled'} aria-pressed="${key===date}">${n}</button>`);
      }
      dialog.querySelector('.days').innerHTML = cells.join('');
    }
    prev.onclick = () => { select.selectedIndex++; paint(); };
    next.onclick = () => { select.selectedIndex--; paint(); };
    select.onchange = paint;
    paint();
    dialog.addEventListener('click', event => {
      const day = event.target.closest('[data-date]');
      if (!day || day.disabled) return;
      dialog.close(day.dataset.date === date ? '' : 'navigate');
      if (day.dataset.date !== date) loadDailyDate(day.dataset.date);
    });
  }

  const rememberDate = () => history.replaceState({...history.state, dailyY:scrollY}, '', location.href);
  function restoreDate(ready) {
    const y = history.state?.dailyY;
    if (typeof y === 'number') ready.then(() => requestAnimationFrame(() => {
      if (activeTab === 'daily') scrollTo(0,y);
    }));
  }
  function dateChanged() {
    const target = get('#calendarBtn') || get('#main .empty-state button');
    target?.focus({preventScroll:true});
    scrollTo(0,0);
  }

  function options(list, selected, name) {
    return list.map(({val,label}) => `<label><input type="radio" name="${name}" value="${esc(val)}"
      ${selected===val?'checked':''}><span>${esc(label)}</span></label>`).join('');
  }

  function advanced(trigger, tools) {
    const categories = tools && [{val:'all',label:'全部'}, ...cache.tools.data.categories.map(c=>({val:c.id,label:c.name}))];
    const regions = ['all','国产','海外'].map(val => ({val,label:val==='all'?'全部':val}));
    const select = (label, name, choices, value) => `<label class="filter-select">${label}
      <select name="${name}">${choices.map(c => `<option value="${esc(c.val)}" ${c.val===value?'selected':''}>${esc(c.label)}</option>`).join('')}</select></label>`;
    const fields = tools
      ? select('类型','cat',categories,toolFil.cat) + select('地区','source',regions,toolFil.region)
      : `<fieldset><legend>来源</legend>${options(SRC_PILLS,allSrcFilter,'source')}</fieldset>`;
    const dialog = open(trigger, tools ? '筛选工具' : '筛选动态', `<form>
      <div class="panel-body">${fields}</div>
      <footer><button type="button">重置条件</button><button class="confirm">应用筛选</button></footer></form>`);
    const form = dialog.querySelector('form');
    form.querySelector('footer button').onclick = () => {
      if (tools) form.elements.cat.value = 'all';
      form.elements.source.value = 'all';
    };
    form.onsubmit = event => {
      event.preventDefault();
      const data = new FormData(form);
      dialog.close();
      if (tools) {
        toolFil = {cat:data.get('cat'),region:data.get('source'),free:toolFil.free};
        filterToolsRun();
      } else setNews(allCatFilter,data.get('source'));
    };
  }

  function setNews(cat, source) {
    allCatFilter = cat;
    allSrcFilter = source;
    updateRoute({category:cat==='all'?null:cat,source:source==='all'?null:source},true);
    moveSeg('segCat', CAT_PILLS, cat);
    moveSeg('segSrc', SRC_PILLS, source);
    refilterAll();
  }

  function selected(container, filters, clear, showClear) {
    container.replaceChildren();
    for (const [label, remove] of filters) {
      const button = document.createElement('button');
      button.textContent = label + ' ×';
      button.setAttribute('aria-label','移除'+label);
      button.onclick = () => {
        remove();
        (container.querySelector('button') || get('.more-filter')).focus({preventScroll:true});
      };
      container.append(button);
    }
    if (showClear && filters.length) {
      const reset = document.createElement('button');
      reset.textContent = '清空';
      reset.onclick = clear;
      container.append(reset);
    }
  }

  function toolControls(q, shown) {
    const controls = get('.tool-controls');
    if (!controls) return;
    if (!controls.querySelector('.more-filter')) {
      get('#toolSearch').placeholder = '搜索工具';
      get('#toolFreeChip').textContent = '免费';
      get('#toolFreeChip').setAttribute('aria-label','仅看完全免费工具');
      get('#toolSearch').onkeydown = event => {
        if (event.key === 'Enter' && !event.isComposing) event.target.blur();
      };
      controls.insertAdjacentHTML('beforeend','<button class="more-filter" aria-haspopup="dialog">筛选</button><div class="applied"></div>');
      const button = controls.querySelector('.more-filter');
      button.onclick = () => advanced(button,true);
    }
    const field = get('#toolSearch');
    const clear = () => {
      field.value = '';
      toolFil = {cat:'all',region:'all',free:false};
      filterToolsRun();
      field.focus({preventScroll:true});
    };
    const filters = [];
    if (q) filters.push([q,()=>{field.value='';filterToolsRun();}]);
    if (toolFil.cat!=='all') filters.push([cache.tools.data.categories.find(c=>c.id===toolFil.cat)?.name,()=>filterToolsCat('all')]);
    if (toolFil.region!=='all') filters.push([toolFil.region,()=>filterToolsRegion('all')]);
    selected(controls.querySelector('.applied'),filters,clear,shown);
    if (!shown) {
      get('#toolEmpty').innerHTML = '<p>没有匹配的工具</p>' + (toolFil.free ? '<p>仅显示完全免费工具，不含免费额度。</p>' : '') + '<button>清空搜索和筛选</button>';
      get('#toolEmpty button').onclick = clear;
    }
  }

  function newsControls(count) {
    const bar = get('.cat-filter-bar');
    if (!bar) return;
    if (!get('#newsSearch')) {
      bar.insertAdjacentHTML('beforebegin',`<input id="newsSearch" type="search" placeholder="搜索动态" aria-label="搜索动态">`);
      const field = get('#newsSearch');
      field.value = searchTerm();
      field.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) field.blur();
      });
      field.oninput = () => {
        updateRoute({newsQ:field.value.trim()||null},true);
        refilterAll();
      };
      bar.insertAdjacentHTML('beforeend','<button class="more-filter" aria-haspopup="dialog">筛选</button>');
      bar.insertAdjacentHTML('afterend','<div class="applied"></div>');
      const button = bar.querySelector('.more-filter');
      button.onclick = () => advanced(button,false);
    }
    const field = get('#newsSearch');
    const clearSearch = () => {field.value='';updateRoute({newsQ:null},true);};
    const clear = () => {clearSearch();setNews('all','all');field.focus({preventScroll:true});};
    const filters = [];
    if (searchTerm()) filters.push([searchTerm(),()=>{clearSearch();refilterAll();}]);
    if (allCatFilter!=='all') filters.push([CAT_PILLS.find(c=>c.val===allCatFilter).label,()=>switchAllCat('all')]);
    if (allSrcFilter!=='all') filters.push(['官方',()=>switchAllSrc('all')]);
    selected(get('.applied'),filters,clear,count);
    if (!count && filters.length) {
      const wrap = get('#allListWrap');
      wrap.innerHTML = '<div role="status" class="empty-state"><p>没有匹配的动态</p><button>清空搜索和筛选</button></div>';
      wrap.querySelector('button').onclick = clear;
    }
  }

  async function sources(trigger) {
    const line = trigger.closest('.feed-source-line') || get('.feed-source-line:not(.daily-source-desktop)');
    const names = [...(line?.querySelectorAll('.source-popover-item') || [])].map(node => node.textContent.trim());
    const dialog = open(trigger, '来源与采集状态', `<div class="panel-body">
      <div class="health-summary" role="status">正在读取采集记录…</div>
      <p>上方统计全站订阅和网页入口。下方署名只统计当前频道，同一署名可对应多个入口。</p>
      <details><summary>本页署名来源 · ${names.length} 个</summary>
      <ul>${names.map(name=>`<li>${esc(name)}</li>`).join('')}</ul></details>
      <div class="health-list"></div><a href="about/#sources">来源说明与纠错 ↗</a></div>`);
    const summary = dialog.querySelector('.health-summary');
    try {
      const {data,stale} = await stationData.get('data/source-health.json',{validate:d=>Array.isArray(d?.sources)&&d.sources.length>0});
      if (!dialog.open) return;
      const groups = [
        ['异常',data.sources.filter(s=>!['ok','stale'].includes(s.status))],
        ['缓存',data.sources.filter(s=>s.status==='stale')],
        ['正常',data.sources.filter(s=>s.status==='ok')]
      ];
      summary.innerHTML = `<p>${stale?'已保存的检查记录':'全站采集入口'} · ${esc(Station.formatUpdated(data.checkedAt))}</p>
        <div>${groups.map(([label,items])=>`<strong>${label} ${items.length}</strong>`).join('')}</div>`;
      dialog.querySelector('.health-list').innerHTML = groups.map(([label,items],index) =>
        !items.length ? '' : `<details ${index===0?'open':''}><summary>${label}入口 · ${items.length}</summary><ul>
        ${items.map(source=>{
          const url = Station.safeURL(source.alternate || source.url);
          const reason = /403|forbidden/i.test(source.error) ? '访问受限' : /timeout|timed out/i.test(source.error) ? '请求超时' : '未获取有效条目';
          const status = index===0 ? reason : index===1 ? (source.cachedCount||0)+' 条缓存' : (source.alternate?'备用入口 · ':'')+source.count+' 条有效内容';
          return `<li>${url?`<a target="_blank" rel="noopener" href="${esc(url)}">${esc(source.name)} ↗</a>`:esc(source.name)}
            <small>${esc(status)}${source.lastSuccessAt?' · 最近成功 '+esc(Station.formatUpdated(source.lastSuccessAt)):''}</small></li>`;
        }).join('')}</ul></details>`).join('');
    } catch {
      summary.textContent = '暂时无法读取检查记录，采集状态未知。';
    }
  }

  document.addEventListener('click', event => {
    if (!enabled()) return;
    const trigger = event.target.closest('.source-info summary, #dataStatus a[href="about/#sources"]');
    if (!trigger || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    sources(trigger);
  }, true);
  window.addEventListener('popstate', () => panel?.close('navigate'));
  // Keep the return control in the sticky header, outside the reading surface.
  function placeReturn() {
    const button = get('#backToTop');
    if (enabled()) get('.mobile-refresh-btn').before(button);
    else if (button.closest('.mobile-header')) get('#mobileNav').before(button);
  }
  // Some mobile browsers resize only the visual viewport for the software keyboard.
  function syncKeyboard() {
    const field = document.activeElement;
    const open = enabled() && field?.matches('input[type=search]') &&
      (innerHeight - (window.visualViewport?.height || innerHeight) > 100 || innerHeight < 500);
    get('#mobileNav').classList.toggle('keyboard-open', !!open);
  }
  window.visualViewport?.addEventListener('resize', syncKeyboard);
  window.addEventListener('resize', syncKeyboard);
  document.addEventListener('focusin', syncKeyboard);
  document.addEventListener('focusout', () => requestAnimationFrame(syncKeyboard));
  placeReturn();
  media.addEventListener('change', () => {
    placeReturn();
    panel?.close();
    if (['all','tools','daily','timeline','funding','featured'].includes(activeTab)) switchTab(activeTab,{history:false});
  });
  return {enabled,archive,searchTerm,newsControls,toolControls,rememberDate,restoreDate,dateChanged};
})();
