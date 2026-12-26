// Reflect the standalone catalogue's existing filters. Keep the original buttons
// as the only data handlers, including when crossing the desktop breakpoint.
(() => {
  const media = matchMedia('(max-width:768px)');
  const search = document.querySelector('.search');
  const free = document.getElementById('freeChip');
  const slot = document.createComment('free');
  const toggle = document.createElement('button');
  const fields = document.createElement('div');
  fields.className = 'catalog-selects';
  fields.id = 'catalogFilters';
  toggle.setAttribute('aria-controls',fields.id);
  const groups = [['类型','.catnav button'],['地区','.chip[data-region]']].map(([title,selector]) => {
    const buttons = [...document.querySelectorAll(selector)];
    const label = document.createElement('label');
    const select = document.createElement('select');
    buttons.forEach((button,i) => select.add(new Option(button.textContent,i)));
    select.onchange = () => { buttons[select.selectedIndex].click(); sync(); };
    label.append(title + ' ▾',select);
    fields.append(label);
    return {buttons,select};
  });
  function sync() {
    for (const {buttons,select} of groups) select.selectedIndex = buttons.findIndex(b=>b.classList.contains('on'));
    toggle.textContent = '筛选' + (groups.some(g=>g.select.selectedIndex>0) ? ' •' : '');
    toggle.setAttribute('aria-expanded',String(!fields.hidden));
    free.setAttribute('aria-pressed',String(free.classList.contains('on')));
  }
  toggle.onclick = () => { fields.hidden = !fields.hidden; sync(); };
  function layout() {
    if (media.matches) {
      free.before(slot);
      search.append(free,toggle);
      search.after(fields);
      fields.hidden = true;
      free.textContent = '免费';
      free.setAttribute('aria-label','仅看完全免费工具');
      free.addEventListener('click',sync);
      sync();
    } else if (slot.isConnected) {
      slot.replaceWith(free);
      free.textContent = '仅看免费';
      free.removeAttribute('aria-pressed');
      free.removeAttribute('aria-label');
      free.removeEventListener('click',sync);
      toggle.remove();
      fields.remove();
    }
  }
  media.addEventListener('change',layout);
  layout();
})();
