/* Hermes, Handy-Seite: die Abschnitte nach der Geschichte (gehört zu seite.css).
   - Die vier Logos im Knopf „Assistenten verbinden“ stehen einmal im Startbildschirm; jeder weitere Knopf übernimmt sie von dort.
   - Schutz und „Wie dein Assistent zum Hörer greift“: Das Bild steht still. Nur beim ersten Erscheinen läuft der Ablauf einmal durch.
     Ohne Skript oder mit „weniger Bewegung“ ist alles sofort da.
   - Tarife: Antippen einer Karte wählt den Tarif.
   - Wer die Seite mit einer Sprungmarke öffnet, landet auf genau diesem Abschnitt.
   - Am Seitenende hat der Grund der Seite die Farbe des Fußes. */
(function () {
  var ruhig = matchMedia('(prefers-reduced-motion: reduce)').matches, sieht = 'IntersectionObserver' in window;

  /* Logos übernehmen */
  var logos = document.querySelector('.e-knopf .vb-logos');
  if (logos) [].forEach.call(document.querySelectorAll('[data-logos]'), function (e) { e.innerHTML = logos.innerHTML; });

  /* Mit einer Sprungmarke geöffnet (index.html#preise): Öffnet Safari die Seite in einem neuen Tab, misst es das Sprungziel, solange das Fenster
     noch die volle Bildschirmhöhe hat (874 statt 714 Punkte, gemessen am iPhone 17 mit iOS 27), springt aber erst nach dem endgültigen Layout,
     mit dem veralteten Wert: zwei Abschnitte zu tief. Bis zur ersten Eingabe gilt deshalb: Die Seite steht auf dem Abschnitt, den die Adresse nennt.
     Nach „Zurück“ oder Neuladen stellt der Browser selbst den alten Scrollstand her; dann bleibt das hier aus. */
  var marke = location.hash.length > 1 && document.getElementById(location.hash.slice(1)), nav = performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
  if (marke && (!nav || nav.type === 'navigate')) {
    var rest = 12, halten = function () { if (rest-- > 0) marke.scrollIntoView({ behavior: 'instant', block: 'start' }); },
      los = function () { document.removeEventListener('scroll', halten, true); };
    document.addEventListener('scroll', halten, true);
    ['touchstart', 'wheel', 'keydown', 'pointerdown'].forEach(function (e) { addEventListener(e, los, { capture: true, passive: true, once: true }); });
  }

  /* Schutz: Der Fremde fragt, die Hand greift langsam in Hermes' Tasche und kommt leer heraus, Hermes antwortet (Ablauf in seite.css) */
  var sw = document.querySelector('.sw-szene');
  if (sw && sieht && !ruhig) {
    sw.classList.add('sw-wartet');
    var io1 = new IntersectionObserver(function (es) {
      if (es.some(function (e) { return e.isIntersecting; })) { sw.classList.add('sw-da'); io1.disconnect(); }
    }, { threshold: 0.7 });
    io1.observe(sw);
  }

  /* Seitenende: Unter dem Fuß zeigt Safari noch ein Stück in der Hintergrundfarbe von <body> (gemessen in Safari 27: nicht <html>, nicht theme-color).
     Solange der Fuß im Bild ist, bekommt <body> seine Farbe; sonst bleibt es die der Wand, die über dem Startbildschirm zu sehen ist.
     Jeder Abschnitt hat seinen eigenen Grund, im Inhalt ändert sich dadurch nichts. */
  var fu = document.querySelector('.fu');
  if (fu && sieht) new IntersectionObserver(function (es) {
    document.body.style.backgroundColor = es[es.length - 1].isIntersecting ? '#15130f' : '';
  }).observe(fu);

  /* Tarife: Die gewählte Karte bestimmt den Satz darunter, die Aufschrift des Knopfs und sein Ziel. Die Texte stehen an der Karte (data-satz, data-knopf). */
  var satz = document.getElementById('pr-satz'), knopf = document.getElementById('pr-knopf');
  function tarif() {
    var w = document.querySelector('.tk input:checked'); if (!w || !knopf) return;
    if (satz) satz.textContent = w.getAttribute('data-satz');
    knopf.textContent = w.getAttribute('data-knopf');
    knopf.setAttribute('href', knopf.getAttribute('href').replace(/tarif=\w+/, 'tarif=' + w.value));
  }
  [].forEach.call(document.querySelectorAll('.tk input'), function (w) { w.addEventListener('change', tarif); });
  addEventListener('pageshow', tarif); tarif();   // nach „Zurück“ steht die Karte noch so, wie sie gewählt war

  /* Ablauf: Satz, Auftrag, der Zettel wandert zu Hermes, Anruf, Zusage, der Zettel kommt abgehakt zurück, die Zusammenfassung steht im Chat */
  var ab = document.querySelector('.ab-szene'), z = document.getElementById('abZ');
  if (!ab || !z || !sieht || ruhig) return;
  ab.classList.add('ab-wartet');
  function wandern(weg, dauer, haken, dann) {
    var L = weg.getTotalLength(), t0 = null;
    z.lastChild.style.opacity = haken ? 1 : 0;
    function schritt(t) {
      if (t0 === null) t0 = t;
      var p = Math.min(1, (t - t0) / dauer), e = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2, pt = weg.getPointAtLength(L * e);
      z.setAttribute('transform', 'translate(' + pt.x.toFixed(1) + ' ' + pt.y.toFixed(1) + ') rotate(' + (-8 + 7 * Math.sin(p * 8)).toFixed(1) + ')');
      z.style.opacity = p < .08 ? p / .08 : p > .92 ? (1 - p) / .08 : 1;
      if (p < 1) requestAnimationFrame(schritt); else { z.style.opacity = 0; if (dann) dann(); }
    }
    requestAnimationFrame(schritt);
  }
  var io2 = new IntersectionObserver(function (es) {
    if (!es.some(function (e) { return e.isIntersecting; })) return;
    io2.disconnect();
    ab.classList.add('ab-da');
    setTimeout(function () { wandern(document.getElementById('abHin'), 1200, false); }, 1500);
    setTimeout(function () { wandern(document.getElementById('abHer'), 2300, true, function () { ab.classList.add('ab-fertig'); }); }, 5400);
  }, { threshold: 0.45 });
  io2.observe(ab);
})();
