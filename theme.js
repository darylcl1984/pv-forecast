'use strict';
// Loaded before the page is drawn, so a saved dark choice never flashes light first.
{
  let saved = null;
  try { saved = localStorage.getItem('solar-forecast-theme'); } catch (e) { /* storage blocked */ }
  document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';
}
