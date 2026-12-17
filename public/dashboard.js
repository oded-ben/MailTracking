// Dashboard behaviour: search, filters, sorting, selection, bulk delete, the
// Outlook switch, snooze/star buttons and the click-to-expand hit history.
// Served as a static file (not inline) so the page can use a strict
// Content-Security-Policy: script-src 'self'.
(function () {
  const tbody = document.querySelector('#tbl tbody');
  const q = document.getElementById('q');
  const empty = document.getElementById('empty');
  let statusFilter = 'all';

  function matchesFilter(tr) {
    if (statusFilter === 'all') return true;
    if (statusFilter === 'snoozed') return tr.dataset.snoozed === '1';
    if (statusFilter === 'important') return tr.dataset.important === '1';
    return tr.dataset.status === statusFilter;
  }

  function applyFilters() {
    const term = q.value.toLowerCase();
    let visible = 0;
    closeDetails();
    tbody.querySelectorAll('tr[data-id]').forEach((tr) => {
      const show = matchesFilter(tr) && tr.textContent.toLowerCase().includes(term);
      tr.style.display = show ? '' : 'none';
      if (show) visible++;
      // a row that is filtered out must never stay selected for deletion
      else tr.querySelector('input.sel').checked = false;
    });
    empty.style.display = visible === 0 ? '' : 'none';
    updateSelection();
  }

  const selAll = document.getElementById('selall');
  const bulkDel = document.getElementById('bulkdel');

  function selectedRows() {
    return Array.from(tbody.querySelectorAll('tr[data-id]')).filter(
      (tr) => tr.style.display !== 'none' && tr.querySelector('input.sel').checked
    );
  }

  function updateSelection() {
    const n = selectedRows().length;
    bulkDel.textContent = 'Delete selected (' + n + ')';
    bulkDel.disabled = n === 0;
    const shown = Array.from(tbody.querySelectorAll('tr[data-id]')).filter((tr) => tr.style.display !== 'none');
    selAll.checked = shown.length > 0 && n === shown.length;
    selAll.indeterminate = n > 0 && n < shown.length;
  }

  const outlookToggle = document.getElementById('outlooktoggle');
  outlookToggle.addEventListener('click', async () => {
    const turnOn = outlookToggle.dataset.on !== '1';
    outlookToggle.disabled = true;
    try {
      const res = await fetch('/api/addin-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: turnOn }),
      });
      if (res.ok) location.reload();
      else { alert('Failed to update.'); outlookToggle.disabled = false; }
    } catch (err) { alert('Network error.'); outlookToggle.disabled = false; }
  });

  selAll.addEventListener('change', () => {
    tbody.querySelectorAll('tr[data-id]').forEach((tr) => {
      if (tr.style.display !== 'none') tr.querySelector('input.sel').checked = selAll.checked;
    });
    updateSelection();
  });

  tbody.addEventListener('change', (e) => {
    if (e.target.matches('input.sel')) updateSelection();
  });

  bulkDel.addEventListener('click', async () => {
    const rows = selectedRows();
    if (!rows.length) return;
    const msg = rows.length === 1
      ? 'Permanently delete 1 tracked email? This cannot be undone.'
      : 'Permanently delete ' + rows.length + ' tracked emails? This cannot be undone.';
    if (!confirm(msg)) return;
    bulkDel.disabled = true;
    try {
      const res = await fetch('/api/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: rows.map((tr) => tr.dataset.id) }),
      });
      if (res.ok) location.reload();
      else { alert('Failed to delete.'); updateSelection(); }
    } catch (err) { alert('Network error.'); updateSelection(); }
  });

  q.addEventListener('input', applyFilters);

  document.querySelectorAll('button.filt').forEach((btn) => {
    btn.addEventListener('click', () => {
      statusFilter = btn.dataset.filter;
      document.querySelectorAll('button.filt').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      applyFilters();
    });
  });

  document.querySelectorAll('#tbl thead th[data-k]').forEach((th) => {
    const idx = th.cellIndex;
    th.addEventListener('click', () => {
      const asc = !th.classList.contains('sort-asc');
      document.querySelectorAll('#tbl thead th').forEach((h) => h.classList.remove('sort-asc', 'sort-desc'));
      th.classList.add(asc ? 'sort-asc' : 'sort-desc');
      closeDetails();
      const rows = Array.from(tbody.querySelectorAll('tr[data-id]'));
      rows.sort((a, b) => {
        let av, bv;
        if (th.dataset.k === 'sent') {
          av = Number(a.dataset.sent); bv = Number(b.dataset.sent);
        } else {
          av = a.children[idx].textContent.trim().toLowerCase();
          bv = b.children[idx].textContent.trim().toLowerCase();
        }
        if (av < bv) return asc ? -1 : 1;
        if (av > bv) return asc ? 1 : -1;
        return 0;
      });
      rows.forEach((r) => tbody.appendChild(r));
    });
  });

  function closeDetails() {
    tbody.querySelectorAll('tr.detail').forEach((d) => d.remove());
  }

  // Click a row to see every pixel hit for it. Built with textContent only -
  // the values come from outside (User-Agent headers), so never innerHTML.
  function toggleDetail(tr) {
    const next = tr.nextElementSibling;
    const wasOpen = next && next.classList.contains('detail');
    closeDetails();
    if (wasOpen) return;
    let h = { opens: [] };
    try { h = JSON.parse(tr.dataset.history); } catch (e) {}
    const d = document.createElement('tr');
    d.className = 'detail';
    const td = document.createElement('td');
    td.colSpan = tr.children.length;
    const head = document.createElement('div');
    head.textContent = 'Registered by: ' + (h.via || 'unknown') + ' · ' +
      (h.opens.length ? h.opens.length + ' pixel hit(s)' : 'no pixel hits yet');
    td.appendChild(head);
    if (h.opens.length) {
      const ul = document.createElement('ul');
      h.opens.forEach((o) => {
        const li = document.createElement('li');
        if (!o.counted) li.className = 'ignored';
        li.textContent = o.t + ' — ' + (o.counted ? 'counted as open' : 'ignored (scanner / too soon)') +
          (o.who ? ' · ' + o.who : '');
        if (o.ua) {
          li.appendChild(document.createTextNode(' '));
          const code = document.createElement('code');
          code.textContent = o.ua;
          li.appendChild(code);
        }
        ul.appendChild(li);
      });
      td.appendChild(ul);
    }
    d.appendChild(td);
    tr.after(d);
  }

  tbody.addEventListener('click', async (e) => {
    const star = e.target.closest('button.star');
    if (star) {
      star.disabled = true;
      try {
        const res = await fetch('/api/important', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: star.dataset.id, important: star.dataset.important !== '1' }),
        });
        if (res.ok) location.reload();
        else { alert('Failed to update.'); star.disabled = false; }
      } catch (err) { alert('Network error.'); star.disabled = false; }
      return;
    }
    const btn = e.target.closest('button.snooze');
    if (!btn) {
      if (e.target.closest('.selcell')) return; // checkbox cell: select, don't expand
      const row = e.target.closest('tr[data-id]');
      if (row) toggleDetail(row);
      return;
    }
    btn.disabled = true;
    const id = btn.dataset.id;
    const nextSnoozed = btn.dataset.snoozed !== '1';
    try {
      const res = await fetch('/api/snooze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, snoozed: nextSnoozed }),
      });
      if (res.ok) location.reload();
      else { alert('Failed to update.'); btn.disabled = false; }
    } catch (err) { alert('Network error.'); btn.disabled = false; }
  });
})();
