/* Hermes, Startbildschirm der Handy-Seite. Entwurf in Bewegung, 24.12.2026.
   Ablauf: Die Seite steht sofort da, das Handy ist noch aus. Kurz darauf geht sein Bildschirm an, es summt, Caesar wird aufmerksam,
   und der Flügel hebt aus dem Logo ab (fluegel.js). Alle 4,2 s ruft ein anderer Assistent an: Name und Logo in der Überschrift und im Handy
   wechseln gemeinsam. Der Schieber folgt dem Finger; schon beim Ziehen richtet sich das Handy auf. Nach dem Annehmen hebt es von der Wand ab,
   Hermes stellt sich vor (Vorschau ohne Ton), nach dem Auflegen setzt es wieder auf.
   Immer nur eine Bewegung zur selben Zeit, und jede hat einen Anlass. */
(function () {
  'use strict';
  var KI = ['claude', 'openai', 'gemini', 'muse'];
  var NAME = { claude: 'Claude', openai: 'ChatGPT', gemini: 'Gemini', muse: 'Muse' };
  var VORSCHAU = [
    'Guten Tag, hier ist Hermes.',
    'Ich telefoniere für deinen Assistenten.',
    'Ich reserviere Tische und frage beim Arzt nach.',
    'Ich gehe ran, wenn jemand zurückruft.',
    'Danach steht in deinem Chat, was dabei herauskam.'
  ];
  var TAKT = 4200;

  var $ = function (id) { return document.getElementById(id); };
  var ki = $('ki'), kiName = $('kiName'), kiLogo = $('kiLogo'), huName = $('huName');
  var hy = document.querySelector('.hy');
  var schieber = hy.querySelector('.hy-schieber'), knopf = hy.querySelector('.hy-knopf');
  var ebene = hy.querySelector('.hy-gespraech'), zeit = ebene.querySelector('.hg-zeit'), stand = ebene.querySelector('.hg-stand'), text = ebene.querySelector('.hg-text'), rot = ebene.querySelector('.hg-auflegen');
  var knopfVb = document.querySelector('.k.verbinden');
  var ruhig = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var STILL = /[?&]still\b/.test(location.search);          // für Standbilder: nichts bewegt sich von selbst
  var runde = 0, zustand = 'klingelt', gewunken = false;
  var wurzel = document.documentElement, LAY_B = wurzel.classList.contains('lay-b');
  var einstieg = document.querySelector('.einstieg'), sicht = document.querySelector('.sicht'), buehne = document.querySelector('.e-buehne'), ort = document.querySelector('.hy-ort');
  var caesar = document.querySelector('.caesar'), schild = document.querySelector('.schild'), h1 = document.querySelector('h1');

  /* Die farbigen Zeichen für die Überschrift stehen schon im Handy im HTML: von dort nimmt die Überschrift sie, nichts lädt nach */
  var BUNT = {};
  KI.forEach(function (k) { BUNT[k] = hy.querySelector('.hy-logos [data-ki="' + k + '"]').getAttribute('src'); });

  /* ── Wer ruft an ── */
  function setz(k) {
    ki.dataset.ki = k; kiName.textContent = NAME[k]; kiLogo.src = BUNT[k]; huName.textContent = NAME[k];
    var wer = zustand === 'klingelt' ? k : 'hermes';       // im Gespräch steht Hermes groß im Handy, darunter „für Claude“
    [].forEach.call(hy.querySelectorAll('[data-ki]'), function (el) { el.classList.toggle('an', el.dataset.ki === (el.classList.contains('hy-grund') ? k : wer)); });
  }
  /* Wer im Handy steht: beim Klingeln der Assistent („über Hermes“), im Gespräch Hermes („für Claude“). Erst geht der eine (leeren), dann kommt der andere (zeigen) */
  function leeren() { [].forEach.call(hy.querySelectorAll('.hy-logos [data-ki],.hy-namen [data-ki],.hu'), function (el) { el.classList.remove('an'); }); }
  function rollen() { [].forEach.call(hy.querySelectorAll('.hu'), function (el) { el.classList.toggle('an', (el.dataset.rolle === 'spricht') === (zustand !== 'klingelt')); }); }
  function zeigen() { setz(KI[runde % KI.length]); rollen(); }
  function wechsel(k) {
    if (ruhig || !ki.animate) { setz(k); return; }
    window.dispatchEvent(new CustomEvent('saal-ki', { detail: k }));
    /* Im Handy geht der alte Anrufer zugleich mit dem Namen in der Überschrift, der neue kommt mit dem neuen Namen */
    [].forEach.call(hy.querySelectorAll('.hy-logos [data-ki],.hy-namen [data-ki]'), function (el) { el.classList.remove('an'); });
    ki.animate([{ opacity: 1, transform: 'none', filter: 'blur(0)' }, { opacity: 0, transform: 'translateY(-.16em)', filter: 'blur(8px)' }], { duration: 340, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' }).finished.then(function () {
      setz(k);
      ki.animate([{ opacity: 0, transform: 'translateY(.2em)', filter: 'blur(8px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: 720, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' })
        .finished.then(function () {
          /* Danach bleibt kein Filter stehen: Safari schneidet sonst die schräge Schrift am rechten Rand ab */
          if (ki.getAnimations) ki.getAnimations().forEach(function (a) { a.cancel(); });
        }, function () {});
    }, function () {});
  }

  /* ── Klingeln: brummen, dann lockt der Knopf ── */
  function einmal(el, klasse) { el.classList.remove(klasse); void el.offsetWidth; el.classList.add(klasse); }
  hy.addEventListener('animationend', function (e) { if (e.target === hy) hy.classList.remove('summt'); });
  knopf.addEventListener('animationend', function () { schieber.classList.remove('lockt'); });
  var uhrTakt = 0, kleine = [];
  function spaeter(f, ms) { var u = setTimeout(f, ms); kleine.push(u); return u; }
  function schlag(ohneSummen) {
    if (zustand !== 'klingelt') return;
    if (!ohneSummen) spaeter(function () { if (zustand === 'klingelt' && !zug) einmal(hy, 'summt'); }, 1300);
    spaeter(function () { if (zustand === 'klingelt' && !zug) einmal(schieber, 'lockt'); }, 2750);
  }
  function klingeln(ohneSummen) {
    clearInterval(uhrTakt); kleine.forEach(clearTimeout); kleine = [];
    if (ruhig || STILL) return;
    schlag(ohneSummen);
    uhrTakt = setInterval(function () { if (zustand !== 'klingelt') return; runde++; wechsel(KI[runde % KI.length]); schlag(); }, TAKT);
  }

  /* ── Auftritt: Alles erscheint gemeinsam, sobald die Bilder entpackt und die Schriften bereit sind, spätestens nach einer Sekunde.
        Bis dahin hält start.css den ersten Bildschirm unsichtbar auf der Wandfarbe; ohne dieses Skript zeigt es ihn nach 1,6 s selbst ── */
  var start = (location.search.match(/[?&]ki=(\w+)/) || [])[1];
  if (start && NAME[start]) { runde = KI.indexOf(start); }
  setz(KI[runde]);
  /* ── Caesar: eine Papierbüste. Sie neigt sich um ihren Fuß; jede Bewegung holt kurz aus und schwingt nach ── */
  var cStand = { x: 0, w: 0 };
  function cForm(x, w) { return 'translateX(' + x.toFixed(1) + 'px) rotate(' + w.toFixed(2) + 'deg)'; }
  function caesarZu(x, w, dauer, weg) {
    var a = cStand; cStand = { x: x, w: w };
    caesar.style.transform = cForm(x, w);
    if (LAY_B) schild.style.transform = 'translateX(' + x.toFixed(1) + 'px)';      // in B hängt das Schild neben ihm und kommt mit ihm ins Bild
    if (ruhig || STILL || !caesar.animate) return;
    weg = weg || [[0, 0], [0.16, -0.16], [0.56, 1.2], [0.76, 0.93], [0.9, 1.03], [1, 1]];      // Anteil des Wegs: ausholen, hin, überschwingen, zur Ruhe
    caesar.animate(weg.map(function (k) { return { offset: k[0], transform: cForm(a.x + (x - a.x) * k[1], a.w + (w - a.w) * k[1]), easing: 'cubic-bezier(.4,0,.4,1)' }; }), { duration: dauer || 1100 });
    if (LAY_B && a.x !== x) schild.animate(weg.map(function (k) { return { offset: k[0], transform: 'translateX(' + (a.x + (x - a.x) * k[1]).toFixed(1) + 'px)', easing: 'cubic-bezier(.4,0,.4,1)' }; }), { duration: dauer || 1100 });
  }

  /* ── Aufteilung: Größe und Ort von Caesar, Ziel des Handys beim Abheben. Maße der Seite, nicht des Bildschirms (stimmt auch im Rahmen) ── */
  var RUHE = -3.5, cBeiseite = { x: 0, w: -5.4 };            // Caesars Neigung in Ruhe; sein Platz während des Gesprächs
  function aufteilen() {
    var hyL = ort.offsetLeft, hyW = ort.offsetWidth, hyH = ort.offsetHeight, hyT = sicht.offsetTop + buehne.offsetTop + ort.offsetTop, B = einstieg.offsetWidth, H = einstieg.offsetHeight;
    /* Caesar: Der Kopf beginnt bei kopfOben, der Fuß steht auf der Unterkante der Wand. Geneigt steht die Nase (27,4 % der Bildbreite) knapp neben dem Handy */
    var kopfOben = sicht.offsetTop + buehne.offsetTop + (LAY_B ? hyH * 0.2 : 2);
    var ch = (H - kopfOben) / 0.798, cw = ch * 930 / 1140, nase = hyL + hyW + (LAY_B ? 14 : 9);
    if (!LAY_B) {                                            // A: Das Ohr (bis 66 % der Bildbreite) bleibt im Bild, sonst wird Caesar kleiner
      var cwMax = (B - 10 - nase) / (0.66 - 0.274);
      if (cw > cwMax) { cw = cwMax; ch = cw * 1140 / 930; }
    }
    var vor = function (w) { return Math.sin(-w * Math.PI / 180) * 0.5 * ch; };     // so weit kommt die Nase nach links, wenn er sich um w Grad neigt
    var links = nase + vor(RUHE) - 0.274 * cw;
    einstieg.style.setProperty('--ch', ch.toFixed(1) + 'px');
    einstieg.style.setProperty('--cl', links.toFixed(1) + 'px');
    cWeite = B - links;                                      // so weit steht Caesar rechts draußen, bevor er ins Bild kommt (B)
    /* Abheben. A: Das Handy kommt dem Betrachter entgegen, wird größer und rückt unter die Überschrift; Caesar macht ihm Platz und schaut vom Rand aus zu.
       B: Das Handy bleibt an seinem Platz und richtet sich nur auf; Caesar beugt sich vor */
    var rs = 1.02, rx = 0, ry = 0;
    if (!LAY_B) {
      var oben = sicht.offsetTop + h1.offsetTop + h1.offsetHeight + 18, unten = sicht.offsetTop + sicht.offsetHeight - 14, randL = 34, blick = 104;
      rs = Math.max(1, Math.min(1.6, (unten - oben) / hyH, (B - randL - blick - 12) / hyW));
      rx = randL + hyW * rs / 2 - (hyL + hyW / 2); ry = (oben + unten) / 2 - (hyT + hyH / 2);
      cBeiseite = { x: randL + hyW * rs + 12 - (nase + vor(RUHE) - vor(-5.5)), w: -5.5 };
    }
    einstieg.style.setProperty('--rs', rs.toFixed(4)); einstieg.style.setProperty('--rx', rx.toFixed(1) + 'px'); einstieg.style.setProperty('--ry', ry.toFixed(1) + 'px');
  }
  var cWeite = 200;
  aufteilen(); addEventListener('resize', aufteilen);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(aufteilen);
  /* In B steht Caesar zuerst rechts außerhalb des Bildes */
  if (LAY_B && !ruhig && !STILL) { cStand = { x: cWeite * 0.86, w: 7 }; caesar.style.transform = cForm(cStand.x, cStand.w); schild.style.transform = 'translateX(' + cStand.x.toFixed(1) + 'px)'; }
  else if (ruhig || STILL) { cStand = { x: 0, w: RUHE }; caesar.style.transform = cForm(0, RUHE); hy.classList.remove('aus'); }

  /* ── Auftakt: Das Handy geht an und summt. Caesar wird aufmerksam: In A beugt er sich zum Handy, in B kommt er von rechts ins Bild.
        Zugleich hebt der Flügel aus dem Logo ab (fluegel.js hört auf „hermes-klingelt“) ── */
  function auftakt() {
    if (ruhig || STILL) return;
    /* Eines nach dem anderen: erst das Handy, dann Caesar, dann der Flügel */
    setTimeout(function () { hy.classList.remove('aus'); einmal(hy, 'summt'); klingeln(true); }, 400);
    setTimeout(function () {
      if (LAY_B) caesarZu(0, RUHE, 1000, [[0, 0], [0.6, 1.028], [0.82, 0.993], [1, 1]]);      // Marmor ist schwer: kaum Überschwingen
      else caesarZu(0, RUHE, 1000);
    }, 650);
    setTimeout(function () { window.dispatchEvent(new CustomEvent('hermes-klingelt')); }, LAY_B ? 1450 : 1350);
  }

  var da = false;
  function auftritt() {
    if (da) return; da = true;
    aufteilen();
    /* „bereit“ blendet ein. Hat start.css den Bildschirm schon selbst gezeigt, bleibt er einfach stehen („da“) */
    document.documentElement.classList.add(+getComputedStyle(sicht).opacity > 0 ? 'da' : 'bereit');
    auftakt();
  }
  var warten = [].map.call(einstieg.querySelectorAll('img'), function (b) { return b.decode ? b.decode() : null; });
  if (document.fonts && document.fonts.load) {
    ['1em "Instrument Serif"', 'italic 1em "Instrument Serif"', '500 1em "Space Grotesk"', '500 1em Inter'].forEach(function (f) { warten.push(document.fonts.load(f)); });
  }
  /* Ein Bild oder eine Schrift, die nicht lädt, hält den Auftritt nicht auf */
  Promise.all(warten.map(function (p) { return p && p.then ? p.then(null, function () {}) : p; })).then(auftritt);
  setTimeout(auftritt, 1000);

  /* ── Annehmen: Knopf folgt dem Finger, auch wenn das Handy schräg steht. Antippen genügt ebenfalls ── */
  var zug = null;
  function setzP(p) { schieber.style.setProperty('--p', (+p).toFixed(4)); einstieg.style.setProperty('--zug', (+p).toFixed(4)); }
  function mitte() { var r = knopf.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  schieber.addEventListener('pointerdown', function (e) {
    if (zustand !== 'klingelt' || !da || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (zug) { zug = null; setzP(0); }                       // ein verlorener Finger darf den Schieber nicht sperren
    e.preventDefault();
    schieber.classList.remove('lockt'); hy.classList.remove('summt'); schieber.classList.add('zieht'); einstieg.classList.add('greift');
    setzP(0); var a = mitte(); setzP(1); var b = mitte(); setzP(0);
    var vx = b.x - a.x, vy = b.y - a.y;
    zug = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: vx, vy: vy, l2: vx * vx + vy * vy || 1, p: 0, t: Date.now(), weg: 0, amKnopf: knopf.contains(e.target) };
    try { schieber.setPointerCapture(e.pointerId); } catch (_) {}
  });
  window.addEventListener('pointermove', function (e) {
    if (!zug || e.pointerId !== zug.id) return;
    var dx = e.clientX - zug.x, dy = e.clientY - zug.y;
    zug.weg = Math.max(zug.weg, Math.abs(dx) + Math.abs(dy));
    if (!zug.amKnopf && zug.weg < 8) return;
    zug.p = Math.max(0, Math.min(1, (dx * zug.vx + dy * zug.vy) / zug.l2));
    setzP(zug.p);
  });
  function los(e) {
    if (!zug || e.pointerId !== zug.id) return;
    var z = zug; zug = null;
    schieber.classList.remove('zieht'); einstieg.classList.remove('greift');
    if (e.type === 'pointerup' && z.p >= 0.72) { setzP(1); setTimeout(annehmen, 170); return; }
    if (e.type === 'pointerup' && z.weg < 8 && Date.now() - z.t < 500) { gleiten(); return; }   // nur angetippt: Der Knopf fährt selbst hinüber
    setzP(0);
  }
  window.addEventListener('pointerup', los);
  window.addEventListener('pointercancel', los);
  schieber.addEventListener('dragstart', function (e) { e.preventDefault(); });
  function gleiten() {
    zustand = 'nimmt-an'; schieber.classList.add('gleitet'); setzP(1);
    setTimeout(function () { schieber.classList.remove('gleitet'); annehmen(); }, ruhig ? 0 : 460);
  }
  knopf.addEventListener('keydown', function (e) {
    if (zustand !== 'klingelt') return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowRight') return;
    e.preventDefault(); gleiten();
  });

  /* ── Gespräch. Mit agentId in hermes-gespraech.js spricht Hermes wirklich; sonst Vorschau ohne Ton (Begrüßung als Schrift, Wort für Wort) ── */
  var lauf = 0, uhren = [], uhrZeit = 0, beginn = 0, conv = null, G = window.HermesGespraech;
  var WORT = G && G.sprache === 'en'
    ? { verbindet: 'connecting …', hoert: 'Hermes is listening', spricht: 'Hermes is speaking', kein: 'No call' }
    : { verbindet: 'verbindet …', hoert: 'Hermes hört zu', spricht: 'Hermes spricht', kein: 'Kein Gespräch' };
  function uhrAn() {
    beginn = Date.now(); zeit.textContent = '0:00'; clearInterval(uhrZeit);
    uhrZeit = setInterval(function () { zeit.textContent = mmss(Math.floor((Date.now() - beginn) / 1000)); }, 250);
  }
  /* Echtes Gespräch: Das Mikrofon wird erst jetzt, nach dem Annehmen, angefragt */
  function echt(meiner) {
    zeit.textContent = WORT.verbindet; stand.textContent = '';
    conv = G.starten({
      verbunden: function () { if (meiner !== lauf) return; uhrAn(); stand.textContent = WORT.hoert; },
      modus: function (spricht) { if (meiner === lauf) stand.textContent = spricht ? WORT.spricht : WORT.hoert; },
      satz: function (t) { if (meiner === lauf) text.textContent = '„' + t + '“'; },
      ende: function () { if (meiner !== lauf) return; conv = null; auflegen(); },
      fehler: function (satz) {
        if (meiner !== lauf) return;
        conv = null; clearInterval(uhrZeit); zeit.textContent = WORT.kein; stand.textContent = ''; text.textContent = satz;
        dann(function () { if (meiner === lauf) auflegen(); }, 7000);
      }
    });
  }
  function dann(f, ms) { var u = setTimeout(f, ms); uhren.push(u); return u; }
  function raeumen() { uhren.forEach(clearTimeout); uhren = []; clearInterval(uhrZeit); }
  function mmss(s) { return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function sag(satz) {
    text.textContent = '';
    if (ruhig) { text.textContent = satz; return 1600; }
    var worte = satz.split(' ');
    worte.forEach(function (w, i) { var s = document.createElement('span'); s.textContent = w; s.style.animationDelay = (i * 0.17) + 's'; text.appendChild(s); });
    return worte.length * 170 + 300;
  }
  function annehmen() {
    if (zustand === 'gespraech') return;
    zustand = 'gespraech'; clearInterval(uhrTakt); kleine.forEach(clearTimeout); kleine = [];
    var meiner = ++lauf; raeumen();
    hy.classList.remove('summt'); hy.classList.add('im-gespraech');
    einstieg.classList.remove('setzt-ab'); einstieg.classList.add('im-ruf'); einstieg.style.setProperty('--zug', 0);   /* das Handy hebt ab */
    caesarZu(cBeiseite.x, cBeiseite.w, LAY_B ? 900 : 760, LAY_B ? null : [[0, 0], [0.6, 1.05], [0.82, 0.985], [1, 1]]);   /* A: Caesar macht Platz und schaut vom Rand zu. B: Er beugt sich vor und hört mit */
    leeren(); setTimeout(function () { if (meiner === lauf) zeigen(); }, ruhig ? 0 : 340);
    ebene.removeAttribute('aria-hidden'); knopf.tabIndex = -1; rot.tabIndex = 0;
    text.textContent = '';
    if (G && G.bereit()) { echt(meiner); return; }
    stand.textContent = 'Vorschau ohne Ton'; uhrAn();
    var i = 0;
    dann(function weiter() {
      if (meiner !== lauf) return;
      if (i >= VORSCHAU.length) { dann(function () { if (meiner === lauf) auflegen(); }, 2600); return; }
      var dauer = Math.max(sag('„' + VORSCHAU[i++] + '“'), 1200);
      dann(weiter, dauer + 1500);
    }, 700);
  }
  function auflegen() {
    if (zustand !== 'gespraech') return;
    lauf++; raeumen();
    if (conv) { conv.auflegen(); conv = null; }
    zeit.textContent = 'Anruf beendet'; stand.textContent = ''; text.textContent = '';
    zustand = 'endet';
    setTimeout(function () {
      /* Erst verblasst das Gespräch an seinem Platz, dann steht das Klingelbild wieder da. Nie zwei Bewegungen übereinander */
      hy.classList.add('geht'); leeren();
      einstieg.classList.add('setzt-ab'); einstieg.classList.remove('im-ruf');             /* das Handy setzt wieder auf */
      setTimeout(function () { einstieg.classList.remove('setzt-ab'); }, 700);
      caesarZu(0, RUHE, 950);
      setTimeout(function () {
        hy.classList.add('sprung'); hy.classList.remove('im-gespraech'); hy.classList.remove('geht');
        ebene.setAttribute('aria-hidden', 'true'); rot.tabIndex = -1; knopf.tabIndex = 0;
        schieber.classList.add('zieht'); setzP(0); void schieber.offsetWidth; schieber.classList.remove('zieht');
        hy.classList.remove('sprung');
        /* Der Bildschirm geht aus. Nach einer Pause ruft der nächste Assistent an: Name oben und Handy wechseln gemeinsam */
        zustand = 'pause'; hy.classList.add('aus');
        winken();
        setTimeout(function () {
          if (zustand !== 'pause') return;
          zustand = 'klingelt'; runde++; wechsel(KI[runde % KI.length]);
          setTimeout(function () { rollen(); hy.classList.remove('aus'); if (!ruhig) einmal(hy, 'summt'); }, ruhig ? 0 : 360);   // das Handy geht an, wenn der neue Name kommt
          klingeln(true);
        }, ruhig ? 0 : 1150);
      }, ruhig ? 0 : 340);
    }, 900);
  }
  rot.addEventListener('click', auflegen);
  window.addEventListener('pagehide', function () { if (conv) conv.auflegen(); });

  /* Nach dem ersten Gespräch fächern die vier Logos im Knopf einmal auf */
  function winken() {
    if (gewunken || ruhig) return; gewunken = true;
    setTimeout(function () { knopfVb.classList.add('wink'); setTimeout(function () { knopfVb.classList.remove('wink'); }, 1100); }, 350);
  }

  /* ── „Assistenten verbinden“: Auswahl als Blatt von unten ── */
  var d = $('vb');
  if (d && d.showModal) {
    /* Schleier in der Seite statt gefärbtem Hintergrund hinter dem Blatt (Grund in start.css). Er beginnt am oberen Bildschirmrand, auch wenn gescrollt ist */
    var schleier = function (an) {
      var w = document.documentElement;
      if (an) w.style.setProperty('--so', Math.max(0, window.scrollY || 0) + 'px');
      w.classList.toggle('vb-offen', an);
    };
    d.addEventListener('close', function () { schleier(false); });
    window.addEventListener('scroll', function () { if (d.open) schleier(true); }, { passive: true });
    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-verbinden]')) { schleier(true); d.showModal(); try { $('vb-t').focus({ preventScroll: true }); } catch (_) {} }   // Fokus auf die Überschrift, nicht auf das Schließen-Kreuz
      else if (e.target === d || e.target.closest('[data-zu]')) d.close();
    });
    var kopie = $('vb-kopie');
    kopie.addEventListener('click', function () {
      var zitat = $('vb-prompt'), t = zitat.textContent;
      var fertig = function () { kopie.textContent = 'Kopiert'; setTimeout(function () { kopie.textContent = 'Auftrag kopieren'; }, 1800); };
      /* Darf die Seite nicht in die Zwischenablage schreiben, zeigt sie den ganzen Auftrag und markiert ihn */
      var vonHand = function () {
        zitat.classList.add('ganz'); kopie.textContent = 'Markiert: jetzt kopieren';
        try { var r = document.createRange(); r.selectNodeContents(zitat); var s = getSelection(); s.removeAllRanges(); s.addRange(r); } catch (_) {}
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(fertig, vonHand); else vonHand();
    });
  }

  /* Am Rechner steht die Seite in einem Rahmen in Handygröße. Ist das Fenster niedriger als der Rahmen, wird er als Ganzes verkleinert,
     damit der erste Bildschirm vollständig zu sehen ist. Auf dem Handy passiert hier nichts. */
  var rahmen = document.querySelector('.rahmen'), breit = matchMedia('(min-width:560px)');
  function einpassen() {
    var w = document.documentElement.style;
    if (!breit.matches) { rahmen.style.transform = rahmen.style.marginBottom = ''; w.removeProperty('--rs'); w.removeProperty('--rb'); return; }
    var s = Math.max(0.5, Math.min(1, (innerHeight - 48) / 714));
    rahmen.style.transform = s < 1 ? 'scale(' + s.toFixed(4) + ')' : '';
    rahmen.style.marginBottom = s < 1 ? (-(1 - s) * rahmen.offsetHeight).toFixed(1) + 'px' : '';
    /* Das Blatt „Assistenten verbinden“ richtet sich nach dem Rahmen: gleiche Breite, gleicher unterer Rand */
    w.setProperty('--rs', s.toFixed(4));
    w.setProperty('--rb', Math.max(0, innerHeight - rahmen.getBoundingClientRect().bottom).toFixed(1) + 'px');
  }
  einpassen(); addEventListener('resize', einpassen);

  /* Für Standbilder und Prüfungen */
  window.HERMES_START = { setz: setz, annehmen: annehmen, auflegen: auflegen, sag: sag, aufteilen: aufteilen };
})();
