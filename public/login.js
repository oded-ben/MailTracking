// Sign-in form: POSTs the password to /login, then goes to the dashboard.
(function () {
  var f = document.getElementById('f');
  var p = document.getElementById('p');
  var err = document.getElementById('err');
  f.addEventListener('submit', async function (e) {
    e.preventDefault();
    err.textContent = '';
    try {
      var res = await fetch('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: p.value }),
      });
      var data = await res.json();
      if (data.ok) location.href = '/dashboard';
      else { err.textContent = data.error || 'Sign-in failed.'; p.value = ''; p.focus(); }
    } catch (e) {
      err.textContent = 'Network error.';
    }
  });
})();
