/* Ein Tag im Leben von Julius Caesar, Fassung 19: eine Geschichte in vier Kapiteln.
   Links scrollen Kopfzeile (Uhrzeit · Kapitel · Assistent), Film und ein Satz; rechts bleibt das Chatfenster stehen.
   Der Chat baut sich im Takt des Films auf: jede Nachricht erscheint erst, wenn der passende Moment im Film kommt
   (Zeiten t in Filmsekunden). Einmal aufgebaut, bleibt ein Kapitel stehen, auch wenn der Film wieder von vorn läuft.
   Je Kapitel höchstens eine große Sache: Liste (Anfang und Ende) oder Hermes-Widget (Mitte). */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var inhalt = $('tg-inhalt'), verlauf = $('tg-verlauf'), liste = $('tg-schritte'), kopf = $('tg-chat-kopf');
  if (!inhalt || !window.HermesBuehne) return;
  var FL = 'assets/reel-fluegel.png';
  var KI = {
    claude: { n: 'Claude', logo: 'assets/logo-claude.svg', f: '#D97757' },
    openai: { n: 'ChatGPT', logo: 'assets/logo-openai.svg', f: '#10A37F' },
    gemini: { n: 'Gemini', logo: 'assets/logo-gemini-farbe.svg', f: '#3186FF' },
    muse: { n: 'Muse', logo: 'assets/logo-muse.svg', f: '#0A6CFF' }
  };
  // Die Aufgabenliste des Assistenten; true = läuft über einen Anruf mit Hermes
  var AUFGABEN = [['Gäste aus den Mails sammeln'], ['Einladungen verschicken'], ['Koch buchen', true], ['Zusagen annehmen', true], ['Wein bestellen']];
  var CAESAR = '+39 06 5550 0044';
  // Immer derselbe Assistent (Claude); Zeiten t = Filmsekunden in szenen3.js
  var TAG = [
    { zeit: '08:00', ki: 'claude', art: 'Die Morgenlage', szene: 'morgen',
      titel: 'Um acht ruft Claude an und liest die Lage vor. Caesar gibt nebenbei einen Auftrag.',
      teile: [{ t: 3.7, ki: 'Guten Morgen, Caesar. Die Lage um acht: Gallien ist weiterhin erobert.' },
        { t: 6.9, du: 'Organisier das Gastmahl am Freitag. 40&nbsp;Gäste.' },
        { t: 9.2, ki: 'Mach ich. So gehe ich vor:' },
        { t: 9.5, liste: 0 }] },
    { zeit: '11:30', ki: 'claude', art: 'Der Anruf beim Koch', szene: 'taverne',
      titel: 'Caesar ist beschäftigt. Claude ruft selbst in der Taverne an und bucht den Koch.',
      teile: [{ t: 0.3, ki: 'Gäste und Einladungen sind erledigt. Den Koch rufe ich selbst an.' },
        { t: 0.9, anruf: { nummer: '+39 06 5550 1742', name: 'Taverne zum Lorbeer', auftrag: 'Koch für Freitag buchen, 40 Gäste.', sofortLive: true, bisherS: 0,
          zeilenStart: [{ role: 'agent', text: 'Ein Koch für Freitag, 40 Gäste?' }, { role: 'counterparty', text: 'Für Caesar? Natürlich!' }] } }] },
    { zeit: '14:20', ki: 'claude', art: 'Im Senat', szene: 'senat',
      titel: 'Caesar hält eine Rede. Kleopatra ruft an – Hermes nimmt für ihn ab.',
      teile: [{ t: 2.4, ki: 'Kleopatra ruft dich an. Du redest gerade – Hermes nimmt ab.' },
        { t: 10.0, notiz: 'Hermes · Anruf von Kleopatra angenommen · 0:42' },
        { t: 10.3, ki: 'Kleopatra kommt Freitag. Mit Gefolge: 12&nbsp;Personen. Gästeliste jetzt: 52.' }] },
    { zeit: '18:00', ki: 'claude', art: 'Erledigt', szene: 'therme',
      titel: 'Feierabend in der Therme. Claude ruft an: Alles erledigt.',
      teile: [{ t: 2.5, liste: 5 },
        { t: 2.8, ki: 'Alles erledigt. Freitag, 52&nbsp;Gäste, der Wein kommt um&nbsp;vier.' },
        { t: 3.4, notiz: 'Hermes · Anruf bei Julius Caesar · 0:25' }] }
  ];

  var kachel = function (ki) { return '<span class="lk lk-' + ki + '"><img src="' + KI[ki].logo + '" alt=""></span>'; };

  liste.innerHTML = TAG.map(function (s, i) {
    return '<article class="tg-schritt" data-i="' + i + '"><p class="tg-oben"><b class="tg-zeit">' + s.zeit + '</b><span class="tg-art">' + s.art + '</span></p>' +
      '<div class="tg-bild"><div class="tg-szene" data-szene="' + s.szene + '" data-ki="' + s.ki + '"></div></div><p class="tg-titel">' + s.titel + '</p></article>';
  }).join('');

  var grid = document.querySelector('.tg-grid'), links = $('tg-links');
  // Wie weit ist man durch die vier Kapitel? Der Abschnitt steht still; die ersten 60 % einer Fensterhöhe gehören dem Titel (titel.js).
  function strecke() { var sec = $('tag'), r = sec.getBoundingClientRect(), A = 0.6 * innerHeight, lang = r.height - innerHeight - A; return { p: Math.max(0, Math.min(1, (-r.top - A) / lang)) }; }
  function aufgaben(fertig) {
    var n = 0;
    return '<div class="tg-liste"><p class="tg-lk"><span>Gastmahl am Freitag</span><span>' + fertig + ' von ' + AUFGABEN.length + '</span></p>' +
      AUFGABEN.map(function (a, i) {
        var ok = i < fertig;
        return '<div class="tg-li' + (ok ? ' ok' : '') + '"' + (ok ? ' style="--v:' + (0.1 + 0.12 * n++).toFixed(2) + 's"' : '') + '><i></i><span>' + a[0] + '</span>' +
          (a[1] ? '<em><img src="' + FL + '" alt="">per Anruf</em>' : '') + '</div>';
      }).join('') + '</div>';
  }
  function stand(fertig, jetzt) {
    return '<div class="tg-fs"><p class="tg-lk"><span>Gastmahl am Freitag</span><span>' + fertig + ' von ' + AUFGABEN.length + ' erledigt</span></p>' +
      '<div class="tg-balken"><i style="width:' + Math.round(100 * fertig / AUFGABEN.length) + '%"></i></div>' +
      '<p class="tg-jetzt"><i></i>' + jetzt + '</p></div>';
  }

  var kapitel = TAG.map(function (s) {
    var g = document.createElement('div'), K = { g: g, teile: [], buehne: null, anruf: null, gestartet: false };
    g.className = 'tg-gruppe'; g.style.setProperty('--k', KI[s.ki].f);
    g.innerHTML = s.teile.map(function (p) {
      var h;
      if (p.du) h = '<p class="tg-du">' + p.du + '</p>';
      else if (p.ki) h = '<div class="tg-ki">' + kachel(s.ki) + '<p>' + p.ki + '</p></div>';
      else if (p.liste != null) h = aufgaben(p.liste);
      else if (p.stand != null) h = stand(p.stand, p.jetzt);
      else if (p.notiz) h = '<p class="tg-notiz"><img src="' + FL + '" alt="">' + p.notiz + '</p>';
      else if (p.anruf) h = '<div class="tg-w"><div class="widget-rahmen" style="--s:1"><iframe class="widget" title="Hermes-Widget, Beispiel" data-src="widgets/call-stein.html"></iframe></div></div>';
      return '<div class="tg-e" data-t="' + p.t + '">' + h + '</div>';
    }).join('');
    [].forEach.call(g.querySelectorAll('.tg-e'), function (el) { K.teile.push(el); });
    s.teile.forEach(function (p) {
      if (p.anruf) { K.anruf = p.anruf; K.buehne = new window.HermesBuehne(g.querySelector('iframe'), { scale: 1 }); }
    });
    inhalt.appendChild(g);
    return K;
  });

  // Das Widget lädt, sobald sein Kapitel zum ersten Mal dran ist; sichtbar wird es erst im passenden Filmmoment
  function starte(K) { if (K.gestartet || !K.buehne) return; K.gestartet = true; K.buehne.anruf(K.anruf); }
  function zeigeTeil(el) { if (!el.classList.contains('da')) { el.classList.add('da'); setTimeout(passe, 650); } }

  var breit = window.matchMedia('(min-width: 1001px)');
  var ruhig = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* Notbremse: nur wenn ein Kapitel in einem sehr niedrigen Fenster nicht mehr hineinpasst, wird es verkleinert */
  function passe() {
    var platz = verlauf.clientHeight - parseFloat(getComputedStyle(verlauf).paddingTop) - 2;
    kapitel.forEach(function (K) {
      var g = K.g, z = parseFloat(g.style.zoom) || 1, ziel = 1;
      if (breit.matches) { var h = g.getBoundingClientRect().height / z; if (h > platz + 2) ziel = Math.max(0.8, platz / h); }
      if (Math.abs(ziel - z) > 0.01) g.style.zoom = ziel === 1 ? '' : ziel.toFixed(3);
    });
  }
  var akt = -1;
  function zeige(i) {
    if (i === akt) return;
    akt = i; window.TagSchritt = i;
    var s = TAG[i], k = KI[s.ki];
    kopf.innerHTML = kachel(s.ki) + '<b>' + k.n + '</b><span>Caesars Assistent</span>';
    $('tg-platz').textContent = 'Nachricht an ' + k.n;
    kapitel.forEach(function (K, n) { K.g.classList.toggle('da', n === i); });
    [].forEach.call(liste.children, function (e) { var n = +e.dataset.i; e.classList.toggle('an', n === i); e.classList.toggle('vor', n < i); });
    starte(kapitel[i]);
  }
  // Takt: liest die Filmzeit des aktiven Kapitels (szenen3.js) und blendet fällige Teile ein
  function takt() {
    var filme = window.Szenen || [], alles = ruhig || !breit.matches || !filme.length;
    kapitel.forEach(function (K, i) {
      if (alles) { if (i === akt || !breit.matches) { starte(K); K.teile.forEach(zeigeTeil); } return; }
      if (i !== akt) return;
      var film = filme.filter(function (e) { return e.schritt && +e.schritt.dataset.i === i; })[0], t = film ? film.zeit() : 99;
      if (t < 0) return;
      K.teile.forEach(function (el) { if (t >= +el.dataset.t) zeigeTeil(el); else if (t < +el.dataset.t - 0.15) el.classList.remove('da'); });   // rückwärts scrollen nimmt die Nachricht wieder weg
    });
    requestAnimationFrame(takt);
  }
  window.addEventListener('message', function (e) { if (e.data && e.data.method === 'ui/notifications/size-changed') setTimeout(passe, 620); });
  window.addEventListener('resize', passe);
  function waehle() {
    if (breit.matches) {   // Bühne steht: das Kapitel ergibt sich daraus, wie weit durch den Abschnitt gescrollt ist
      /* Jedes Kapitel hat eine Fensterhöhe Scrollweg: 86 % davon drehen die Szene weiter (Sprechblase für Sprechblase),
         die letzten 14 % schieben das nächste Kapitel von unten herein – direkt am Scrollstand, vor und zurück. */
      var w = strecke(), n = TAG.length, x = Math.min(n - 1e-4, w.p * n), i = Math.floor(x), pl = x - i;
      var q = i < n - 1 ? Math.max(0, (pl - 0.86) / 0.14) : 0, pos = i + q * q * (3 - 2 * q);
      window.TagLauf = { i: i, pl: Math.min(1, pl / 0.86), pos: pos };
      [].forEach.call(liste.children, function (e, k) { var d = k - pos; e.style.transform = 'translateY(' + (d * 112).toFixed(2) + '%)'; e.style.visibility = Math.abs(d) < 1 ? 'visible' : 'hidden'; });
      zeige(Math.round(pos)); return;
    }
    if (window.TagLauf) { window.TagLauf = null; [].forEach.call(liste.children, function (e) { e.style.transform = ''; e.style.visibility = ''; });
    }
    var mitte = innerHeight / 2, best = 0, bd = 1e9;
    [].forEach.call(liste.children, function (e, i) { var r = e.getBoundingClientRect(), d = Math.abs(r.top + r.height / 2 - mitte); if (d < bd) { bd = d; best = i; } });
    zeige(best);
  }
  var wartet = false;
  addEventListener('scroll', function () { if (wartet) return; wartet = true; requestAnimationFrame(function () { wartet = false; waehle(); }); }, { passive: true });
  waehle(); setTimeout(passe, 900);
  // szenen3.js wird nach dieser Datei geladen: den Takt erst danach starten
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { requestAnimationFrame(takt); });
  else setTimeout(function () { requestAnimationFrame(takt); }, 0);
})();
