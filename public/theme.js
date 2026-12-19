try { var t = localStorage.getItem('vos-theme'); if (t) document.documentElement.dataset.theme = t; else if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.dataset.theme = 'dark'; } catch (e) { /* storage unavailable */ }

/* Temporary while a visual direction is being chosen. Append ?skin=ledger,
   ?skin=instrument or ?skin=signal to try one; it sticks until ?skin=default.
   Delete this block and public/skins/ once a direction is picked. */
try {
  var SKINS = ['ledger', 'instrument', 'signal'];
  var asked = new URLSearchParams(location.search).get('skin');
  if (asked) { if (asked === 'default') localStorage.removeItem('vos-skin'); else if (SKINS.indexOf(asked) >= 0) localStorage.setItem('vos-skin', asked); }
  var skin = localStorage.getItem('vos-skin');
  if (skin && SKINS.indexOf(skin) >= 0) {
    document.write('<link rel="stylesheet" href="/skins/' + skin + '.css">');
    if (skin === 'instrument' && !localStorage.getItem('vos-theme')) document.documentElement.dataset.theme = 'dark';
  }
} catch (e) { /* storage unavailable */ }
