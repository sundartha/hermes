/* Bezahl- und Abo-Ansicht (Entwurf, nichts wird gesendet):
   Zustand der Ansicht, das Formular, der eine Flügel, das Gespräch Hermes – Bank und das Stück auf der Säule.
   Der Tarif kommt aus der Adresse (?tarif=starter oder ?tarif=pro), so wie man ihn auf der Startseite angetippt hat.
   Er steht fest und wird hier nicht noch einmal abgefragt. Ohne Angabe gilt Pro.
   Buchen ist zugleich die Registrierung: Name, E-Mail, Zahlungsmittel, ein Knopf. Der Server legt Konto und Abo zusammen an.
   Gibt es zur E-Mail schon ein Konto, bucht er nichts ab und die Ansicht zeigt kontoVorhanden(): „Anmelden und weiter“. */
(function () {
'use strict';
var $ = function (id) { return document.getElementById(id); };
var alle = function (q, wo) { return [].slice.call((wo || document).querySelectorAll(q)); };
if (window.MidasExponat) window.MidasExponat($('exponat'));

/* ── Tarif in der Bestellkarte ── */
var TARIFE = {
  starter: { name: 'Starter', preis: '4,99 €', heute: '6,99 €', balken: 1, menge: 'Gesprächszeit für den Alltag' },
  pro: { name: 'Pro', preis: '9,99 €', heute: '11,99 €', balken: 4, menge: '4× so viel Gesprächszeit' }
};
function setze(key) {
  var t = TARIFE[key];
  $('tName').textContent = t.name; $('rTarif').textContent = 'Hermes ' + t.name;
  $('tPreis').textContent = t.preis; $('rPreis').textContent = t.preis;
  $('tHeute').textContent = t.heute; $('rHeute').textContent = t.heute;
  $('tMenge').textContent = t.menge;
  alle('i', $('tBalken')).forEach(function (i, n) { i.className = n < t.balken ? '' : 'aus'; });
}
var gewaehlt = (/[?&]tarif=(starter|pro)\b/.exec(location.search) || [])[1];

/* ── Zustand der Ansicht. Im Betrieb kommt er vom Server, im Entwurf aus der Adresse (#neu, #abo, #pro, #gekuendigt, #offen;
      #konto zeigt das Formular so, als hätte der Server zur E-Mail schon ein Konto gefunden).
      Teile mit data-nur="…" sind nur in den genannten Zuständen da; „laeuft“ heißt: jeder Zustand außer „neu“. ── */
var STAENDE = {
  neu: { tarif: 'pro' },
  abo: { tarif: 'starter', marke: 'aktiv', zeile: 'Am 14. Januar', wert: '4,99 €' },
  pro: { tarif: 'pro', marke: 'aktiv', zeile: 'Am 14. Januar', wert: '9,99 €', rechn: ['9,99 €', '11,99 €'] },
  gekuendigt: { tarif: 'starter', marke: 'gekündigt', zeile: 'Endet am', wert: '14. Januar' },
  offen: { tarif: 'starter', marke: 'Zahlung offen', zeile: 'Offen', wert: '4,99 €' }
};
function stand() {
  var key = location.hash.slice(1); if (!STAENDE[key]) key = 'neu';
  var s = STAENDE[key];
  document.body.dataset.stand = key;
  alle('[data-nur]').forEach(function (n) {
    var w = n.dataset.nur.split(' ');
    n.hidden = !(w.indexOf(key) >= 0 || (key !== 'neu' && w.indexOf('laeuft') >= 0));
  });
  setze(key === 'neu' && gewaehlt ? gewaehlt : s.tarif);
  if (key !== 'neu') { $('tMarke').textContent = s.marke; $('tHeuteText').textContent = s.zeile; $('tHeute').textContent = s.wert; }
  else $('tHeuteText').textContent = 'Heute';
  alle('.a-betrag').forEach(function (n, i) { n.textContent = (s.rechn || ['4,99 €', '6,99 €'])[i]; });
}
addEventListener('hashchange', stand); stand();

/* ── Das Formular. Geprüft wird hier nur, was ohne Server geht: Name, E-Mail, Haken. Das erste, was fehlt, bekommt den Fokus.
      Im Betrieb legt der Server danach Konto und Abo an und Stripe bestätigt die Zahlung; im Entwurf geht es gleich zur Nummer. ── */
var fName = $('fName'), fMail = $('fMail'), haken = $('fAgb'), vorhanden = $('zVorhanden');
function kontoVorhanden() {          // Antwort des Servers: Zu dieser E-Mail gibt es schon ein Konto, abgebucht wurde nichts
  vorhanden.hidden = false;
  vorhanden.scrollIntoView({ block: 'center', behavior: 'smooth' }); $('zWeiter').focus({ preventScroll: true });
}
$('zForm').addEventListener('submit', function (e) {
  e.preventDefault();
  var fehlt = [[fName, !fName.value.trim()], [fMail, !fMail.value.trim() || !fMail.validity.valid], [haken, !haken.checked]];
  fehlt.forEach(function (f) { f[0].parentNode.classList.toggle('fehlt', f[1]); });
  $('zFehler').hidden = haken.checked;
  var erstes = fehlt.filter(function (f) { return f[1]; })[0];
  if (erstes) { erstes[0].focus(); return; }
  if (location.hash === '#konto') { kontoVorhanden(); return; }
  try { sessionStorage.setItem('hermes-mail', fMail.value.trim()); } catch (_) {}   // nur im Entwurf: Die nächste Seite zeigt die Adresse; im Betrieb kennt sie der Server
  location.href = 'nummer.html?tarif=' + (gewaehlt || STAENDE.neu.tarif);
});
[fName, fMail].forEach(function (f) { f.addEventListener('input', function () { f.parentNode.classList.remove('fehlt'); if (f === fMail) vorhanden.hidden = true; }); });
haken.addEventListener('change', function () { if (this.checked) { this.parentNode.classList.remove('fehlt'); $('zFehler').hidden = true; } });

alle('.z-arten button').forEach(function (b) {
  b.addEventListener('click', function () { alle('button', b.parentNode).forEach(function (x) { x.setAttribute('aria-selected', x === b ? 'true' : 'false'); }); });
});

/* Welche Bedienelemente Flügel und Säule beachten. Der Kartenblock zählt als EIN Ziel,
   weil Stripe für Kartennummer, Ablaufdatum und Prüfziffer nur ein gemeinsames Fokus-Ereignis meldet.
   Auch der Zettel „schon ein Konto“ ist ein Ziel als Ganzes, damit der Flügel nicht auf seinem Text landet. */
var ZIELE = '.zahlen input,.zahlen select,.zahlen button,.zahlen a.k,.a-rechn a';
var block = $('kartenblock');
function ziel(el) {
  var t = el && el.closest && el.closest(ZIELE); if (!t) return null;
  return block.contains(t) ? block : vorhanden.contains(t) ? vorhanden : t;
}
function beiZiel(fn) {
  document.addEventListener('focusin', function (e) { var t = ziel(e.target); if (t) fn(t); });
  document.addEventListener('click', function (e) { var t = ziel(e.target); if (t) fn(t); });
}
function nachVerlassen(fn) {      // 1,8 s nachdem kein Ziel mehr den Fokus hat
  var t = null;
  document.addEventListener('focusout', function () { clearTimeout(t); t = setTimeout(function () { if (!ziel(document.activeElement)) fn(); }, 1800); });
}

/* ── Der eine Flügel: sitzt im Logo, hebt ab, sobald man etwas anfasst, und landet dort, wo man gerade ist.
      Nur am Rechner; am Handy bleibt er im Logo. ── */
(function () {
  var nest = $('nest'); if (!nest || !nest.animate) return;
  var breit = window.matchMedia('(min-width:1001px)');
  var fl = document.createElement('div'); fl.id = 'flieger'; fl.setAttribute('aria-hidden', 'true');
  fl.innerHTML = '<img src="assets/fluegel.png" alt="">'; document.body.appendChild(fl);
  var pos = null, wo = nest, lauf = null;
  function ort(el) {            // Landeplatz: im Logo, auf der linken oberen Ecke eines Knopfs, sonst auf der rechten oberen Ecke von Feld oder Kartenblock
    var r = el.getBoundingClientRect(), w = nest.getBoundingClientRect().width;
    if (el === nest) return { x: r.left, y: r.top, d: -8 };
    if (el.tagName === 'BUTTON' || el.tagName === 'A') return { x: r.left - w * 0.55, y: r.top - w * 0.95, d: 6 };
    return { x: r.right - w * 1.05, y: r.top - w * 1.42, d: 10 };
  }
  var tf = function (p) { return 'translate(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px) rotate(' + p.d + 'deg)'; };
  function flieg(el, sofort) {
    if (!breit.matches) return;
    var p = ort(el); wo = el;
    if (lauf) lauf.cancel();
    if (!pos || sofort) { pos = p; fl.style.transform = tf(p); return; }
    var weg = Math.hypot(p.x - pos.x, p.y - pos.y); if (weg < 2) return;
    var mitte = { x: (pos.x + p.x) / 2, y: Math.min(pos.y, p.y) - Math.min(70, 18 + weg * 0.12), d: p.x > pos.x ? 24 : -24 };
    fl.classList.add('fliegt');
    lauf = fl.animate([{ transform: tf(pos) }, { transform: tf(mitte), offset: 0.55 }, { transform: tf(p) }],
      { duration: Math.min(900, 420 + weg * 0.6), easing: 'cubic-bezier(.45,0,.2,1)' });
    fl.style.transform = tf(p); pos = p;
    lauf.onfinish = function () { fl.classList.remove('fliegt'); lauf = null; };
  }
  beiZiel(flieg); nachVerlassen(function () { flieg(nest); });
  var neu = function () { pos = null; flieg(wo && wo.offsetParent ? wo : nest, true); };
  addEventListener('resize', neu); addEventListener('hashchange', function () { wo = nest; setTimeout(neu, 0); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(neu);
  neu(); document.documentElement.classList.add('mit-flieger');
})();

/* ── Das Ausstellungsstück reagiert auf den Schritt.
      Neu bezahlen: Hermes telefoniert für Midas mit dessen Bank, ein Satz je Schritt.
      Abo läuft: Auf der Säule liegt, was Midas dabei kurz angefasst hat, mit Schild. ── */
(function () {
  var schild = $('etikett'), ex = $('exponat'), anruf = $('anruf'); if (!schild || !ex || !anruf) return;
  var L = 'Leihgabe von König Midas.<br>Er wollte nur kurz ';
  var STUECKE = {
    hoerer: { t: 'HÖRER, VERGOLDET', s: L + 'rangehen.', alt: 'einen Telefonhörer aus Gold, der auf einer Säule liegt.' },
    karte: { t: 'KARTE, VERGOLDET', s: L + 'zahlen.', alt: 'eine Bezahlkarte aus Gold, die auf einer Säule steht.' },
    rolle: { t: 'RECHNUNG, VERGOLDET', s: L + 'nachsehen.', alt: 'eine Rechnung aus Gold, die auf einer Säule steht.' }
  };
  var H = 'Hermes', B = 'Bank von Phrygien';
  var ANRUF = [
    { obj: 'hoerer', wer: H, s: '„Ich bin Hermes, der KI-Assistent von König Midas. Er braucht eine neue Karte.“' },
    { obj: 'karte', wer: B, s: '„Schon wieder? Das ist die vierte in diesem Monat.“' },
    { obj: 'karte', wer: H, s: '„Die letzte ist jetzt aus Gold. Massiv.“' },
    { obj: 'feder', wer: B, s: '„Dann müsste er kurz persönlich unterschreiben.“' },
    { obj: 'feder', wer: H, s: '„Lieber nicht. Dann ist die Feder auch weg.“' },
    { obj: 'hoerer', wer: B, s: '„Verstehe. Wir schicken die Karte an Sie.“' }
  ];
  var schmal = window.matchMedia('(max-width:1000px)');   // am Handy steht Midas still am Seitenende, ohne die Sätze des Anrufs
  var TAKT = 3400;                 // so lange steht ein Satz, solange man im Kartenblock ist
  var liegt = 'hoerer', satz = -1, imBlock = 0, uhr = null;

  function stueck(name) {
    if (name === liegt) return; liegt = name;
    alle('.stueck', ex).forEach(function (g) { g.classList.toggle('an', g.dataset.stueck === name); });
    neuAn(ex);
  }
  function neuAn(n) { n.classList.remove('wechsel'); void n.offsetWidth; n.classList.add('wechsel'); }
  function sag(i) {
    var a = ANRUF[i]; satz = i;
    $('aWer').textContent = a.wer; $('aSatz').textContent = a.s; anruf.dataset.wer = a.wer === H ? 'hermes' : 'bank';
    schild.hidden = true; anruf.hidden = false; neuAn(anruf); stueck(a.obj);
  }
  function zeigSchild(name) {
    var s = STUECKE[name];
    anruf.hidden = true; schild.hidden = false; satz = -1; imBlock = 0;
    schild.innerHTML = '<b>' + s.t + '</b>' + s.s; neuAn(schild);
    ex.setAttribute('aria-label', 'Marmorbüste von König Midas mit Krone. Er schaut auf ' + s.alt);
    stueck(name);
  }
  function ruhe() { clearTimeout(uhr); if (satz >= 0 || liegt !== 'hoerer') zeigSchild('hoerer'); }

  /* Das Gespräch folgt dem Formular von oben nach unten: Bei Name und E-Mail stellt Hermes sich vor (Satz 1),
     im Kartenblock geht es um die Karte (Sätze 2 und 3), beim Haken um die Unterschrift (Sätze 4 und 5), am Knopf fällt der Schluss (Satz 6). */
  function lauf(von, bis) {        // die Sätze von … bis laufen nacheinander und bleiben beim letzten stehen
    clearTimeout(uhr); uhr = null; sag(von);
    if (von < bis) uhr = setTimeout(function () { lauf(von + 1, bis); }, TAKT);
  }
  beiZiel(function (t) {
    if (schmal.matches) return;
    if (t === block) {             // wer den Block verlässt und zurückkommt, hört beim nächsten Satz weiter
      if (!imBlock) { imBlock = 1; lauf(1, 2); } else if (!uhr && satz !== 2) sag(2);
      return;
    }
    clearTimeout(uhr); uhr = null;
    if (t.closest('form.z-form')) {
      if (t.id === 'fName' || t.id === 'fMail') sag(0);
      else if (t.id === 'fAgb') lauf(3, 4);
      else if (t.matches('.k-kauf')) sag(5);
      return;
    }
    zeigSchild(t.dataset.stueck || 'hoerer');
  });
  nachVerlassen(ruhe);
  addEventListener('hashchange', ruhe);
})();
})();
