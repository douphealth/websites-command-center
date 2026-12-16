try {
  const t = localStorage.getItem('wcc-theme');
  document.documentElement.dataset.theme = t === 'dark' ? 'dark' : 'light';
} catch {}
