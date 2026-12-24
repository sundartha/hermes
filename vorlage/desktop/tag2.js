/* Ein Tag im Leben von Julius Caesar, Fassung 22: eine Bildergeschichte zum Herunterscrollen.
   Kein Film, nichts wird festgehalten: Die Seite scrollt ganz normal, der Tag läuft von oben (Morgen) nach unten (Abend).
   Jedes Bild zeigt genau einen Moment mit höchstens einer Sprechblase; was dazwischen passiert, ergänzt der Leser selbst.
   Am Ende jedes Kapitels steht, was derweil im Chat des Assistenten zu sehen ist.
   Die Bilder sind Standbilder aus szenen3.js (data-t = Moment in der Szene). Alles erscheint einmal und bleibt dann stehen. */
(function () {
  var ziel = document.getElementById('tc'); if (!ziel) return;
  var FL = 'assets/reel-fluegel.png', LOGO = 'assets/logo-claude.svg';
  var kachel = '<span class="lk lk-claude"><img src="' + LOGO + '" alt=""></span>';
  var AUFGABEN = [['Gäste aus den Mails sammeln'], ['Einladungen verschicken'], ['Koch buchen', true], ['Zusagen annehmen', true], ['Wein bestellen']];
  function liste(fertig) {
    return '<div class="tg-liste"><p class="tg-lk"><span>Gastmahl am Freitag</span><span>' + fertig + ' von ' + AUFGABEN.length + '</span></p>' +
      AUFGABEN.map(function (a, i) { return '<div class="tg-li' + (i < fertig ? ' ok' : '') + '"><i></i><span>' + a[0] + '</span>' + (a[1] ? '<em><img src="' + FL + '" alt="">per Anruf</em>' : '') + '</div>'; }).join('') + '</div>';
  }
  var ki = function (t) { return '<div class="tg-ki">' + kachel + '<p>' + t + '</p></div>'; };
  var du = function (t) { return '<p class="tg-du">' + t + '</p>'; };
  var notiz = function (t) { return '<p class="tg-notiz"><img src="' + FL + '" alt="">' + t + '</p>'; };
  var ANRUF = { nummer: '+39 06 5550 1742', name: 'Taverne zum Lorbeer', auftrag: 'Koch für Freitag buchen, 40 Gäste.', sofortLive: true, bisherS: 0,
    zeilenStart: [{ role: 'agent', text: 'Ein Koch für Freitag, 40 Gäste?' }, { role: 'counterparty', text: 'Für Caesar? Natürlich!' }] };

  /* gross = das Hauptbild des Kapitels (Moment in der Szene); nah = zwei Nahaufnahmen daneben: [Moment, Mitte x %, Mitte y %, Vergrößerung];
     Sprechblasen sind eigener Text über dem Bild (gut lesbar), nicht Teil der Zeichnung. wer: c = Claude, h = Hermes, sonst Name. */
  var TAG = [
    { zeit: '08:00', ort: 'Caesars Schlafzimmer', szene: 'morgen', gross: [1.6],
      nah: [[5.2, 30, 60, 1.75, [['c', 'Guten Morgen! Gallien: weiterhin erobert.']]], [8.0, 66, 58, 1.6, [['Caesar', 'Gastmahl am Freitag. 40&nbsp;Gäste.']]]],
      satz: 'Ein Satz am Telefon. <em>Der Rest ist Claudes Sache.</em>',
      chat: du('Gastmahl am Freitag. 40&nbsp;Gäste.') + ki('Mach ich. So gehe ich vor:') + liste(0) },
    { zeit: '11:30', ort: 'Taverne zum Lorbeer', szene: 'taverne', gross: [1.8],
      nah: [[4.4, 72, 56, 1.8, [['c', 'Ein Koch für Freitag? 40&nbsp;Gäste.']]], [7.0, 68, 46, 1.6, [['Der Koch', 'Für Caesar? Natürlich!']]]],
      satz: 'Caesar merkt davon nichts. <em>Claude ruft selbst an.</em>',
      chat: ki('Gäste und Einladungen sind erledigt. Den Koch rufe ich selbst an.') + '<div class="tg-w"><div class="widget-rahmen" style="--s:1"><iframe class="widget" title="Hermes-Widget, Beispiel" data-src="widgets/call-stein.html"></iframe></div></div>' },
    { zeit: '14:20', ort: 'Im Senat', szene: 'senat', gross: [1.2, [['Caesar', 'Senatoren! Rom braucht mich!']]],
      nah: [[3.2, 30, 62, 1.7, []], [6.0, 28, 66, 1.9, [['h', 'Hermes, für Caesar. Er hält gerade eine Rede.']]]],
      satz: 'Caesar kann nicht rangehen. <em>Hermes nimmt für ihn ab.</em>',
      chat: ki('Kleopatra hat angerufen, während du geredet hast. Hermes hat abgenommen.') + notiz('Hermes · Anruf von Kleopatra angenommen · 0:42') + ki('Sie kommt Freitag. Mit Gefolge: 12&nbsp;Personen. Gästeliste jetzt: 52.') },
    { zeit: '18:00', ort: 'In der Therme', szene: 'therme', dunkel: 1, gross: [1.6],
      nah: [[4.0, 29, 60, 1.75, [['c', 'Alles erledigt. 52&nbsp;Gäste.']]], [6.3, 66, 50, 1.6, [['Caesar', 'Und Brutus?'], ['c', 'Sitzt neben dir.']]]],
      satz: 'Abends ist alles erledigt. <em>Caesar hat einmal telefoniert.</em>',
      chat: liste(5) + ki('Alles erledigt. Freitag, 52&nbsp;Gäste, der Wein kommt um vier.') }
  ];
  function blasen(l) {
    return (l || []).map(function (b, i) {
      var wer = b[0] === 'c' ? kachel + 'Claude' : b[0] === 'h' ? '<span class="lk tc-fl"><img src="' + FL + '" alt=""></span>Hermes' : b[0];
      return '<p class="tc-b' + (b[0] === 'c' || b[0] === 'h' ? ' tc-b-ki' : '') + '" style="--n:' + i + '"><b>' + wer + '</b>' + b[1] + '</p>';
    }).join('');
  }
  function bild(K, t, klasse, stil, l, v) {
    return '<figure class="tc-p tc-x ' + klasse + '" style="--v:' + v + 's"><div class="tg-szene" data-szene="' + K.szene + '" data-ki="claude" data-t="' + t + '"' + (stil ? ' style="' + stil + '"' : '') + '></div><div class="tc-bl">' + blasen(l) + '</div></figure>';
  }

  ziel.innerHTML = TAG.map(function (K) {
    return '<article class="tc-kap' + (K.dunkel ? ' tc-dunkel' : '') + '">' +
      '<header class="tc-zeit tc-x"><b>' + K.zeit + '</b><span>' + K.ort + '</span></header>' +
      '<div class="tc-bilder">' + bild(K, K.gross[0], 'tc-gross', '', K.gross[1], 0) +
      K.nah.map(function (p, i) { return bild(K, p[0], 'tc-nah', '--x:' + p[1] + '%;--y:' + p[2] + '%;--z:' + p[3], p[4], 0.15 + 0.15 * i); }).join('') + '</div>' +
      '<div class="tc-danach"><p class="tc-satz tc-x">' + K.satz + '</p>' +
      '<div class="tc-chat tc-x"><p class="tc-chat-kopf">' + kachel + '<b>Claude</b><span>Caesars Assistent</span></p><div class="tc-chat-in">' + K.chat + '</div></div></div>' +
      '</article>';
  }).join('');

  /* Erscheint einmal, wenn es ins Bild kommt, und bleibt dann (kein Ein und Aus beim Hin- und Herscrollen) */
  var buehne = null, frame = ziel.querySelector('iframe.widget');
  function da(el) {
    el.classList.add('da');
    if (frame && el.contains(frame) && !buehne && window.HermesBuehne) { buehne = new window.HermesBuehne(frame, { scale: 1 }); buehne.anruf(ANRUF); }
  }
  var alle = [].slice.call(document.querySelectorAll('#tag .tc-x'));
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) { alle.forEach(da); return; }
  var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { da(e.target); io.unobserve(e.target); } }); }, { threshold: 0.3, rootMargin: '0px 0px -8% 0px' });
  alle.forEach(function (el) { io.observe(el); });
})();
