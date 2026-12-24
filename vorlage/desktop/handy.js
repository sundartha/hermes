/* Einstieg: Das Handy ist erst aus. Nach gut einer Sekunde geht der Bildschirm an, es vibriert, und ein Assistent ruft an.
   Danach ist alle 4,2 s ein anderer dran. Überschrift und Handy hören auf dasselbe Ereignis. */
(function () {
  var KI = [['claude', 'Claude'], ['openai', 'ChatGPT'], ['gemini', 'Gemini'], ['muse', 'Muse']], runde = 0;
  var hy = document.querySelector('.hy');
  function sag() { window.dispatchEvent(new CustomEvent('saal-ki', { detail: KI[runde % KI.length] })); }
  sag();
  if (!hy || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  hy.classList.add('aus');
  setTimeout(function () {
    hy.classList.remove('aus'); hy.classList.add('summt');
    setInterval(function () { if (hy.classList.contains('hy-ruht')) return; runde++; sag(); }, 4200);   // ruht, solange jemand am Handy ist (probe.js)
  }, 1400);
})();
