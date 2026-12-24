/* Abschnitt #loslegen: Das Bild steht still. Nur beim ersten Erscheinen läuft der Weg einmal ab:
   Satz, Werkzeug, Schnur, Anruf, Zusage, dann wandert die Zusammenfassung als Zettel die Schnur zurück in den Chat.
   Ohne Skript oder mit „weniger Bewegung“ ist alles sofort da. Dazu: Adresse kopieren, Logo des Assistenten wechselt mit dem Einstieg. */
(function () {
  var f = document.querySelector('.ab-szene'); if (!f) return;

  /* Adresse kopieren */
  var k = document.getElementById('ab-kopie'), adr = document.getElementById('ab-adr');
  if (k && adr) k.addEventListener('click', function () {
    var TX = window.HERMES_I18N.t, fertig = function () { k.textContent = TX('vb.kopiert'); k.classList.add('ab-kopiert'); setTimeout(function () { k.textContent = TX('nummer.kopieren'); k.classList.remove('ab-kopiert'); }, 1800); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(adr.textContent).then(fertig, fertig); else fertig();
  });

  /* Im Chatfenster steht der Assistent, der oben gerade anruft */
  var KI = { claude: ['#d97757', 'assets/logo-claude.svg'], openai: ['#131313', 'assets/logo-openai.svg'], gemini: ['#ffffff', 'assets/logo-gemini-farbe.svg'], muse: ['#ffffff', 'assets/logo-muse.svg'] };
  window.addEventListener('saal-ki', function (e) {
    var w = KI[e.detail && e.detail[0]]; if (!w) return;
    [].forEach.call(f.querySelectorAll('.ab-kachel'), function (r) { r.setAttribute('fill', w[0]); });
    [].forEach.call(f.querySelectorAll('.ab-kachel-logo'), function (i) { i.setAttribute('href', w[1]); });
  });

  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  f.classList.add('ab-wartet');

  function rueckweg(bild, dann) {
    var weg = bild.querySelector('.ab-weg'), z = bild.querySelector('.ab-zettel');
    if (!weg || !z || !weg.getTotalLength) { dann(); return; }
    var L = weg.getTotalLength(), t0 = null, DAUER = 1900;
    function schritt(t) {
      if (t0 === null) t0 = t;
      var p = Math.min(1, (t - t0) / DAUER), e = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2, pt = weg.getPointAtLength(L * e);
      z.setAttribute('transform', 'translate(' + pt.x.toFixed(1) + ' ' + pt.y.toFixed(1) + ') rotate(' + (-6 + 10 * Math.sin(p * 9)).toFixed(1) + ')');
      z.style.opacity = p < .08 ? p / .08 : p > .92 ? (1 - p) / .08 : 1;
      if (p < 1) requestAnimationFrame(schritt); else { z.style.opacity = 0; dann(); }
    }
    requestAnimationFrame(schritt);
  }

  var io = new IntersectionObserver(function (es) {
    if (!es.some(function (e) { return e.isIntersecting; })) return;
    io.disconnect();
    f.classList.add('ab-da');
    var bild = [].filter.call(f.querySelectorAll('.ab-bild'), function (b) { return b.getBoundingClientRect().width > 0; })[0];
    setTimeout(function () {
      var ende = function () { f.classList.add('ab-fertig'); };
      if (bild) rueckweg(bild, ende); else ende();
    }, 5000);
  }, { threshold: 0.35 });
  [].forEach.call(f.querySelectorAll('.ab-bild'), function (b) { io.observe(b); });
})();
