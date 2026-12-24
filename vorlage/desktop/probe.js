/* Das Handy im Einstieg lässt sich bedienen: Knopf nach rechts ziehen = annehmen, danach Gesprächsbild, Auflegen = zurück.
   Wechsel der Assistenten und Summen (handy.js) ruhen, solange .hy die Klasse „hy-ruht“ trägt. */
(function () {
  'use strict';
  var TX = window.HERMES_I18N.t;                                               // Texte in der gewählten Sprache (sprache.js)
  var G = window.HermesGespraech;                                              // das echte Gespräch: hermes-gespraech.js (dort steht auch die agentId)
  var VORSCHAU = [TX('ruf.vorschau1'), TX('ruf.vorschau2'), TX('ruf.vorschau3'), TX('ruf.vorschau4'), TX('ruf.vorschau5')];

  var hy = document.querySelector('.e-buehne .hy'); if (!hy) return;
  var schirm = hy.querySelector('.hy-schirm'), schieber = hy.querySelector('.hy-schieber'), knopf = hy.querySelector('.hy-knopf');
  if (!schirm || !schieber || !knopf) return;
  var ruhig = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var zustand = 'klingelt', angenommen = false, perTaste = false;

  /* ── Bedienbar auch für Tastatur und Vorleser ── */
  var buehne = hy.closest('.e-buehne');
  if (buehne) { buehne.setAttribute('role', 'group'); buehne.setAttribute('aria-label', TX('start.handyAria')); }
  hy.removeAttribute('aria-hidden');
  [].forEach.call(hy.querySelectorAll('.hy-taste,.hy-grund,.hy-insel,.hy-leiste,.hy-mini,.hy-txt,.hy-balken,.hy-logos'), function (el) { el.setAttribute('aria-hidden', 'true'); });
  knopf.setAttribute('role', 'button'); knopf.setAttribute('tabindex', '0'); knopf.setAttribute('aria-label', TX('ruf.annehmen'));

  /* ── Gesprächsbild: eigene Ebene im selben Handy ── */
  var ebene = document.createElement('div');
  ebene.className = 'hy-gespraech'; ebene.setAttribute('aria-hidden', 'true');
  ebene.innerHTML =
    '<div class="hg-zeit" role="timer">0:00</div>' +
    '<div class="hg-pegel" aria-hidden="true">' + new Array(14).join('<i></i>') + '</div>' +
    '<div class="hg-stand"></div>' +
    '<p class="hg-text" aria-live="polite"></p>' +
    '<div class="hg-tasten">' +
      '<button type="button" class="hg-stumm" aria-pressed="false" tabindex="-1"><b><svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/><path class="hg-strich" d="M4.5 4.5l15 15"/></svg></b>' + TX('ruf.stumm') + '</button>' +
      '<button type="button" class="hg-auflegen" tabindex="-1"><b><svg viewBox="0 0 24 24"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1A17 17 0 0 1 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1z"/></svg></b>' + TX('ruf.auflegen') + '</button>' +
    '</div>';
  schirm.insertBefore(ebene, hy.querySelector('.hy-balken'));
  var zeit = ebene.querySelector('.hg-zeit'), stand = ebene.querySelector('.hg-stand'), text = ebene.querySelector('.hg-text');
  var stumm = ebene.querySelector('.hg-stumm'), rot = ebene.querySelector('.hg-auflegen');
  var balken = [].slice.call(ebene.querySelectorAll('.hg-pegel i'));

  /* ── Hinweis: Der Knopf zuckt von selbst nach rechts, bis jemand zugreift ── */
  var lockUhr = 0;
  function locken(an) { schieber.classList.toggle('lockt', !!an && !angenommen && !ruhig); }
  function beruehrt() {
    clearTimeout(lockUhr); locken(false);
    if (!angenommen) lockUhr = setTimeout(function () { if (zustand === 'klingelt' && !zug) locken(true); }, 7000);
  }
  locken(true);
  function stups() {
    if (!knopf.animate || ruhig) return;
    var w = Math.round(weite() * 0.34);
    knopf.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(' + w + 'px)', offset: 0.32, easing: 'cubic-bezier(.3,0,.2,1)' }, { transform: 'translateX(-5px)', offset: 0.7 }, { transform: 'translateX(2px)', offset: 0.86 }, { transform: 'translateX(0)' }], { duration: 680, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  function weite() { var s = getComputedStyle(schieber), k = getComputedStyle(knopf); return (parseFloat(s.width) || 246) - (parseFloat(k.width) || 48) - 10; }

  /* ── Ziehen: folgt dem Finger 1:1, auch wenn das Handy schräg steht ── */
  var zug = null;
  function setzP(p) { schieber.style.setProperty('--p', (+p).toFixed(4)); }
  function mitte() { var r = knopf.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

  schieber.addEventListener('pointerdown', function (e) {
    if (zustand !== 'klingelt' || zug || hy.classList.contains('aus') || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault(); beruehrt();
    if (!knopf.contains(e.target)) { stups(); return; }
    var jetzt = mitte();                                   // wo der Knopf gerade steht (z. B. vom Anrücken beim Überfahren)
    hy.classList.add('hy-ruht'); schieber.classList.add('zieht');
    setzP(0); var a = mitte(); setzP(1); var b = mitte();  // Zugrichtung auf dem Bildschirm ausmessen: so stimmen Drehung und Größe von selbst
    var vx = b.x - a.x, vy = b.y - a.y, l2 = vx * vx + vy * vy || 1;
    var p0 = Math.max(0, Math.min(1, ((jetzt.x - a.x) * vx + (jetzt.y - a.y) * vy) / l2));
    setzP(p0);
    zug = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: vx, vy: vy, l2: l2, p0: p0, p: p0, t: Date.now(), weg: 0 };
    try { knopf.setPointerCapture(e.pointerId); } catch (_) {}
  });
  window.addEventListener('pointermove', function (e) {
    if (!zug || e.pointerId !== zug.id) return;
    var dx = e.clientX - zug.x, dy = e.clientY - zug.y;
    zug.weg = Math.max(zug.weg, Math.abs(dx) + Math.abs(dy));
    zug.p = Math.max(0, Math.min(1, zug.p0 + (dx * zug.vx + dy * zug.vy) / zug.l2));
    setzP(zug.p);
  });
  function los(e) {
    if (!zug || e.pointerId !== zug.id) return;
    var z = zug; zug = null;
    schieber.classList.remove('zieht');
    if (e.type === 'pointerup' && z.p >= 0.8) { setzP(1); perTaste = false; setTimeout(annehmen, 170); return; }
    setzP(0); hy.classList.remove('hy-ruht');
    if (z.weg < 6 && Date.now() - z.t < 400) stups();      // nur angetippt: kurz zeigen, wohin es geht
  }
  window.addEventListener('pointerup', los);
  window.addEventListener('pointercancel', los);
  schieber.addEventListener('dragstart', function (e) { e.preventDefault(); });
  schieber.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') { clearTimeout(lockUhr); locken(false); } });
  schieber.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse' && !zug) beruehrt(); });

  knopf.addEventListener('keydown', function (e) {
    if (zustand !== 'klingelt' || hy.classList.contains('aus')) return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar' && e.key !== 'ArrowRight') return;
    e.preventDefault(); beruehrt(); hy.classList.add('hy-ruht'); setzP(1); perTaste = true; zustand = 'nimmt-an';
    setTimeout(annehmen, ruhig ? 0 : 380);
  });

  /* ── Gespräch ── */
  var lauf = 0, uhren = [], takt = 0, bild = 0, beginn = 0, spricht = false, conv = null, leise = false;
  function spaeter(f, ms) { var u = setTimeout(f, ms); uhren.push(u); return u; }
  function raeumen() { uhren.forEach(clearTimeout); uhren = []; clearInterval(takt); cancelAnimationFrame(bild); }
  function mmss(s) { return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function uhrAn() {
    beginn = Date.now(); zeit.textContent = '0:00'; clearInterval(takt);
    takt = setInterval(function () { zeit.textContent = mmss(Math.floor((Date.now() - beginn) / 1000)); }, 250);
  }
  function sag(satz, ganz) {                               // Hermes' Worte als Schrift; Wort für Wort, damit man mitliest
    text.classList.remove('fehler'); text.textContent = '';
    var worte = satz.split(' ');
    if (ganz || ruhig) { text.textContent = satz; return 0; }
    worte.forEach(function (w, i) { var s = document.createElement('span'); s.textContent = w + ' '; s.style.animationDelay = (i * 0.17) + 's'; text.appendChild(s); });
    return worte.length * 170 + 300;
  }

  function annehmen() {
    if (zustand === 'gespraech') return;
    zustand = 'gespraech'; angenommen = true; clearTimeout(lockUhr); locken(false);
    var meiner = ++lauf; raeumen(); conv = null; spricht = false; leise = false;
    hy.classList.add('hy-ruht', 'im-gespraech');
    ebene.removeAttribute('aria-hidden'); knopf.setAttribute('tabindex', '-1'); rot.tabIndex = 0;
    stumm.setAttribute('aria-pressed', 'false'); text.textContent = ''; text.classList.remove('fehler'); stand.textContent = '';
    if (perTaste) rot.focus({ preventScroll: true });
    pegel();
    if (G && G.bereit()) echt(meiner); else vorschau(meiner);
  }

  function auflegen(sofort) {
    if (zustand !== 'gespraech') return;
    lauf++; raeumen();
    if (conv) { conv.auflegen(); conv = null; }
    spricht = false; balken.forEach(function (b) { b.style.transform = ''; });
    zeit.textContent = TX('ruf.beendet'); stand.textContent = ''; text.textContent = ''; text.classList.remove('fehler');
    zustand = 'endet';
    setTimeout(function () {
      hy.classList.remove('im-gespraech', 'hy-ruht'); ebene.classList.remove('vorschau', 'echt', 'verbunden');
      ebene.setAttribute('aria-hidden', 'true'); rot.tabIndex = -1; stumm.tabIndex = -1; knopf.setAttribute('tabindex', '0');
      schieber.classList.add('zieht'); setzP(0); void schieber.offsetWidth; schieber.classList.remove('zieht');
      zustand = 'klingelt';
      if (perTaste) knopf.focus({ preventScroll: true });
    }, sofort ? 0 : 900);
  }
  rot.addEventListener('click', function () { auflegen(); });
  window.addEventListener('pagehide', function () { if (conv) conv.auflegen(); });

  /* Ohne Agenten: ehrliche Vorschau ohne Ton. Kein Mikrofon, kein Zuhören, nichts wird geladen. */
  function vorschau(meiner) {
    ebene.classList.add('vorschau'); stand.textContent = TX('ruf.ohneTon'); uhrAn();
    var i = 0;
    (function weiter() {
      if (meiner !== lauf) return;
      if (i >= VORSCHAU.length) { spricht = false; spaeter(function () { if (meiner === lauf) auflegen(); }, 3200); return; }
      spricht = true;
      var dauer = sag(TX('ruf.zitat', { satz: VORSCHAU[i++] }));
      spaeter(function () { spricht = false; }, Math.max(dauer, 1200));
      spaeter(weiter, Math.max(dauer, 1200) + 1300);
    })();
  }

  /* Mit agentId: echtes Gespräch über hermes-gespraech.js. Das Mikrofon wird erst jetzt, nach dem Annehmen, angefragt. */
  function fehler(meiner, satz) {
    if (meiner !== lauf) return;
    clearInterval(takt); spricht = false; ebene.classList.remove('verbunden', 'echt');
    if (conv) { conv.auflegen(); conv = null; }
    zeit.textContent = TX('ruf.kein'); stand.textContent = ''; text.textContent = satz; text.classList.add('fehler');
    spaeter(function () { if (meiner === lauf) auflegen(true); }, 7000);
  }
  function echt(meiner) {
    ebene.classList.add('echt'); zeit.textContent = TX('ruf.verbindet');
    conv = G.starten({
      verbunden: function () { if (meiner !== lauf) return; ebene.classList.add('verbunden'); stumm.tabIndex = 0; uhrAn(); stand.textContent = TX('ruf.hoert'); },
      modus: function (s) { if (meiner !== lauf) return; spricht = s; stand.textContent = spricht ? TX('ruf.spricht') : (leise ? TX('ruf.duStumm') : TX('ruf.hoert')); },
      satz: function (t) { if (meiner === lauf) sag(TX('ruf.zitat', { satz: t }), true); },
      ende: function () { if (meiner !== lauf) return; conv = null; auflegen(); },
      fehler: function (satz) { if (meiner !== lauf) return; conv = null; fehler(meiner, satz); }
    });
  }
  stumm.addEventListener('click', function () {
    if (!conv) return;
    leise = !leise; stumm.setAttribute('aria-pressed', String(leise));
    conv.stumm(leise);
    if (!spricht) stand.textContent = leise ? TX('ruf.duStumm') : TX('ruf.hoert');
  });

  /* Pegel: im echten Gespräch die Lautstärke von Hermes bzw. des Mikrofons, in der Vorschau nur, solange Schrift läuft. */
  var hoehe = balken.map(function () { return 0; });
  function pegel() {
    var t0 = Date.now();
    (function bildlauf() {
      if (zustand !== 'gespraech') return;
      var t = (Date.now() - t0) / 1000, daten = null, n = balken.length;
      if (conv) daten = spricht ? conv.pegel(true) : (leise ? null : conv.pegel(false));
      for (var i = 0; i < n; i++) {
        var m = 1 - Math.abs(i - (n - 1) / 2) / ((n - 1) / 2), ziel = 0;       // zur Mitte hin höher
        if (daten && daten.length) { var k = 2 + Math.floor((1 - m) * Math.min(28, daten.length - 3)); ziel = Math.min(1, (daten[k] || 0) / 190) * (0.55 + 0.45 * m); }
        else if (!conv && spricht && !ruhig) ziel = (0.28 + 0.72 * m) * (0.45 + 0.55 * Math.abs(Math.sin(t * (5.1 + i * 0.83) + i * 1.9) * Math.sin(t * 2.3 + i)));
        hoehe[i] += (ziel - hoehe[i]) * 0.22;
        balken[i].style.transform = 'scaleY(' + (0.12 + 0.88 * hoehe[i]).toFixed(3) + ')';
      }
      bild = requestAnimationFrame(bildlauf);
    })();
  }
})();
