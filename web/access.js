document.querySelector('[data-logout]').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetch('/logout', {method: 'POST', headers: {'X-Studio-Request': '1'}});
    if (!response.ok && response.status !== 401) throw new Error();
    location.replace('/login');
  } catch {
    button.disabled = false;
    button.textContent = '退出失败，重试';
  }
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
