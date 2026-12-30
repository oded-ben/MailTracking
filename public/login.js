// Sign-in form: POSTs the password to /login, then goes to the dashboard.
(function () {
  var p = document.getElementById('p');
  var err = document.getElementById('err');
  var go = document.getElementById('go');
  var show = document.getElementById('show');

  function setError(text) {
    err.textContent = text;
    document.getElementById('field').classList.toggle('bad', !!text);
    p.setAttribute('aria-invalid', String(!!text));
  }

  function setVisible(on) {
    p.type = on ? 'text' : 'password';
    show.textContent = on ? 'Hide' : 'Show';
    show.setAttribute('aria-label', on ? 'Hide password' : 'Show password');
  }
  show.addEventListener('click', function () { setVisible(p.type === 'password'); p.focus(); });

  document.getElementById('f').addEventListener('submit', async function (e) {
    e.preventDefault();
    if (go.disabled) return;
    setError('');
    setVisible(false); // so the browser never keeps it as ordinary form text
    go.disabled = true;
    go.textContent = 'Signing in...';
    try {
      var res = await fetch('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: p.value }),
      });
      var data = await res.json();
      if (data.ok) { location.href = '/dashboard'; return; }
      setError(data.error || 'Sign-in failed.');
      p.value = '';
    } catch (e) {
      setError('No connection. Please try again.');
    }
    go.disabled = false;
    go.textContent = 'Sign in';
    p.focus();
  });
})();
