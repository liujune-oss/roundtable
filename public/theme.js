// Apply the saved palette before the first paint, including on a slow reload.
document.documentElement.dataset.theme =
  localStorage.getItem('roundtable.theme') === 'dark' ? 'dark' : 'light'
