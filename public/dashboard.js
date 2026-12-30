// Dashboard behaviour: search, filters, sorting, selection, delete, the
// Outlook switch, snooze/star and the details panel. Changes are applied to
// the page in place, so the search, filter and scroll position survive them.
// Served as a static file (not inline) so the page can use a strict
// Content-Security-Policy: script-src 'self'.
(function () {
  const $ = (id) => document.getElementById(id);
  const tbody = document.querySelector('#tbl tbody');
  const q = $('q');
  const empty = $('empty');
  const panel = $('panel');
  let filter = 'all';

  const allRows = () => Array.from(tbody.children);
  const shownRows = () => allRows().filter((tr) => !tr.hidden);
  const selectedRows = () => shownRows().filter((tr) => tr.querySelector('.sel').checked);

  const FILTERS = {
    all: () => true,
    waiting: (d) => d.opened === '0' && d.snoozed === '0',
    opened: (d) => d.opened === '1',
    important: (d) => d.important === '1',
    snoozed: (d) => d.snoozed === '1',
  };

  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // ---- Server calls and messages ----

  // Resolves to an error sentence, or '' when it worked.
  async function post(url, body) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) return '';
      if (res.status === 403) return 'You are signed out. Reload the page to sign in again.';
      if (res.status === 404) return 'That email is no longer tracked. Reload the page.';
      return 'That did not work. Please try again.';
    } catch (err) {
      return 'No connection. Please try again.';
    }
  }

  let toastTimer;
  function toast(text, undo) {
    clearTimeout(toastTimer);
    const box = el('div');
    box.appendChild(el('span', '', text));
    if (undo) {
      const b = el('button', '', 'Undo');
      b.addEventListener('click', () => { $('toast').replaceChildren(); undo(); });
      box.appendChild(b);
    }
    $('toast').replaceChildren(box);
    toastTimer = setTimeout(() => $('toast').replaceChildren(), 8000);
  }

  // ---- What is shown ----

  function searchText(tr) {
    const d = tr.dataset;
    if (tr.searchBase === undefined) {
      tr.searchBase = [tr.querySelector('.open').textContent, JSON.parse(d.details).from, tr.querySelector('.c-sent').textContent].join(' ');
    }
    return (tr.searchBase + ' ' + tr.querySelector('.c-status').textContent).toLowerCase();
  }

  function refresh() {
    const rows = allRows();
    const term = q.value.trim().toLowerCase();
    rows.forEach((tr) => {
      tr.hidden = !(FILTERS[filter](tr.dataset) && searchText(tr).includes(term));
      // a row that is filtered out must never stay selected for deletion
      if (tr.hidden) tr.querySelector('.sel').checked = false;
    });
    document.querySelectorAll('.tab').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
      b.querySelector('span').textContent = rows.filter((tr) => FILTERS[b.dataset.filter](tr.dataset)).length;
    });
    empty.hidden = shownRows().length > 0;
    empty.textContent = rows.length
      ? 'Nothing here. Try another filter or clear the search.'
      : 'No tracked emails yet. They show up here after you send one.';
    if (current && (current.hidden || !current.isConnected)) closePanel();
    updateSelection();
  }

  q.addEventListener('input', refresh);
  document.querySelectorAll('.tab').forEach((b) =>
    b.addEventListener('click', () => { filter = b.dataset.filter; refresh(); })
  );

  const SORT_VALUE = {
    subject: (tr) => tr.querySelector('.subject').textContent.toLowerCase(),
    sent: (tr) => Number(tr.dataset.sent),
    rank: (tr) => (tr.dataset.snoozed === '1' ? -1 : Number(tr.dataset.rank)),
  };
  document.querySelectorAll('[data-sort]').forEach((b) => {
    b.addEventListener('click', () => {
      const th = b.closest('th');
      const asc = th.getAttribute('aria-sort') !== 'ascending';
      document.querySelectorAll('th[aria-sort]').forEach((h) => h.removeAttribute('aria-sort'));
      th.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
      const value = SORT_VALUE[b.dataset.sort];
      const rows = allRows().sort((x, y) => {
        const a = value(x), c = value(y);
        const order = typeof a === 'string' ? a.localeCompare(c) : a - c;
        // ties: newest first, whichever way the column is sorted
        return (asc ? order : -order) || y.dataset.sent - x.dataset.sent;
      });
      tbody.append(...rows);
    });
  });

  // ---- Selecting and deleting ----

  let confirming = false;
  function updateSelection() {
    const n = selectedRows().length;
    const shown = shownRows().length;
    confirming = false;
    $('bulk').hidden = n === 0;
    $('bulktext').textContent = n + ' selected';
    $('bulkdel').textContent = 'Delete';
    $('selall').checked = n > 0 && n === shown;
    $('selall').indeterminate = n > 0 && n < shown;
  }

  tbody.addEventListener('change', (e) => { if (e.target.matches('.sel')) updateSelection(); });
  $('selall').addEventListener('change', () => {
    shownRows().forEach((tr) => { tr.querySelector('.sel').checked = $('selall').checked; });
    updateSelection();
  });
  $('bulkcancel').addEventListener('click', () => {
    allRows().forEach((tr) => { tr.querySelector('.sel').checked = false; });
    updateSelection();
  });
  $('bulkdel').addEventListener('click', async () => {
    const rows = selectedRows();
    if (!confirming) {
      confirming = true;
      $('bulktext').textContent = 'Delete ' + rows.length + (rows.length === 1 ? ' email' : ' emails') + ' permanently? This cannot be undone.';
      $('bulkdel').textContent = 'Yes, delete';
      return;
    }
    $('bulkdel').disabled = true;
    const error = await post('/api/delete', { ids: rows.map((tr) => tr.dataset.id) });
    $('bulkdel').disabled = false;
    if (error) { updateSelection(); toast(error); return; }
    rows.forEach((tr) => tr.remove());
    refresh();
    toast(rows.length + ' deleted');
  });

  // ---- Snooze and star ----

  function paint(tr) {
    const d = tr.dataset;
    const snoozed = d.snoozed === '1';
    tr.querySelector('.star').setAttribute('aria-pressed', String(d.important === '1'));
    const b = tr.querySelector('.snooze');
    if (!b) return; // opened: nothing to snooze
    b.textContent = snoozed ? 'Unsnooze' : 'Snooze';
    const chip = tr.querySelector('.chip');
    chip.textContent = snoozed ? 'Snoozed' : d.chip;
    chip.className = 'chip is-' + (snoozed ? 'snoozed' : 'none');
    tr.querySelector('.note').textContent = snoozed ? 'No reminders' : d.note;
  }

  const FLAGS = {
    snoozed: { url: '/api/snooze', on: 'Snoozed, no more reminders', off: 'Reminders are back on' },
    important: { url: '/api/important', on: 'Marked important', off: 'No longer important' },
  };
  async function setFlag(tr, name, value) {
    const button = tr.querySelector(name === 'snoozed' ? '.snooze' : '.star');
    if (button.disabled) return;
    button.disabled = true;
    const error = await post(FLAGS[name].url, { id: tr.dataset.id, [name]: value });
    button.disabled = false;
    if (error) { toast(error); return; }
    tr.dataset[name] = value ? '1' : '0';
    paint(tr);
    refresh();
    toast(value ? FLAGS[name].on : FLAGS[name].off, () => setFlag(tr, name, !value));
  }

  // ---- Details panel ----
  // Built with textContent only - the values come from outside (subjects,
  // User-Agent headers), so never innerHTML.

  let current = null;
  function closePanel(returnFocus) {
    if (!current) return;
    const button = current.querySelector('.open');
    current.classList.remove('current');
    button.setAttribute('aria-expanded', 'false');
    current = null;
    panel.hidden = true;
    if (returnFocus) button.focus();
  }

  function openPanel(tr) {
    const same = tr === current;
    closePanel();
    if (same) return;
    current = tr;
    tr.classList.add('current');
    tr.querySelector('.open').setAttribute('aria-expanded', 'true');
    const info = JSON.parse(tr.dataset.details);

    const head = el('div', 'head');
    const title = el('h2');
    title.appendChild(el('bdi', '', tr.querySelector('.subject').textContent));
    const close = el('button', 'close', '\u00d7');
    close.setAttribute('aria-label', 'Close details');
    close.addEventListener('click', () => closePanel(true));
    head.append(title, close);

    const meta = el('div', 'meta');
    meta.append(
      el('div', '', tr.querySelector('.to').textContent),
      el('div', '', 'From ' + (info.from || 'unknown account')),
      el('div', '', 'Sent with the ' + info.via + ', ' + tr.querySelector('.c-sent').textContent)
    );
    const parts = [head, meta];
    if (info.hint) parts.push(el('p', 'hint', info.hint));

    if (info.opens.length) {
      const list = el('ul', 'hits');
      info.opens.forEach((o) => {
        const li = el('li', o.counted ? 'hit counted' : 'hit');
        li.append(el('strong', '', o.what), el('small', '', o.t));
        list.appendChild(li);
      });
      parts.push(el('h3', '', 'Activity'), list);
      if (info.opens.some((o) => o.ua)) {
        const tech = el('details');
        tech.appendChild(el('summary', '', 'Technical details'));
        info.opens.forEach((o) => { if (o.ua) tech.append(el('div', '', o.t), el('code', '', o.ua)); });
        parts.push(tech);
      }
    }
    panel.replaceChildren(...parts);
    panel.hidden = false;
    panel.scrollTop = 0;
  }

  tbody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr');
    if (!tr) return;
    if (e.target.closest('.star')) setFlag(tr, 'important', tr.dataset.important !== '1');
    else if (e.target.closest('.snooze')) setFlag(tr, 'snoozed', tr.dataset.snoozed !== '1');
    else if (!e.target.closest('.c-sel, .c-act')) openPanel(tr);
  });

  // ---- Header: Outlook switch, menu, light/dark ----

  const outlook = $('outlook');
  async function setOutlook(on) {
    if (outlook.disabled) return;
    outlook.disabled = true;
    const error = await post('/api/addin-switch', { enabled: on });
    outlook.disabled = false;
    if (error) { toast(error); return; }
    outlook.setAttribute('aria-checked', String(on));
    $('outlookword').textContent = on ? 'on' : 'off';
    const warning = document.querySelector('.warning[data-source=addin]');
    if (warning) warning.hidden = !on;
    toast(on ? 'Outlook tracking is on' : 'Outlook tracking is off: new sends are not tracked', () => setOutlook(!on));
  }
  outlook.addEventListener('click', () => setOutlook(outlook.getAttribute('aria-checked') !== 'true'));

  const menu = $('menu');
  function showMenu(on) {
    $('nav').classList.toggle('shown', on);
    menu.setAttribute('aria-expanded', String(on));
  }
  menu.addEventListener('click', () => showMenu(menu.getAttribute('aria-expanded') !== 'true'));
  document.addEventListener('click', (e) => { if (!e.target.closest('#menu, #nav')) showMenu(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (menu.getAttribute('aria-expanded') === 'true') { showMenu(false); menu.focus(); }
    else if (e.target !== q) closePanel(true);
  });

  const root = document.documentElement;
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : systemDark.matches);
  const labelTheme = () => { $('theme').textContent = isDark() ? 'Light' : 'Dark'; };
  $('theme').addEventListener('click', () => {
    root.dataset.theme = isDark() ? 'light' : 'dark';
    try { localStorage.setItem('mt-theme', root.dataset.theme); } catch (e) { /* only for this visit */ }
    labelTheme();
  });
  systemDark.addEventListener('change', labelTheme);
  labelTheme();

  // A browser may restore the search box on Back/reload.
  refresh();
})();
