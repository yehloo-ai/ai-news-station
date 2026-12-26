// Filter the existing links without replacing their destinations or the desktop list.
(() => {
  const media = matchMedia('(max-width:768px)');
  const list = document.querySelector('ul.archive');
  if (!list) return;
  const items = [...list.children].map(row => ({
    row, month: row.querySelector('a').getAttribute('href').slice(0,7)
  }));
  const bar = document.createElement('div');
  bar.className = 'archive-jump';
  bar.innerHTML = '<label for="archiveMonth">月份</label><select id="archiveMonth"></select><button type="button">最新一期</button>';
  const select = bar.querySelector('select');
  select.add(new Option('全部月份',''));
  for (const month of new Set(items.map(item => item.month))) select.add(new Option(month,month));
  const url = new URL(location.href);
  const initial = url.searchParams.get('month');
  if (items.some(item => item.month === initial)) select.value = initial;
  function refresh() {
    if (media.matches) list.before(bar);
    else bar.remove();
    for (const {row,month} of items) row.hidden = media.matches && !!select.value && month !== select.value;
  }
  select.onchange = () => {
    if (select.value) url.searchParams.set('month',select.value);
    else url.searchParams.delete('month');
    history.replaceState(history.state,'',url);
    refresh();
    window.scrollTo(0,0);
  };
  bar.querySelector('button').onclick = () => items[0]?.row.querySelector('a').click();
  media.addEventListener('change',refresh);
  refresh();
})();
