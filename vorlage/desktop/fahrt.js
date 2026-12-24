/* Ein Tag im Leben von Julius Caesar, Fassung 30.
   Eine durchgehende Fahrt seitwärts durch Rom, die am Scrollstand hängt (vor und zurück): Schlafzimmer → Taverne → Senat → Gastmahl.
   Morgens sagt Caesar einen Satz, abends steht das Fest. Dazwischen trägt der Hermes-Flügel jeden Anruf durch die Stadt; der Zettel oben rechts hakt sich ab.
   Der Himmel läuft von Morgenrot bis Nacht, die Uhr läuft mit. Alle Maße in em: 1em = ein Hundertstel der Bildhöhe, das Bild ist 160 × 100. */
(function () {
  var sec = document.getElementById('tag'), B = document.getElementById('fa');
  if (!sec || !B) return;
  var FL = 'assets/reel-fluegel.png', CL = 'assets/logo-claude.svg';
  var kl = function (x) { return Math.max(0, Math.min(1, x)); };
  var seg = function (p, a, b) { return kl((p - a) / (b - a)); };
  var aus = function (u) { return 1 - Math.pow(1 - u, 4); };
  var io = function (u) { return u * u * u * (u * (u * 6 - 15) + 10); };
  var feder = function (u) { return u >= 1 ? 1 : 1 - Math.cos(u * Math.PI * 2.2) * Math.exp(-u * 5); };
  var zeilen = function (l) { return l.map(function (t) { return '<span class="ml"><span>' + t + '</span></span>'; }).join(''); };
  var P = function (x, y, w, h) { return 'left:' + x + 'em;top:' + y + 'em;' + (w != null ? 'width:' + w + 'em;' : '') + (h != null ? 'height:' + h + 'em;' : ''); };
  var svg = function (k, innen) { return '<svg class="f-svg ' + k + '" viewBox="0 0 160 100" aria-hidden="true">' + innen + '</svg>'; };
  /* Büste: cx = Mitte, unten = Unterkante, h = Höhe; sp = schaut nach links */
  var fig = function (id, src, cx, unten, h, sp, k, innen) {
    return '<div class="f-fig' + (sp ? ' f-sp' : '') + (k ? ' ' + k : '') + '"' + (id ? ' id="' + id + '"' : '') + ' style="' + P(+(cx - h * 0.408).toFixed(2), unten - h, +(h * 0.816).toFixed(2), h) + '"><img src="' + src + '" alt="">' + (innen || '') + '</div>';
  };
  var ic = function (d) { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>'; };
  var HOERER = ic('M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z');
  var MIK = ic('M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z');
  var LAUT = ic('M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z');
  var TAST = '<svg viewBox="0 0 24 24" aria-hidden="true"><g>' + [6, 12, 18].map(function (y) { return [6, 12, 18].map(function (x) { return '<circle cx="' + x + '" cy="' + y + '" r="1.9"/>'; }).join(''); }).join('') + '</g></svg>';
  /* Handy: ein richtiges Telefon mit Sperrbild, Anruf-Bild (Ablehnen/Annehmen) und Gesprächs-Bild. 1em = ein Dreißigstel seiner Höhe. */
  var handy = function (id, x, y, h, o) {
    var fs = h / 30;
    return '<div class="fp" id="' + id + '" style="left:' + (x / fs).toFixed(3) + 'em;top:' + (y / fs).toFixed(3) + 'em;font-size:' + fs.toFixed(4) + 'em">' +
      '<svg class="fp-kl" viewBox="0 0 60 30" aria-hidden="true"><path class="a" d="M5,13L.5,11.5M7,9L3.5,4M11.5,8L10.5,2M55,13L59.5,11.5M53,9L56.5,4M48.5,8L49.5,2"/><path class="b" d="M5.5,14.5L2,14M6,10L1.5,6.5M10,8L8,3.5M54.5,14.5L58,14M54,10L58.5,6.5M50,8L52,3.5"/></svg><div class="fp-g"><i class="fp-kn fp-k1"></i><i class="fp-kn fp-k2"></i><i class="fp-kn fp-k3"></i>' +
      '<div class="fp-s" style="--ton:' + o.ton + '">' +
      (o.plan || '') + '<div class="fp-ruhe"><span>' + o.datum + '</span><b>' + o.uhr + '</b></div>' +
      '<div class="fp-ruf"><b>' + o.name + '</b><p class="fp-unter">' + o.unter + '</p><p class="fp-live">' + (o.live || 'verbunden') + '</p>' +
      '<span class="fp-bild' + (o.rund ? ' fp-rund' : '') + '">' + o.bild + '</span>' +
      '<p class="fp-pegel"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></p>' +
      '<div class="fp-ein"><span><i class="rot">' + HOERER + '</i>Ablehnen</span><span><i class="gruen">' + HOERER + '</i>Annehmen</span></div>' +
      '<div class="fp-akt"><p><i>' + MIK + '</i><i>' + TAST + '</i><i>' + LAUT + '</i></p><i class="rot">' + HOERER + '</i></div></div>' +
      '<p class="fp-st"><span>' + o.uhr + '</span><span class="fp-netz"><i></i><i></i><i></i><i></i><em></em></span></p><i class="fp-insel"></i><i class="fp-strich"></i>' +
      '</div></div></div>';
  };
  var ueberH = '<img src="' + FL + '" alt="">über Hermes';
  var KIS = '<span class="f-kis"><span class="lk lk-claude"><img src="assets/logo-claude.svg" alt=""></span><span class="lk lk-openai"><img src="assets/logo-openai.svg" alt=""></span><span class="lk lk-gemini"><img src="assets/logo-gemini-farbe.svg" alt=""></span><span class="lk lk-muse"><img src="assets/logo-muse.svg" alt=""></span></span>';
  var claude = KIS + 'Dein Assistent', hermes = '<span class="lk f-fl"><img src="' + FL + '" alt=""></span>Hermes';
  var kleo = '<span class="lk f-kopfbild"><img src="assets/bueste-cleopatra.png" alt=""></span>Kleopatra';
  /* Sprechblase: die Spitze sitzt an der Seite und zeigt zum Sprecher (l = nach links unten, r = nach rechts unten) */
  /* Der Text einer Blase steht Wort für Wort da; mehrere Fassungen liegen übereinander, damit die Blase ihre Größe behält */
  var worte = function (t) { return t.split('<br>').map(function (z) { return z.split(' ').map(function (w) { return '<span class="w">' + w + '</span>'; }).join(' '); }).join('<br>'); };
  var blase = function (id, x, y, w, sp, k, wer, text) { return '<div class="f-bl sp-' + sp + (k ? ' ' + k : '') + '" id="' + id + '" style="' + P(x, y, w) + '"><b>' + wer + '</b><div class="f-tx">' + [].concat(text).map(function (t) { return '<p>' + worte(t) + '</p>'; }).join('') + '</div></div>'; };
  var zeit = function (uhr, ort, mond) { return '<p class="f-uhr"><i class="' + (mond ? 'mond' : 'sonne') + '"></i><b>' + uhr + '</b><span>' + ort + '</span></p>'; };
  var karte = function (id, k, bild, titel, unter) { return '<div class="fp-ka ' + k + '"' + (id ? ' id="' + id + '"' : '') + '><span>' + bild + '</span><p><b>' + titel + '</b><em>' + unter + '</em></p></div>'; };
  var PLAN = '<div class="fp-plan"><p class="fp-pk">' + KIS + 'Dein Assistent</p><h4>Guten Morgen,<br>Caesar.</h4><p class="fp-pl">Dein Tag</p>' +
    karte('', '', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3,21h18v-2H3zM5,18h2V9H5zM11,18h2V9h-2zM17,18h2V9h-2zM2,8h20L12,2z"/></svg>', 'Rede im Senat', '14:00 Uhr') +
    karte('', 'rund', '<img src="assets/bueste-cleopatra.png" alt="">', 'Kleopatra kommt', 'heute Abend') +
    karte('fAk3', 'gold', '<img src="' + FL + '" alt="">', 'Gastmahl für 40', '<span id="fAk3t">wird erledigt</span>') + '</div>';
  var stand = function (id) { return '<em id="' + id + '"></em>'; }, FLI = '<img src="' + FL + '" alt="">';
  var HUT = '<svg class="f-hut" viewBox="0 0 200 170" aria-hidden="true"><path d="M44,150 V96 C8,92 2,40 44,36 C52,2 104,-4 118,26 C150,6 196,34 176,76 C190,88 180,104 160,100 V150Z" fill="#fbf7ee"/><path d="M44,150 V118 H160 V150Z" fill="#e9dfcd"/><path d="M78,112 V58 M104,112 V48 M130,112 V62" stroke="#d9ccb4" stroke-width="5" fill="none" stroke-linecap="round"/></svg>';
  var SO = 'assets/bueste-socrates.png', MA = 'assets/bueste-marcus.png', NA = 'assets/bueste-napoleon.png', AL = 'assets/bueste-alexander.png', AP = 'assets/bueste-aphrodite.png', CA = 'assets/bueste-caesar.png', KL = 'assets/bueste-cleopatra.png';   // ganze Pfade, damit der Ein-Datei-Bau sie einbettet

  /* ── Zeichenhilfen. Alles ist «ausgeschnittenes Papier»: klare Flächen, harter Schatten, Rasterpunkte als Schattierung ── */
  var GOLD = '#d2ab6a', GOLD2 = '#b08a4f', CREME = '#fbf5ea', SAND = '#e6d6b8', TINTE = '#1e1b17', ZIEGEL = '#b65f3f', HOLZ = '#6e3a2b', WEIN = '#5b2431';
  var r = function (x, y, w, h, f, rx, ex) { return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"' + (rx ? ' rx="' + rx + '"' : '') + ' fill="' + f + '"' + (ex || '') + '/>'; };
  var pa = function (d, f, ex) { return '<path d="' + d + '" fill="' + f + '"' + (ex || '') + '/>'; };
  var li = function (d, f, w, ex) { return '<path d="' + d + '" fill="none" stroke="' + f + '" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round"' + (ex || '') + '/>'; };
  var ci = function (x, y, rr, f, ex) { return '<circle cx="' + x + '" cy="' + y + '" r="' + rr + '" fill="' + f + '"' + (ex || '') + '/>'; };
  var el = function (x, y, a, b, f, ex) { return '<ellipse cx="' + x + '" cy="' + y + '" rx="' + a + '" ry="' + b + '" fill="' + f + '"' + (ex || '') + '/>'; };
  var S = function (s, dx, dy) { return '<g class="f-sh" transform="translate(' + (dx == null ? -1.1 : dx) + ',' + (dy == null ? 1 : dy) + ')">' + s + '</g>' + s; };   // harter Papierschatten
  var n2 = function (v) { return +v.toFixed(2); };
  var saat = 7; var zufall = function () { saat = (saat * 16807) % 2147483647; return saat / 2147483647; };

  var DEFS = '<svg class="f-defs" width="0" height="0" aria-hidden="true"><defs>' +
    '<pattern id="fPu" width="1.5" height="1.5" patternUnits="userSpaceOnUse" patternTransform="rotate(28)"><circle cx=".75" cy=".75" r=".3" fill="rgba(40,14,10,.2)"/></pattern>' +
    '<pattern id="fPh" width="1.5" height="1.5" patternUnits="userSpaceOnUse" patternTransform="rotate(28)"><circle cx=".75" cy=".75" r=".3" fill="rgba(255,244,222,.26)"/></pattern>' +
    '<pattern id="fZg" width="4" height="3.4" patternUnits="userSpaceOnUse"><rect width="4" height="3.4" fill="#a8532f"/><path d="M0,3.4V1.8a2,2 0 0 1 4,0V3.4Z" fill="#c26a43"/><path d="M0,3.4V1.8a2,2 0 0 1 4,0" fill="none" stroke="#8c4226" stroke-width=".28"/></pattern>' +
    '<pattern id="fMae" width="4.4" height="3.6" patternUnits="userSpaceOnUse"><path d="M0,3.1H3.6V.5H1.2V2.1H2.4" fill="none" stroke="' + GOLD + '" stroke-width=".42"/></pattern>' +
    '<pattern id="fMos" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="2" height="2" fill="rgba(120,84,40,.2)"/><rect x="2" y="2" width="2" height="2" fill="rgba(120,84,40,.2)"/></pattern>' +
    '<pattern id="fRau" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M4,0L8,4L4,8L0,4Z" fill="rgba(255,240,220,.1)"/></pattern>' +
    '<pattern id="fStr" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="3" height="6" fill="#7b2a3c"/><rect x="3" width="3" height="6" fill="#f3e7d2"/></pattern>' +
    '</defs></svg>';

  /* Bauteile */
  var saeule = function (x, y0, y1, w, hell, rille) {
    var s = r(x, y0, w, y1 - y0, hell), i;
    for (i = 1; i < 4; i++) s += r(n2(x + w * i / 4 - 0.14), y0 + 1.6, 0.28, y1 - y0 - 3.2, rille);
    s += r(n2(x + w * 0.66), y0, n2(w * 0.34), y1 - y0, 'url(#fPu)');
    s += r(x - 1.5, y0 - 2.6, w + 3, 2.8, hell, 0.5) + r(x - 0.7, y0 - 0.3, w + 1.4, 1.1, rille, 0.4) + ci(x - 1.3, y0 - 1.2, 1.3, hell) + ci(x + w + 1.3, y0 - 1.2, 1.3, hell) + ci(x - 1.3, y0 - 1.2, 0.45, rille) + ci(x + w + 1.3, y0 - 1.2, 0.45, rille);
    s += r(x - 0.9, y1 - 1.8, w + 1.8, 1.8, hell, 0.5) + r(x - 1.9, y1 - 0.2, w + 3.8, 1.8, hell, 0.4);
    return s;
  };
  var zypresse = function (x, y, h, w, f) { return pa('M' + x + ',' + y + 'C' + (x - w) + ',' + n2(y - h * 0.3) + ' ' + n2(x - w * 0.5) + ',' + n2(y - h * 0.85) + ' ' + x + ',' + (y - h) + 'C' + n2(x + w * 0.5) + ',' + n2(y - h * 0.85) + ' ' + (x + w) + ',' + n2(y - h * 0.3) + ' ' + x + ',' + y + 'Z', f); };
  var pinie = function (x, y, h, f) { return r(n2(x - 0.5), y - h, 1, h, f) + pa('M' + (x - 0.4) + ',' + n2(y - h * 0.62) + 'l-3.4,-4 M' + (x + 0.4) + ',' + n2(y - h * 0.7) + 'l3,-3.4', 'none', ' stroke="' + f + '" stroke-width=".6"') + el(x, y - h, 8.5, 3, f) + el(x - 3, y - h - 1.8, 4.6, 2.2, f) + el(x + 3.6, y - h - 1.4, 4, 1.9, f); };
  var tempel = function (x, y, w, h, f) { var s = r(x - 1, y - 1.2, w + 2, 1.2, f) + r(x, y - h, w, 1.4, f) + pa('M' + (x - 1.4) + ',' + (y - h) + 'L' + n2(x + w / 2) + ',' + n2(y - h - w * 0.2) + 'L' + (x + w + 1.4) + ',' + (y - h) + 'Z', f), m = Math.round(w / 3.4), i; for (i = 0; i <= m; i++) s += r(n2(x + (w - 1.4) * i / m), y - h, 1.4, h, f); return s; };
  var aquaedukt = function (a, b, y0, y1, f) { var d = 'M' + a + ',' + y0 + 'H' + b + 'V' + y1 + 'H' + a + 'Z', x; for (x = a + 1.4; x + 6 < b; x += 8.6) d += 'M' + n2(x) + ',' + y1 + 'V' + (y0 + 6.4) + 'a3,3 0 0 1 6,0V' + y1 + 'Z'; return pa(d, f, ' fill-rule="evenodd"') + r(a - 0.6, y0 - 1, b - a + 1.2, 1.4, f); };
  var amphore = function (x, y, k, f, f2) { return '<g transform="translate(' + x + ',' + y + ') scale(' + k + ')">' + pa('M-3.2,-8.6C-5,-4.4 -3.4,-1 0,0C3.4,-1 5,-4.4 3.2,-8.6V-12.4H-3.2Z', f) + r(-3.9, -13.2, 7.8, 1.2, f, 0.5) + li('M-3.2,-11.6C-6.2,-11.8 -6.4,-8 -4.1,-6.6M3.2,-11.6C6.2,-11.8 6.4,-8 4.1,-6.6', f, 0.9) + r(-3.6, -7.6, 7.2, 0.8, f2 || 'rgba(255,240,220,.3)') + '</g>'; };
  var fackel = function (x, y) { return r(x - 0.5, y - 20, 1, 20, '#3a2622') + pa('M' + (x - 2.4) + ',' + (y - 20) + 'h4.8l-1,3.4h-2.8Z', '#3a2622') + '<g class="f-flamme2">' + pa('M' + x + ',' + (y - 28) + 'q4,4.4 0,8q-4,-3.2 0,-8z', '#ffb44a') + pa('M' + x + ',' + (y - 24.6) + 'q1.8,2.4 0,4.4q-1.8,-1.8 0,-4.4z', '#ffe7a8') + '</g>'; };

  /* ── Himmel-Schichten: ferne Hügel mit Tempeln und Aquädukt, davor Pinien und Dächer ── */
  var fern = '<g fill="currentColor">' + pa('M-140,92V74C-110,66 -92,70 -64,68C-30,56 -4,58 26,66C60,58 96,52 132,62C170,54 206,60 240,66C276,58 318,56 352,64C388,58 420,62 450,66V92Z', 'currentColor') +
    tempel(-20, 58.6, 22, 9, 'currentColor') + tempel(104, 54, 26, 11, 'currentColor') + tempel(304, 57.4, 18, 8, 'currentColor') + aquaedukt(150, 262, 50, 70, 'currentColor') +
    pinie(-66, 68, 13, 'currentColor') + pinie(70, 61, 12, 'currentColor') + pinie(292, 60, 11, 'currentColor') + pinie(380, 62, 13, 'currentColor') + '</g>';
  var haus = function (x, w, h) { return r(x, 92 - h, w, h, 'currentColor') + pa('M' + (x - 1.6) + ',' + (92 - h) + 'L' + n2(x + w / 2) + ',' + n2(92 - h - w * 0.16) + 'L' + (x + w + 1.6) + ',' + (92 - h) + 'Z', 'currentColor'); };
  var mittel = '<g fill="currentColor">' + haus(-190, 34, 20) + pinie(-146, 92, 34, 'currentColor') + haus(-120, 26, 15) + zypresse(-84, 92, 36, 5, 'currentColor') + zypresse(-72, 92, 28, 4.4, 'currentColor') + haus(-52, 40, 24) + pinie(4, 92, 40, 'currentColor') +
    haus(26, 30, 18) + tempel(70, 92, 34, 26, 'currentColor') + zypresse(118, 92, 34, 5, 'currentColor') + haus(132, 38, 22) + pinie(186, 92, 38, 'currentColor') + haus(204, 28, 16) + zypresse(246, 92, 38, 5.4, 'currentColor') + zypresse(258, 92, 30, 4.6, 'currentColor') +
    tempel(276, 92, 40, 30, 'currentColor') + haus(330, 30, 19) + pinie(376, 92, 42, 'currentColor') + haus(398, 36, 23) + zypresse(446, 92, 34, 5, 'currentColor') + haus(462, 30, 17) + pinie(508, 92, 36, 'currentColor') + haus(530, 40, 22) + zypresse(584, 92, 38, 5.4, 'currentColor') + haus(600, 40, 20) + '</g>';

  /* ── Boden der ganzen Stadt ── */
  var boden = '<defs><linearGradient id="fBo" gradientUnits="userSpaceOnUse" x1="700" x2="800"><stop offset="0" stop-color="#dccaa6"/><stop offset="1" stop-color="#2a2233"/></linearGradient></defs>' +
    r(-420, 90, 1480, 14, 'url(#fBo)') + r(-420, 90, 1480, 14, 'url(#fMos)') + r(-420, 90, 1480, 0.9, 'rgba(60,30,20,.28)');

  /* ── 0 · Vor der Villa im Morgengrauen: Gartenmauer, Zypressen, ein Hahn ── */
  var hahn = '<g transform="translate(-64,61.4)">' + pa('M-4.6,0C-7.4,-1 -9.6,-4.4 -8.6,-8.4C-6.4,-6.4 -5,-5.6 -3.4,-5.4C-4.2,-7.8 -3.6,-10 -1.8,-11.4C-1.6,-8.6 -.4,-6.6 1.6,-5.6C2.6,-8.4 3.2,-10.6 3.4,-12.6L5.4,-12.8C6,-9.4 5.6,-4.4 3.4,-1.6C2.2,0 -1,1 -4.6,0Z', TINTE) +
    pa('M2.8,-12.4C2.2,-14.4 3.4,-15.4 4,-14.2C4.4,-15.8 5.8,-15.8 5.6,-14.2C6.6,-15 7.2,-13.8 6,-12.6Z', '#c9532f') + pa('M5.6,-12L8,-11.4L5.7,-10.6Z', GOLD) + ci(4.9, -9.4, 0.8, '#c9532f') + li('M-1.4,.6V3.2M1,.4V3.2', GOLD2, 0.5) + '</g>';
  var vorVilla =
    zypresse(-152, 91, 62, 7, '#35503f') + zypresse(-138, 91, 46, 6, '#2b4238') + zypresse(-24, 91, 70, 8, '#35503f') +
    '<g transform="translate(0,13)">' + S(r(-118, 64, 96, 14, '#ecd9bb') + r(-121, 61.4, 102, 3.2, CREME, 0.6)) + pa('M-60,64H-22V78H-74Z', 'url(#fPu)') + r(-118, 74, 96, 4, '#a04a37') +
    amphore(-104, 61.4, 0.9, '#b65f3f') + hahn + S(el(-40, 60.6, 5.4, 1.2, CREME) + pa('M-44,60.4C-44,53 -36,53 -36,60.4Z', '#b65f3f')) +
    li('M-40,55C-46,47 -37,46 -41,39M-40,55C-34,48 -43,45 -37,40', '#4f6e58', 0.9) + '</g>';

  /* ── 1 · Caesars Schlafzimmer ── */
  var dach = function (a, b) { return r(a - 5, 0.2, b - a + 10, 6.6, 'url(#fZg)') + r(a - 6, 6.2, b - a + 12, 4, HOLZ) + r(a - 6, 6.2, b - a + 12, 1, 'rgba(255,230,200,.18)'); };
  var zimmerHinten =
    r(-18, 10, 4, 80, '#d6b48c') + r(174, 10, 4, 80, '#d6b48c') +
    pa('M-14,10H174V62H-14Z M100,62V34a19,19 0 0 1 38,0V62Z', '#f1d9b8', ' fill-rule="evenodd"') + pa('M-14,10H34L8,62H-14Z', 'url(#fPu)', ' opacity=".5"') +
    r(-14, 62, 188, 28, '#a04a37') + r(-14, 62, 188, 0.8, GOLD) + r(-14, 64.4, 188, 3.6, 'url(#fMae)') + r(-14, 86.4, 188, 3.6, '#8a3d2d') +
    /* Fenster mit Sims und Vorhängen */
    '<g transform="translate(54,0)">' + li('M44.4,62V34a20.6,20.6 0 0 1 41.2,0V62', CREME, 2.6) + S(r(41, 60, 48, 2.8, CREME, 0.7)) +
    S(pa('M39,15C46,30 39,46 45.4,60H38C35.4,46 37,28 36.4,15Z', '#7b2a3c') + pa('M91,15C84,30 91,46 84.6,60H92C94.6,46 93,28 93.6,15Z', '#7b2a3c')) +
    li('M39.6,19C43,32 39,46 42,58M90.4,19C87,32 91,46 88,58', 'rgba(255,220,190,.28)', 0.5) +
    r(33, 13.4, 64, 1.3, GOLD, 0.6) + ci(33, 14, 1.5, GOLD) + ci(97, 14, 1.5, GOLD) + '</g>' +
    /* Wandfelder */
    /* Das Gemälde: Caesar, wie er sich selbst am liebsten sieht – hoch zu Ross in Gallien, darunter sein Lieblingssatz */
    S(r(41.4, 17.4, 41.2, 37.2, GOLD2, 0.4)) + r(42.2, 18.2, 39.6, 35.6, GOLD, 0.3) + r(43.6, 19.6, 36.8, 32.8, GOLD2) +
    '<g transform="translate(44.4,20.4)"><clipPath id="fGem"><rect width="35.2" height="31.2"/></clipPath><g clip-path="url(#fGem)">' +
    r(0, 0, 35.2, 31.2, '#dfe8da') + r(0, 0, 35.2, 31.2, 'url(#fPh)', 0, ' opacity=".35"') + ci(27.6, 7.4, 3.6, '#f1c15b') + ci(27.6, 7.4, 5.2, 'rgba(241,193,91,.3)') +
    pa('M0,21.5Q7,16.5 14,20T26,18.5T35.2,20.5V31.2H0Z', '#b4cbb6') + pa('M3,20.2v-3.4l1.2,-1.4l1.2,1.4v3.4ZM7,19.4v-2.6l1,-1.2l1,1.2v2.6Z', '#9bb8a0') +
    pa('M0,25.6Q9,22.4 18,25.2T35.2,24V31.2H0Z', '#7fa189') + pa('M0,28.4Q12,26.4 22,28.2T35.2,27.4V31.2H0Z', '#5f8570') +
    /* Feldzeichen im Hintergrund */
    li('M5.6,25.4V11.4', HOLZ, 0.4) + pa('M5.6,11.8h5.4l-1.2,1.9l1.2,1.9H5.6Z', '#b3362d') + li('M32.4,24.6V14', HOLZ, 0.35) + ci(32.4, 13.6, 0.8, GOLD) +
    /* Ross, steigend */
    S(pa('M12.6,20.4C9.6,20.2 8.4,23.4 9.6,26.8C10.2,24.2 11.2,22.8 12.9,22.3Z', '#e9dcc4') +
      pa('M12.2,23.2C11.2,18.4 14.6,14.6 19.4,13.9C21.6,13.6 23.2,12.6 24.2,10.9L25.6,7.9C26.2,6.7 27.7,6.4 28.6,7.3L30.5,9.3C31,9.8 30.7,10.6 30,10.7L28.4,10.8C27.9,12.9 27,14.8 25.6,16.3C24.6,18.6 23,20.2 20.9,21L21.5,26.9H19.9L18.7,21.8C17.2,22.2 15.8,22.2 14.8,21.8L14.2,27.3H12.6Z', '#f7f0e2') +
      pa('M24.6,13.6L28.9,14.5L30,17.1L28.9,17.5L27.7,15.7L24.2,15.6Z', '#f7f0e2') + pa('M23.4,15.2L27.2,17.4L27.3,20.2L26.2,20.2L25.9,18.3L22.7,16.9Z', '#efe5d2'), -0.5, 0.5) +
    li('M24.4,10.6C23.4,11.8 22.6,12.6 21.4,13.2', '#d9ccb4', 0.7) + ci(28.3, 8.4, 0.28, TINTE) +
    /* Caesar: roter Mantel, Lorbeer, Schwert zum Himmel */
    pa('M20.4,8.4C16.6,8.2 12.4,9.8 9.6,13.6C13.4,12.4 16.4,12.8 19.6,13.6Z', '#b3362d') + pa('M19.2,13.8L19.7,8.6Q20.9,7.3 22.2,8.6L22.6,13.4Z', GOLD) + r(19.6, 13.2, 2.2, 3, '#f5ecdc', 0.5) +
    ci(21, 6.5, 1.5, '#f5ecdc') + li('M19.7,5.7Q21,4.5 22.4,5.7', '#4f6e58', 0.55) + li('M22,9.4L24.6,6.2', '#f5ecdc', 0.8) + li('M24.6,6.2L26.6,2.2', '#fffaf0', 0.5) + li('M24,6.6L25.3,5.7', GOLD2, 0.5) +
    /* am Boden: ein gallischer Helm */
    pa('M3.4,27.6a2,2 0 0 1 4,0Z', '#8b6a3c') + li('M3.6,26.4L2.6,25M7.2,26.4L8.2,25', '#efe7d8', 0.4) +
    '</g></g>' +
    r(54, 55.6, 16, 3, GOLD, 0.3) + '<text x="62" y="57.85" text-anchor="middle" font-family="Instrument Serif,serif" font-size="1.9" letter-spacing=".22" fill="#5b2431">VENI · VIDI · VICI</text>' +
    /* Bord mit kleiner Caesar-Büste, Schriftrollen, Öllampe */
    S(r(3, 31, 30, 1.5, HOLZ) + pa('M6,32.5v4l3,-4ZM30,32.5v4l-3,-4Z', HOLZ)) +
    pa('M8.4,31v-2.2h1.2v-1.6q-2,-1 -2,-3.4a3.1,3.1 0 0 1 6.2,0q0,2.4 -2,3.4v1.6h1.2V31Z', CREME) + li('M8.2,23.2q2.6,-1.6 5.2,0', GOLD2, 0.7) +
    r(17, 28.2, 8, 2.8, '#efe2c6', 1.4) + ci(17, 29.6, 1.7, GOLD) + ci(25, 29.6, 1.7, GOLD) + r(18.4, 25.6, 7, 2.6, '#e6d6b8', 1.3) + ci(18.4, 26.9, 1.5, GOLD2) +
    pa('M26.6,31q0,-2.2 2.6,-2.2h1.8l1.6,-1v1.6q0,1.6 -1.8,1.6Z', GOLD) +
    /* Boden */
    r(-18, 90, 196, 12, SAND) + r(-18, 90, 196, 12, 'url(#fMos)') + r(-18, 90, 196, 0.9, 'rgba(90,50,30,.3)') +
    /* Sandalen */
    pa('M60,96.6h8.4q1.2,0 1.2,1v.6H60Z', HOLZ) + li('M62,96.6q1,-3 2.6,0M65,96.6q1,-2.6 2.4,0', HOLZ, 0.45) +
    /* Bett hinten */
    S(r(150, 35, 8, 60, '#6e3a2b', 3) + ci(154, 34, 4.6, '#6e3a2b')) + ci(154, 34, 2.2, GOLD) + r(151.6, 44, 4.8, 0.6, GOLD) + r(151.6, 46.4, 4.8, 0.6, GOLD) +
    r(84, 80, 70, 10, '#f5e9d4', 3) + S('<rect x="123" y="60" width="29" height="18" rx="8" fill="#fffaf0" transform="rotate(-14 138 69)"/>') + ci(151.4, 62.4, 1.1, GOLD) +
    /* Nachttisch: Säulenstumpf */
    S(r(9, 84, 33, 3.2, CREME, 0.8) + r(12.5, 87.2, 26, 14, '#efe4d0')) + li('M17,89V101M21.5,89V101M26,89V101M30.5,89V101M35,89V101', '#dccdb2', 0.9) + r(30, 87.2, 8.5, 14, 'url(#fPu)') +
    dach(-18, 178);
  var zimmerVorn =
    S(pa('M77,104V91Q77,81 89,80L176,73V104Z', '#7b2a3c'), -1.4, -0.6) + li('M77,93.5Q77.6,83.6 89,82.6L176,75.6', GOLD, 1.1) +
    '<path d="M77.4,97.4Q77.6,88 89,86.6L176,79.6V83L89,90Q81,90.6 80.8,97.4Z" fill="url(#fMae)" opacity=".8"/>' + r(76, 100, 100, 6, '#5c1f2d');
  /* zwischen Villa und Taverne: Brunnen, Meilenstein, Zypressen */
  var strasse1 =
    zypresse(192, 91, 60, 7, '#35503f') + zypresse(246, 91, 50, 6.4, '#2b4238') +
    S(pa('M203,91V84H229V91Z', CREME) + r(200.6, 82, 30.8, 2.6, '#efe4d0', 0.8) + r(214.4, 64, 3.2, 18, CREME) + el(216, 64, 6.4, 1.6, '#efe4d0')) + r(222, 84, 7, 7, 'url(#fPu)') +
    li('M216,62.4q-7,1 -8,19M216,62.4q7,1 8,19', '#8fc0c4', 0.7, ' class="f-wasser"') + ci(216, 61.4, 1.6, GOLD) +
    S(pa('M236,91V78a3.4,3.4 0 0 1 6.8,0V91Z', '#e9dcc3')) + '<text x="239.4" y="84" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="3" fill="#8a6f44">I</text>';

  /* ── 2 · Taverne zum Lorbeer ── */
  var tresenSteine = ''; (function () { var f = ['#1f5a5c', GOLD, '#7b2a3c', '#efe4d0', '#c26a43', '#3d5a4c'], i, x, y, w, h; saat = 11; for (i = 0; i < 150; i++) { x = 64 + zufall() * 110; y = 85.2 + zufall() * 13; w = 0.9 + zufall() * 1.7; h = 0.8 + zufall() * 1.3; tresenSteine += '<path d="M' + n2(x) + ',' + n2(y) + 'l' + n2(w) + ',' + n2(-0.5 + zufall()) + 'l' + n2(-0.6 + zufall()) + ',' + n2(h) + 'l' + n2(-w) + ',' + n2(-0.4 + zufall() * 0.8) + 'Z" fill="' + f[i % 6] + '"/>'; } })();
  var kraeuter = function (x, y) { return li('M' + x + ',' + y + 'v5', '#8a6f44', 0.4) + pa('M' + x + ',' + (y + 4) + 'c-3,2 -3.4,7 -1.6,10c.8,-2 1.2,-2.6 1.6,-4c.4,1.4 .8,2 1.6,4c1.8,-3 1.4,-8 -1.6,-10Z', '#4f6e58'); };
  var knoblauch = function (x, y) { var s = li('M' + x + ',' + y + 'v13', '#cdbb98', 0.5), i; for (i = 0; i < 4; i++) s += pa('M' + (x + (i % 2 ? 1.3 : -1.3)) + ',' + (y + 3 + i * 3) + 'c-2,.6 -2,3 0,3.4c2,-.4 2,-2.8 0,-3.4Z', '#f3ead9'); return s; };
  var pfanne = function (x, y, rr) { return li('M' + x + ',' + y + 'v' + (6 - rr * 0.2), '#3a2622', 1) + ci(x, y + 6 + rr, rr, '#3a2622') + ci(x, y + 6 + rr, rr - 1.1, '#54372f'); };
  var kuecheHinten =
    S(r(-18, 10, 196, 80, '#8f4630')) + r(-14, 10, 188, 80, '#b65f3f') + r(-14, 10, 188, 80, 'url(#fRau)', 0, ' opacity=".5"') + r(100, 10, 74, 62, 'url(#fPu)', 0, ' opacity=".6"') +
    r(-14, 70, 188, 20, '#9a4c33') + r(-14, 70, 188, 0.8, 'rgba(255,225,190,.3)') +
    /* Regale mit Amphoren und Schalen */
    S(r(4, 39, 48, 1.6, HOLZ) + r(4, 61, 48, 1.6, HOLZ)) + amphore(12, 39, 1, '#8f4630') + amphore(22, 39, 0.8, '#d9b98a') + S(pa('M30,34.6h10q-.6,4.4 -5,4.4q-4.4,0 -5,-4.4Z', '#efe4d0')) + amphore(47, 39, 0.9, '#6f3423') +
    S(pa('M8,56.4h11q-.6,4.6 -5.5,4.6q-4.9,0 -5.5,-4.6Z', GOLD)) + r(24, 54, 5, 7, '#1f5a5c', 1) + r(23.4, 53, 6.2, 1.4, '#efe4d0', 0.6) + r(32, 55.4, 4.4, 5.6, '#efe4d0', 1) + amphore(45, 61, 1, '#8f4630') +
    /* Stange mit Pfannen, Knoblauch, Kräutern */
    r(58, 12.6, 80, 1.2, '#3a2622', 0.6) + r(62, 10, 1, 3, '#3a2622') + r(133, 10, 1, 3, '#3a2622') +
    knoblauch(66, 13.6) + kraeuter(74, 13.6) + kraeuter(81, 13.6) + pfanne(106, 13.6, 6.2) + pfanne(120, 13.6, 4.6) + knoblauch(130, 13.6) +
    /* Ofen: gemauerter Bogen mit Feuer und Topf */
    S(pa('M134,82V52a19,19 0 0 1 38,0V82Z', '#d9b98a')) + pa('M134,82V52a19,19 0 0 1 38,0V82Z', 'url(#fPu)') + pa('M139,82V53a14,14 0 0 1 28,0V82Z', '#2a1512') +
    li('M134,52a19,19 0 0 1 38,0', '#c9a777', 0.5, ' stroke-dasharray="4 1.2"') +
    '<g class="f-feuer">' + pa('M146,80q-3,-6 1,-10q.6,3 2.6,4q-.6,-6 3.4,-9q.4,5 3.4,7q1,-2.4 .6,-4.4q4.6,5 2,12.4Z', '#f0923a') + pa('M149.4,80q-1.6,-3.6 1,-6q.6,2 2,2.6q0,-3 2,-4.6q.6,3 2.4,4.4q1.4,1.6 .2,3.6Z', '#ffd27a') + '</g>' +
    '<g class="f-dampf" fill="none" stroke="#fdf3e2" stroke-width="1" stroke-linecap="round"><path d="M147.6,57q-2,-2.6 0,-5.2t0,-5.2"/><path d="M153,58q-2,-2.6 0,-5.2t0,-5.2"/><path d="M158.4,57q-2,-2.6 0,-5.2t0,-5.2"/></g>' +
    r(141.4, 62, 23.2, 1.8, '#0f0a09', 0.9) + r(144, 60.4, 18, 9.6, '#0f0a09', 2.2) + r(143, 58.6, 20, 2.4, '#241816', 1.2) + r(151.4, 57, 3.2, 1.8, '#241816', 0.9) +
    r(-18, 90, 80, 12, '#7a3a28') + r(-18, 90, 80, 12, 'url(#fMos)') + dach(-18, 178);
  var kuecheVorn =
    S(r(63, 83, 113, 20, '#5a2a1c') + r(61, 80, 117, 3.6, '#f0e6d4', 1)) + tresenSteine + r(63, 83.6, 113, 1.2, 'rgba(0,0,0,.25)') +
    /* auf dem Tresen: Brett mit Fisch und Messer, Brot, Oliven */
    S(r(88, 78.6, 20, 1.5, '#c9a777', 0.6)) + pa('M91,78.4q4,-3.6 9,0q-5,3 -9,0Zm9,0l2.6,-1.8v3.4Z', '#8fa9ab') + ci(93.2, 78, 0.35, TINTE) + pa('M102,77.4l6,.5l-.2,.9l-5.8,-.4Z', '#e9e4da') + r(107.6, 77.6, 3.2, 1, '#3a2622', 0.4) +
    S(pa('M113,80q0,-5 5.4,-5q5.4,0 5.4,5Z', '#c98f4e')) + li('M115.6,77.2l1,1.4M118.2,76.4l1,1.6M120.8,77l.8,1.4', '#a56e33', 0.4) +
    pa('M127,77h8q-.4,3 -4,3q-3.6,0 -4,-3Z', '#efe4d0') + ci(129.4, 76.6, 0.9, '#3d5a4c') + ci(131.4, 76.4, 0.9, '#2b2b20') + ci(133, 76.7, 0.8, '#3d5a4c');
  /* draußen: das Wirtshausschild, dann der Weinstand */
  var schild = li('M250,24h-12', '#3a2622', 0.9) + li('M247,24v4M241,24v4', '#3a2622', 0.4) + S(r(236, 28, 16, 10, '#f3e7d2', 1)) +
    li('M240,35.4q4,-6 8,0', '#4f6e58', 0.8) + li('M240.8,34.2l-1,-1.4M242.6,32.8l-.6,-1.6M245.4,32.8l.6,-1.6M247.2,34.2l1,-1.4', '#4f6e58', 0.6) + '<text x="244" y="31.4" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="2.3" letter-spacing=".3" fill="#6e3a2b">TABERNA</text>';
  var weinstand =
    zypresse(188, 91, 54, 6.6, '#35503f') +
    li('M198,91V52M240,91V52', HOLZ, 1.3) + S(pa('M194,52h50l3,9q-3.2,2.6 -6.2,0q-3,2.6 -6.2,0q-3,2.6 -6.2,0q-3,2.6 -6.2,0q-3,2.6 -6.2,0q-3,2.6 -6.2,0q-3,2.6 -6.2,0q-3,2.6 -6.2,0Z', 'url(#fStr)')) + r(194, 51, 50, 1.6, HOLZ, 0.6) +
    S(r(200, 78, 38, 13, '#8a5a3a') + r(198.6, 76, 40.8, 2.4, '#a8744c', 0.6)) + li('M206,78V91M216,78V91M226,78V91', '#6e452c', 0.5) +
    amphore(205, 76, 1, '#b65f3f') + amphore(214, 76, 1.1, '#8f4630') + amphore(223.4, 76, 1, '#b65f3f') + S(pa('M229.4,72.6h6q-.2,3.4 -3,3.4q-2.8,0 -3,-3.4Z', GOLD)) +
    '<g fill="#6d3b6c">' + ci(207, 58, 1.3, '#6d3b6c') + ci(209, 59.6, 1.3, '#6d3b6c') + ci(205.4, 60, 1.3, '#6d3b6c') + ci(207.4, 61.8, 1.3, '#6d3b6c') + '</g>' + li('M207,52v5', '#4f6e58', 0.5) +
    S(r(245, 66, 12, 25, '#e9dcc3', 1)) + '<text x="251" y="72.4" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="3.4" fill="#7b2a3c">VINVM</text><text x="251" y="79" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="2.6" fill="#8a6f44">II · IV</text>';

  /* ── 3 · Der Senat ── */
  var raenge = function (sp) { var s = '', i, x; for (i = 0; i < 3; i++) { x = sp ? 138 - i * 14 : -18; s += r(sp ? x : -18, 64 + i * 9, sp ? 200 - x : 54 + i * 14, 40, ['#3c141e', '#45182a', '#4d1d28'][i]) + r(sp ? x : -18, 64 + i * 9, sp ? 200 - x : 54 + i * 14, 1.1, 'rgba(255,225,200,.22)'); } return s; };
  var senatHinten = (function () {
    var s = S(r(-18, 10, 196, 80, '#2e0f17')) + S(saeule(-29, 21.4, 91, 6.4, '#efe4d0', '#d6c8ad') + saeule(183, 21.4, 91, 6.4, '#cdbfa6', '#b3a58c')) + r(-14, 10, 188, 80, '#4d1d28') + r(-14, 10, 188, 80, 'url(#fRau)', 0, ' opacity=".22"'), x;
    /* Lichtbahnen aus den Oberfenstern */
    s += pa('M30,10h16L18,90H-6Z', 'rgba(255,214,170,.07)') + pa('M84,10h18L74,90H48Z', 'rgba(255,214,170,.07)') + pa('M140,10h16L130,90H106Z', 'rgba(255,214,170,.07)');
    /* Gebälk mit Inschrift, dunkle Säulen dahinter */
    for (x = -8; x < 170; x += 24) s += saeule(x, 21.4, 80, 6.4, '#632836', '#501e2b');
    s += r(-14, 10, 188, 8.6, '#6b2c3b') + r(-14, 18.2, 188, 0.7, GOLD2) + r(-14, 10, 188, 0.8, 'rgba(255,225,200,.2)') +
      '<text x="80" y="16.2" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="4.2" letter-spacing="1.5" fill="' + GOLD + '" opacity=".85">SENATVS · POPVLVSQVE · ROMANVS</text>';
    /* Standarte mit Adler */
    s += r(124.4, 24, 0.9, 50, GOLD2) + S(r(118, 30, 13.6, 17, '#7b2a3c') + pa('M118,47h13.6l-3.4,3l-3.4,-3l-3.4,3Z', '#7b2a3c')) + r(118, 30, 13.6, 1, GOLD) +
      '<text x="124.8" y="40.6" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="3.6" letter-spacing=".3" fill="' + GOLD + '">SPQR</text>' +
      pa('M124.8,22.4c-2.6,-3.4 -6,-3 -8.4,-1c2.6,.4 3.6,1.6 4.6,3.4h7.6c1,-1.8 2,-3 4.6,-3.4c-2.4,-2 -5.8,-2.4 -8.4,1Z', GOLD) + ci(124.8, 21.4, 1.2, GOLD);
    s += raenge(0) + raenge(1);
    s += r(-18, 91, 196, 12, '#e9dcc3') + r(-18, 91, 196, 12, 'url(#fMos)') + r(-18, 91, 196, 0.9, 'rgba(60,20,20,.35)');
    return s + dach(-32, 192);
  })();
  var pult =
    S(r(40, 96, 88, 6, '#d9cbb0') + r(46, 84, 76, 13, '#efe4d0') + r(43.5, 81.6, 81, 3.6, CREME, 0.8)) + r(111, 84, 11, 13, 'url(#fPu)') + r(46, 85.2, 76, 0.5, GOLD2) + r(46, 95.6, 76, 0.5, GOLD2) + '<text x="84" y="94.4" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="7.4" letter-spacing="1.6" fill="' + GOLD2 + '">SPQR</text>';
  /* draußen: Treppe, Fackeln, Zypressen im Abendlicht */
  var strasse3 =
    zypresse(200, 91, 58, 7, '#24352f') + zypresse(246, 91, 66, 7.6, '#1c2a27') + zypresse(258, 91, 44, 6, '#24352f') +
    pa('M178,91V85h7v2h6v2h6v2Z', '#cdbb98') + fackel(214, 91) + fackel(234, 91);

  /* ── 4 · Das Gastmahl in Caesars Garten ── */
  var kerze = function (x) { return r(n2(x - 0.8), 70.4, 1.6, 9.6, CREME) + r(n2(x - 1.8), 79.2, 3.6, 0.9, GOLD) + '<path class="f-flamme" d="M' + x + ',64.4q2.2,3.4 0,5.8q-2.2,-2.4 0,-5.8z" fill="#ffc861"/>'; };
  var becher = function (x) { return '<path d="M' + (x - 1.7) + ',72.6h3.4q0,3.6 -1.7,3.8q-1.7,-.2 -1.7,-3.8zM' + (x - 0.3) + ',76.2h.6v3h1.3v.8h-3.2v-.8h1.3z" fill="' + GOLD + '"/>'; };
  var laternen = (function () {
    var s = '', d = 'M-22,2', k, i, x, y, f = ['#ffc861', '#f0923a', '#ffd98f'];
    for (k = 0; k < 4; k++) { d += 'Q' + (k * 50 + 3) + ',15 ' + (k * 50 + 28) + ',3'; for (i = 1; i < 5; i++) { x = -22 + k * 50 + i * 10; y = 2.6 + 6.2 * Math.sin(Math.PI * i / 5); s += ci(x, n2(y + 3.4), 3.6, 'rgba(255,190,90,.16)') + li('M' + x + ',' + n2(y) + 'v1.6', '#8a6f44', 0.3) + r(x - 1.3, n2(y + 1.6), 2.6, 3.6, f[(i + k) % 3], 1.1) + r(x - 1.5, n2(y + 1.3), 3, 0.7, '#3a2622', 0.3); } }
    return li(d, '#8a6f44', 0.35) + s;
  })();
  var gartenHinten =
    zypresse(-4, 96, 78, 8.6, '#161f22') + zypresse(14, 96, 58, 7, '#1b272a') + zypresse(150, 96, 84, 9, '#161f22') + zypresse(168, 96, 62, 7.4, '#1b272a') + zypresse(80, 96, 50, 6, '#141b20') +
    /* Villa im Hintergrund mit erleuchteten Fenstern */
    
    saeule(-16, 6, 96, 5, '#cfc6b6', '#aba292') + saeule(171, 6, 96, 5, '#cfc6b6', '#aba292') + laternen;
  var tafel =
    '<g transform="translate(0,6)">' + S(r(-40, 80, 240, 22, '#efe7d8'), 0, -0.9) + r(-40, 84.4, 240, 3.6, 'url(#fMae)') + r(-40, 83.6, 240, 0.5, GOLD) + r(-40, 88.4, 240, 0.5, GOLD) +
    kerze(30) + kerze(104) + kerze(141) + becher(47) + becher(112) + becher(126) + becher(153) + becher(14) +
    '<path d="M57,74.4h15q-1,5.6 -7.5,5.6q-6.5,0 -7.5,-5.6z" fill="' + GOLD + '"/><g fill="#6d3b6c"><circle cx="61" cy="73.2" r="1.7"/><circle cx="64.4" cy="73.4" r="1.7"/><circle cx="67.8" cy="73.2" r="1.7"/><circle cx="62.7" cy="70.8" r="1.7"/><circle cx="66.1" cy="70.8" r="1.7"/><circle cx="64.4" cy="68.4" r="1.7"/></g>' + li('M64.4,66.8q1.6,-2.4 3.6,-1.6', '#4f6e58', 0.6) +
    '<ellipse cx="88" cy="79" rx="11.5" ry="1.5" fill="' + GOLD + '"/><path d="M79.5,78.4q8.5,-11 17,0z" fill="#a4532f"/><circle cx="88" cy="72.6" r=".9" fill="' + GOLD + '"/>' +
    amphore(120, 80, 1.05, '#b65f3f') + pa('M2,77.4q0,-4 4.6,-4q4.6,0 4.6,4v2.6H2Z', '#c98f4e') + el(22, 79.2, 4.6, 0.9, GOLD) + ci(20.6, 78, 1.1, '#3d5a4c') + ci(22.6, 77.8, 1.1, '#c9532f') + ci(24, 78.3, 1, '#3d5a4c') +
    el(137, 79.3, 4.4, 0.8, GOLD) + pa('M133.6,79q3.4,-4.6 6.8,0Z', '#e9c46a') + '</g>';

  /* ── Aufbau: Himmel · ferne Stadt · nahe Stadt · die Welt mit vier Orten · feste Einblendungen ── */
  var XA = 0, XB = 270, XC = 540, XD = 810;
  var ort = function (id, x, k, innen) { return '<section class="f-ort ' + k + '" id="' + id + '" style="left:' + x + 'em">' + innen + '</section>'; };
  var sterne = ''; (function () { var i; saat = 5; for (i = 0; i < 46; i++) sterne += ci(n2(-40 + zufall() * 240), n2(zufall() * 58), n2(0.16 + zufall() * 0.26), '#efe7d8'); })();
  var haken = '<i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3,12L10,19L22,2"/></svg></i>';

  B.innerHTML = DEFS +
    '<div class="f-himmel"><i id="fH2"></i><i id="fH3"></i><i id="fH4"></i></div>' +
    '<div class="f-r" id="fR">' +
    '<svg class="f-svg" id="fSt" viewBox="0 0 160 100" aria-hidden="true">' + sterne + '</svg><i class="f-so" id="fSo"></i><i class="f-mo" id="fMo"></i>' +
    '<div class="f-lay" id="fL0">' + svg('', fern) + '</div><div class="f-lay" id="fL1">' + svg('', mittel) + '</div>' +
    '<div class="f-lay" id="fW">' + svg('', boden) +

    /* 1 · Schlafzimmer */
    ort('fA', XA, '', svg('', vorVilla + strasse1 + schild + zimmerHinten) +
      fig('fAc', CA, 112, 96, 64, 1, 'f-bew') + '<span class="f-zzz" id="fAz">z<i>z</i><em>Z</em></span>' + svg('f-vorn', zimmerVorn) +
      handy('fAh', 14.4, 38, 46, { uhr: '07:00', datum: 'Sonntag, 14. März', name: 'Assistent', unter: ueberH, bild: '<img src="' + FL + '" alt="">', ton: '#4d4335', plan: PLAN }) +
      blase('fAb1', 42, 25, 45, 'l', 'f-dk f-kl', claude, 'Guten Morgen, Caesar. Um 14&nbsp;Uhr sprichst du im Senat. Und heute Abend kommt Kleopatra.') +
      blase('fAb2', 43, 53, 42, 'r', 'f-kl', 'Caesar', 'Heute schon?! Dann gebe ich ein Gastmahl. 40&nbsp;Gäste.') +
      blase('fAb3', 42, 47, 45, 'l', 'f-dk f-kl', claude, 'Ich kümmere mich: Koch, Wein, alles. Du musst nur in den Senat.')) +

    /* 2 · Taverne */
    ort('fB', XB, 'f-dunkel', svg('', '<g transform="translate(-8,0)">' + weinstand + '</g>' + kuecheHinten) +
      fig('fBc', MA, 122, 107, 70, 1, 'f-koch f-bew', HUT) + svg('f-vorn', kuecheVorn) +
      handy('fBp', 60, 53.4, 26.6, { uhr: '10:30', datum: 'Sonntag, 14. März', name: 'Hermes', unter: 'für Julius Caesar', bild: '<img src="' + FL + '" alt="">', ton: '#6b5326' }) +
      blase('fBb1', 63, 22, 46, 'l', 'f-dk f-kl', hermes, 'Guten Tag, hier ist Hermes. Ich rufe für Julius Caesar an. Kochen Sie heute Abend für 40&nbsp;Gäste?') +
      blase('fBb2', 75, 46, 32, 'r', 'f-kl', 'Der Koch', ['40&nbsp;Gäste? Heute Abend?', 'Für Caesar: ja.<br>Um 18&nbsp;Uhr bin ich&nbsp;da.'])) +

    /* 3 · Senat */
    ort('fC', XC, 'f-dunkel', svg('', strasse3 + senatHinten) +
      fig('', MA, 13, 88, 36, 0, 'f-sil') + fig('', AP, 31, 88, 36, 0, 'f-sil') + fig('', SO, 133, 88, 36, 1, 'f-sil') + fig('', AL, 151, 88, 36, 1, 'f-sil') + '<span class="f-zzz f-zk" style="left:9.6em;top:15.4em">z<i>z</i><em>z</em></span>' +
      fig('', SO, 2, 108, 44, 0, 'f-sen f-bew') + fig('', NA, 23, 108, 44, 0, 'f-sen f-bew') + fig('', AL, 140, 108, 44, 1, 'f-sen f-bew') + fig('', AP, 160, 108, 44, 1, 'f-sen f-bew') +
      svg('', pult) + fig('fCc', CA, 74, 86, 66, 1, 'f-bew') +
      handy('fCh', 101, 45.6, 36, { uhr: '14:20', datum: 'Sonntag, 14. März', name: 'Kleopatra', unter: 'Alexandria', live: '<img src="' + FL + '" alt="">Hermes spricht für dich', bild: '<img src="assets/bueste-cleopatra.png" alt="">', rund: 1, ton: '#1f5a5c' }) +
      blase('fCb1', 13, 31, 40, 'r', '', 'Caesar', ['Senatoren! Gallien ist erobert&nbsp;…', 'Senatoren! Gallien ist&nbsp;… äh&nbsp;…', '…&nbsp;und Rom ist größer denn&nbsp;je!']) +
      blase('fCb2', 122, 35, 36, 'l', 'f-kl f-eng', kleo, 'Julius? Ich bringe heute Abend 12&nbsp;Gäste mehr mit.') +
      blase('fCb3', 122, 55, 36, 'l', 'f-dk f-kl f-eng', hermes, 'Hier ist Hermes. Caesar spricht gerade im Senat. Ich gebe es dem Koch weiter.')) +

    /* 4 · Gastmahl */
    ort('fD', XD, 'f-dunkel f-kerzen', svg('', gartenHinten) +
      fig('', NA, 21, 92, 38, 0, 'f-sil') + fig('', AL, 62, 92, 38, 0, 'f-sil') + fig('', MA, 100, 92, 38, 1, 'f-sil') + fig('', SO, 122, 92, 38, 1, 'f-sil') + fig('', AP, 143, 92, 38, 1, 'f-sil') +
      fig('', MA, 6, 100, 48, 0, 'f-koch', HUT) + fig('', SO, 27, 100, 48, 0, '') + fig('', AP, 154, 100, 48, 1, '') + fig('', AL, 134, 100, 48, 1, '') + fig('', NA, 114, 100, 48, 1, '') +
      fig('fDk', KL, 47, 100, 50, 0, 'f-bew') + fig('fDc', CA, 88, 106, 62, 1, 'f-bew') + svg('f-vorn', tafel) +
      blase('fDb1', 9, 30, 41, 'r', 'f-kl', kleo, 'Wer hat das alles organisiert?') +
      blase('fDb2', 76, 35, 24, 'l', 'f-kl', 'Caesar', 'Mein Assistent.') +
      blase('fDb3', 15, 30, 35, 'r', 'f-kl', kleo, 'Der kann telefonieren?') +
      blase('fDb4', 76, 35, 29, 'l', 'f-kl', 'Caesar', 'Seit er Hermes hat.')) +
    '</div><div class="f-chat" id="fChat"></div>' +

    /* feste Einblendungen */
    '<div class="f-titel" id="fTitel"><p>Ein Tag im Leben von</p><h2><span>Julius</span> <span>Caesa<span class="f-sitz">r<i data-fsitz="titel"></i></span></span></h2><span id="fHinweis">Scrollen</span></div>' +
    '<p class="f-uhr" id="fUhr"><b id="fUz">07:00</b><span id="fUo">Rom</span></p>' +
    '<h3 class="f-kopf" id="fAk">Caesars Assistent stellt den Tag vor.</h3><h3 class="f-kopf" id="fBh">Der Assistent lässt Hermes anrufen.</h3><h3 class="f-kopf" id="fWk">Nächster Anruf: der Weinhändler.</h3><h3 class="f-kopf" id="fCk">Caesar redet weiter. Hermes nimmt ab.</h3>' +
    '<div class="f-widget" id="fBw" style="' + P(8, 30) + '"><div class="widget-rahmen" style="--s:1"><iframe class="widget" title="Hermes-Fenster im Assistenten, Beispiel" data-src="widgets/call-stein.html"></iframe></div></div>' +
    '<svg class="f-svg f-spur" viewBox="0 0 160 100" aria-hidden="true"><path id="fSp" d=""/></svg>' +
    '<div class="f-bote" id="fBote"><i class="f-muenze"></i><svg class="f-rolle" viewBox="0 0 30 14" aria-hidden="true"><path d="M3,3h24v8H3z" fill="#fdf9f0"/><ellipse cx="3" cy="7" rx="1.6" ry="4" fill="#e6d6b8"/><ellipse cx="27" cy="7" rx="1.6" ry="4" fill="#e6d6b8"/><path d="M13,3h4v8h-4z" fill="#c9532f"/><circle cx="15" cy="10" r="3.4" fill="#c9532f"/><circle cx="15" cy="10" r="1.5" fill="#8f3b2e"/></svg><img id="fBi" src="' + FL + '" alt=""></div>' +
    '<h3 class="f-gross" id="fDh">' + zeilen(['Planen kann dein', 'Assistent allein.', '<em>Anrufen kann</em>', '<em>er mit Hermes<span class="f-sitz f-sitz-e">.<i data-fsitz="ende"></i></span></em>']) + '</h3>' +
    '<div class="f-zettel" id="fZ" style="' + P(113, 4.6, 43.4) + '"><i class="f-nadel"></i><p class="f-zk">' + KIS + 'Dein Assistent erledigt</p><p><b>Gastmahl</b><span id="fZs">19 Uhr · 40 Gäste</span></p>' +
    '<div class="f-zl" id="fZ1">' + haken + '<span>Koch buchen</span>' + stand('fZ1e') + '</div><div class="f-zl" id="fZ2">' + haken + '<span>Wein bestellen</span>' + stand('fZ2e') + '</div>' +
    '<div class="f-zl f-neu" id="fZ3">' + haken + '<span>12 Gäste mehr</span>' + stand('fZ3e') + '</div></div>' +
    '</div><i class="f-korn" id="fKorn"></i>' +
    '<button type="button" class="f-skip" id="fSkip" aria-label="Diesen Abschnitt überspringen"><span>Überspringen</span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6,1.5V10M2.4,6.6L6,10.2L9.6,6.6"/></svg></button>';

  /* Papierkorn: ein kleines Rauschbild, einmal erzeugt und gekachelt */
  (function () { try { var c = document.createElement('canvas'), x, d, i, v; c.width = c.height = 128; x = c.getContext('2d'); d = x.createImageData(128, 128); for (i = 0; i < d.data.length; i += 4) { v = Math.random(); d.data[i] = d.data[i + 1] = d.data[i + 2] = v < 0.5 ? 0 : 255; d.data[i + 3] = Math.random() * 9; } x.putImageData(d, 0, 0); document.getElementById('fKorn').style.backgroundImage = 'url(' + c.toDataURL() + ')'; } catch (e) {} })();

  var $ = function (id) { return document.getElementById(id); }, n = 0;
  [].forEach.call(B.querySelectorAll('.f-sen'), function (e) { if (!e.id) e.id = 'fx' + n++; });
  var alt = {};
  function st(el, eig, wert) { var k = el.id + eig; if (alt[k] === wert) return; alt[k] = wert; el.style[eig] = wert; }
  function kls(el, name, an) { var k = el.id + '.' + name; if (alt[k] === an) return; alt[k] = an; el.classList.toggle(name, an); }
  function text(el, t) { var k = el.id + '#'; if (alt[k] === t) return; alt[k] = t; el.innerHTML = t; }
  var glatt = function (u) { return u * u * (3 - 2 * u); };
  /* Wert aus einer Liste von Stützpunkten [p, wert, …]; zwischen den Punkten weich */
  function spur(K, p, i) { var j = 1; if (p <= K[0][0]) return K[0][i]; while (j < K.length && K[j][0] < p) j++; if (j >= K.length) return K[K.length - 1][i]; var a = K[j - 1], b = K[j]; return a[i] + (b[i] - a[i]) * glatt((p - a[0]) / (b[0] - a[0])); }
  function farbe(K, p) { var j = 1; while (j < K.length - 1 && K[j][0] < p) j++; var a = K[j - 1], b = K[j], u = kl((p - a[0]) / (b[0] - a[0])); return 'rgb(' + [0, 1, 2].map(function (i) { return Math.round(a[1][i] + (b[1][i] - a[1][i]) * u); }).join(',') + ')'; }
  function maske(el, p, a, b) { var z = el.querySelectorAll('.ml > span'), m = z.length, d = (b - a) / (m + 1); for (var i = 0; i < m; i++) { var w = 'translateY(' + ((1 - aus(seg(p, a + i * d, a + i * d + 2 * d))) * 108).toFixed(1) + '%)'; if (z[i]._w !== w) { z[i]._w = w; z[i].style.transform = w; } } }
  /* Sprechblase: klappt wie ein Papierzettel an ihrer Spitze auf (a…b) und wieder zu (c…d) */
  function falte(el, p, a, b, c, d, dy) {
    var u = aus(seg(p, a, b)); if (c) u *= 1 - glatt(seg(p, c, d));
    st(el, 'visibility', u > 0.01 ? 'inherit' : 'hidden'); st(el, 'transform', (dy ? 'translateY(' + dy.toFixed(2) + 'em) ' : '') + 'rotate(' + ((1 - u) * (el.classList.contains('sp-l') ? -14 : 14)).toFixed(2) + 'deg) scale(' + (0.25 + 0.75 * u).toFixed(3) + ')');
  }
  /* Papierstreifen mit einer Zeile Schrift: wird von links hereingeschoben und wieder hinaus */
  /* Der Text kommt mit dem Scrollen Wort für Wort: V = [[von, bis], …], eine Zeile je Fassung des Textes */
  function rede(el, p, V) {
    var ps = el._p || (el._p = [].map.call(el.querySelectorAll('.f-tx > p'), function (q) { return q.querySelectorAll('.w'); })), v = 0, i;
    for (i = 1; i < V.length; i++) if (p >= V[i][0]) v = i;
    var n = ps[v].length, k = Math.ceil(seg(p, V[v][0], V[v][1]) * n), key = v * 1000 + k; if (el._k === key) return; el._k = key;
    for (i = 0; i < ps.length; i++) ps[i][0].parentNode.classList.toggle('an', i === v);
    for (i = 0; i < n; i++) ps[v][i].classList.toggle('da', i < k);
  }
  function schieb(el, p, a, b, c, d) { var u = aus(seg(p, a, b)) * (1 - glatt(seg(p, c, d))); st(el, 'visibility', u > 0.002 ? 'inherit' : 'hidden'); st(el, 'transform', 'rotate(-1.2deg) translateX(' + (-(1 - u) * 130).toFixed(2) + '%)'); }
  function anruf(el, p, klingelt, tipp, an, aus2) { kls(el, 'klingelt', p >= klingelt && p < an); kls(el, 'tipp', p >= tipp && p < an); kls(el, 'verbunden', p >= an && p < aus2); }
  var sen = [].slice.call(B.querySelectorAll('.f-sen'));

  /* Kamera: steht an den vier Orten fast still und fährt dazwischen seitwärts durch die Stadt */
  var KAM = [[0, -170], [0.03, -170], [0.10, 0], [0.28, 5], [0.35, 270], [0.50, 275], [0.585, 540], [0.78, 545], [0.85, 810], [1, 815]];
  var UHR = [[0, 6.5], [0.10, 7], [0.28, 7.25], [0.35, 10.5], [0.50, 10.75], [0.585, 14], [0.78, 14.4], [0.85, 19], [1, 19.5]];
  var kamQ = function (p) { return spur(KAM, p, 1); };
  /* ── Hochformat (Fenster höher als breit, dieselbe Bedingung wie in fahrt.css) ──
     Die Welt steht groß im unteren Teil, die Kamera geht dicht an die Stelle, an der gerade etwas geschieht; Uhr, Zeile, Zettel und das
     Gespräch stehen fest darüber. hU = ein em der Welt in px, hO = ein em der Einblendungen in px, hW = sichtbare Breite der Welt in em,
     hY = Dachkante der Welt in em von oben. Stützpunkte der Kamera: [p, Ort in der Welt, Anteil der Bildbreite, an dem er steht]. */
  var MQ = matchMedia('(max-aspect-ratio: 1/1)'), hoch = false, hU = 4, hO = 10, hW = 90, hY = 78, hWz = 0.6, hZx = 0, hZy = 0, hKey = '';
  var STOPS = [[0, -70, 0.5], [0.03, -70, 0.5], [0.10, 25.5, 0.30], [0.124, 25.5, 0.30], [0.148, 110, 0.62], [0.214, 110, 0.62], [0.236, 25.5, 0.30], [0.266, 25.5, 0.30],
    [0.35, XB + 66.4, 0.87], [0.398, XB + 66.4, 0.87], [0.418, XB + 66.4, 0.13], [0.494, XB + 66.4, 0.13], [0.53, XB + 211, 0.5], [0.55, XB + 211, 0.5],
    [0.59, XC + 74, 0.5], [0.664, XC + 74, 0.5], [0.684, XC + 108.7, 0.3], [0.778, XC + 108.7, 0.3], [0.85, XD + 66, 0.5], [1, XD + 70, 0.5]];
  var KAMH = [[0, 0], [1, 0]], BOTEH = [[0, 0, 0, 0, 1], [1, 0, 0, 0, 1]];
  /* Das Gespräch im Hochformat: [Blase, Seite des Sprechers, Fenster [auf von, bis, zu von, bis, Unterkante in em unter der Dachkante], Rede, Blase, die sie nach oben schiebt] */
  var HB = [
    ['fAb1', 'l', [[0.150, 0.164, 0.216, 0.224, 27]], [[0.156, 0.188]], 'fAb2'], ['fAb2', 'r', [[0.192, 0.206, 0.258, 0.264, 27]], [[0.198, 0.214]], 'fAb3'], ['fAb3', 'l', [[0.228, 0.24, 0.258, 0.264, 27]], [[0.233, 0.252]], ''],
    ['fBb1', 'l', [[0.408, 0.42, 0.482, 0.488, 28]], [[0.412, 0.438]], 'fBb2'], ['fBb2', 'r', [[0.442, 0.454, 0.482, 0.488, 28]], [[0.446, 0.456], [0.462, 0.476]], ''],
    ['fCb1', 'l', [[0.592, 0.604, 0.664, 0.672, 17]], [[0.596, 0.616], [0.644, 0.652], [9, 9]], ''],
    ['fCb2', 'l', [[0.702, 0.714, 0.766, 0.772, 35]], [[0.706, 0.722]], 'fCb3'], ['fCb3', 'l', [[0.73, 0.742, 0.766, 0.772, 35]], [[0.735, 0.758]], ''],
    ['fDb1', 'l', [[0.886, 0.896, 0.914, 0.919, 40]], [[0.888, 0.898]], 'fDb2'], ['fDb2', 'r', [[0.9, 0.91, 0.914, 0.919, 40]], [[0.902, 0.909]], ''],
    ['fDb3', 'l', [[0.92, 0.93, 0.948, 0.954, 40]], [[0.922, 0.932]], 'fDb4'], ['fDb4', 'r', [[0.934, 0.944, 0.948, 0.954, 40]], [[0.936, 0.944]], '']];
  var kam = function (p) { return hoch ? spur(KAMH, p, 1) : kamQ(p); };
  var F = function (p, x) { return x - kamQ(p); };   // Ort in der Welt → Ort im Bild, wenn die Kamera bei p steht
  var FERN = [[0, [226, 168, 130]], [0.3, [176, 201, 190]], [0.6, [176, 201, 190]], [0.76, [150, 78, 96]], [0.875, [26, 21, 46]], [1, [26, 21, 46]]];
  var NAH = [[0, [203, 133, 100]], [0.3, [133, 168, 152]], [0.6, [133, 168, 152]], [0.76, [100, 46, 72]], [0.875, [17, 14, 32]], [1, [17, 14, 32]]];
  /* Der Flügel ist der Bote: er trägt jeden Anruf durch die Stadt. Stützpunkte [p, x im Bild, y, Drehung, Größe] */
  var H1 = XA + 25.5, H2 = XB + 66.4, H3 = XC + 109.7;   // Oberkante der drei Handys: dort sitzt der Flügel, solange telefoniert wird
  var SITZ = [[0.105, 0.256, H1, 38.8, 5, 0.6], [0.364, 0.49, H2, 54.2, 5, 0.52], [0.64, 0.774, H3, 46.4, 5, 0.56]];
  /* Zwei Sitzplätze hängen an der Schrift und werden gemessen (sitze): oben auf dem letzten Buchstaben des Titels und am Schluss
     neben dem Wort «Hermes.». tP und eP = [x, y, Größe] in em des Bildes. */
  var BOTE = [], tP = [131, 27, 0.9], eP = [96, 36, 0.55], ZS = 6.6;
  function boteNeu() { BOTE = [
    [0, tP[0], tP[1], 10, tP[2]], [0.02, tP[0], tP[1], 10, tP[2]], [0.06, 96, 40, -8, 1], [0.105, F(0.105, H1), 38.8, 5, 0.6],
    [0.256, F(0.256, H1), 38.8, 5, 0.6], [0.272, F(0.272, 54), 44, -16, 1], [0.30, 92, 50, 8, 1], [0.335, 96, 46, 2, 1], [0.364, F(0.364, H2), 54.2, 5, 0.52],
    [0.49, F(0.49, H2), 54.2, 5, 0.52], [0.505, 92, 46, -10, 1], [0.5425, F(0.5425, XB + 214), 66, 12, 0.85], [0.56, 104, 46, -12, 1], [0.60, 118, 34, -6, 1], [0.64, F(0.64, H3), 46.4, 5, 0.56],
    [0.774, F(0.774, H3), 46.4, 5, 0.56], [0.79, 112, 42, -12, 1], [0.835, 100, 46, 6, 1], [0.868, 110.4, 10.4, 10, 0.6], [0.972, 110.4, 10.4, 10, 0.6],
    [0.983, (110.4 + eP[0]) / 2 + 3, Math.min(10.4, eP[1]) - 5, -8, 0.8], [0.994, eP[0], eP[1], 10, eP[2]], [1, eP[0], eP[1], 10, eP[2]]]; }   // vom Zettel hinüber zum Schlusssatz
  boteNeu();
  var RUHE = [[-1, 0.02], [0.105, 0.256], [0.364, 0.49], [0.64, 0.774], [0.868, 0.972], [0.994, 2]], FRACHT = [[0.256, 0.36], [0.49, 0.546], [0.774, 0.972]];
  function sitze(em) {
    var r0 = $('fR').getBoundingClientRect(), ti = $('fTitel'), zl = $('fDh').querySelectorAll('.ml > span'), tw = ti.style.transform, i;
    if (!r0.width || !em) return;
    ti.style.transform = 'none'; for (i = 0; i < zl.length; i++) { zl[i]._m = zl[i].style.transform; zl[i].style.transform = 'none'; }   // Titel und Schlusssatz kurz in Ruhelage messen
    var a = B.querySelector('[data-fsitz="titel"]').getBoundingClientRect(), b = B.querySelector('[data-fsitz="ende"]').getBoundingClientRect();
    var ta = parseFloat(getComputedStyle(ti.querySelector('h2')).fontSize) || 0, ea = parseFloat(getComputedStyle($('fDh')).fontSize) || 0;
    ti.style.transform = tw; for (i = 0; i < zl.length; i++) zl[i].style.transform = zl[i]._m;
    tP = [(a.left - r0.left) / em, (a.top - r0.top) / em, 0.5 * ta / (10 * em)];
    eP = [(b.left - r0.left) / em, (b.top - r0.top) / em, 0.74 * ea / (10 * em)];
    boteNeu();
    /* Hinter den Zeilen des Schlusssatzes und dem Platz des Flügels steht kein Stern: Ein Stern direkt hinter einem Zeilenende sähe aus wie ein zweiter Punkt */
    var zr = [].map.call($('fDh').querySelectorAll('.ml'), function (z) { return z.getBoundingClientRect(); });
    [].forEach.call($('fSt').children, function (c) {
      var r = c.getBoundingClientRect();
      c.style.visibility = zr.some(function (z) { return r.right > z.left && r.left < z.right + ea && r.bottom > z.top && r.top < z.bottom; }) ? 'hidden' : '';
    });
  }
  /* Fußpunkt des Flügels im Bild: [x, y, Neigung, Größe]. Sitzt er auf einem Handy, hängt er fest an dessen Ort in der Welt. */
  function boteP(q) {
    for (var i = 0; i < SITZ.length; i++) if (q >= SITZ[i][0] && q <= SITZ[i][1]) return [SITZ[i][2] - kam(q), SITZ[i][3] + (hoch ? hY : 0), SITZ[i][4], SITZ[i][5]];
    if (hoch) return [spur(BOTEH, q, 1), spur(BOTEH, q, 2) + (q > 0.86 ? zSenk(q) / hU : 0), spur(BOTEH, q, 3), spur(BOTEH, q, 4)];
    return [spur(BOTE, q, 1), spur(BOTE, q, 2), spur(BOTE, q, 3), spur(BOTE, q, 4)];
  }
  function luftP(q) { var d = 1, i; for (i = 0; i < RUHE.length; i++) d = Math.min(d, q < RUHE[i][0] ? RUHE[i][0] - q : q > RUHE[i][1] ? q - RUHE[i][1] : 0); return kl(d / 0.007); }
  var zSenk = function (q) { return ZS * hO * glatt(seg(q, 0.952, 0.966)); };   // am Schluss rückt der Zettel unter die Schlusszeile (px)
  var spAlt = '', fracht = 0;
  var orte = [['fA', XA], ['fB', XB], ['fC', XC], ['fD', XD]];
  var NAMEN = [[-60, 'Rom, kurz vor Sonnenaufgang'], [90, 'Caesars Schlafzimmer'], [180, 'Rom'], [360, 'Taverne zum Lorbeer'], [450, 'Rom'], [630, 'Im Senat'], [720, 'Rom'], [9999, 'Caesars Garten']];

  /* Das echte Hermes-Fenster: sein Stand (wählt → im Gespräch → erledigt) hängt am Scrollstand */
  var buehne = null, frame = B.querySelector('iframe.widget'), wStand = -1;
  var ANRUF = { nummer: '+39 06 5550 1742', name: 'Taverne zum Lorbeer', auftrag: 'Koch für heute Abend buchen, 40 Gäste.', verbundenMs: 2e9 };
  function fenster(z) {
    if (z === wStand || !window.HermesBuehne) return;
    if (!buehne) buehne = new window.HermesBuehne(frame, { scale: 1 });
    if (wStand < 0 || z < wStand) buehne.anruf(z === 0 ? ANRUF : Object.assign({ sofortLive: true, bisherS: 6 }, ANRUF));
    var s = buehne.stand, basis = { call_id: s.call_id, to: s.to, recipient_name: s.recipient_name, objective: s.objective }, jetzt = new Date().toISOString();
    if (z === 1 && wStand === 0) { buehne.stand = Object.assign({ status: 'in_progress', answered_at: jetzt, server_time: jetzt, last_transcript_lines: [] }, basis); buehne.schiebe(buehne.stand); }
    if (z === 2) {
      buehne.stand = Object.assign({ status: 'completed', duration_s: 38 }, basis);
      buehne.ergebnis = Object.assign({ status: 'completed', duration_s: 38, result_summary: 'Der Koch kommt um 18 Uhr und kocht für 40 Gäste.', objective_achieved: 'yes', result_state: 'done_confirmed' }, basis);
      if (wStand >= 0 && z > wStand) buehne.schiebe(buehne.stand);
    }
    wStand = z;
  }


  /* Hochformat: das Gespräch steht als Verlauf über den Köpfen – die neue Blase unten, die ältere rückt nach oben */
  function gespraech(p) {
    var i, j, b, f, v, e, dy, nb;
    for (i = 0; i < HB.length; i++) { b = HB[i]; b.u = 0; b.L = b[2][0][4]; for (j = 0; j < b[2].length; j++) { f = b[2][j]; v = aus(seg(p, f[0], f[1])) * (1 - glatt(seg(p, f[2], f[3]))); if (v > b.u) { b.u = v; b.L = f[4]; } } }
    for (i = 0; i < HB.length; i++) {
      b = HB[i]; e = $(b[0]); nb = b[4] ? HB[i + 1] : null; dy = b.L * hU - (nb ? (nb.h + 1 * hO) * nb.u : 0);
      st(e, 'visibility', b.u > 0.01 ? 'inherit' : 'hidden'); kls(e, 'alt', !!nb && nb[1] === b[1] && nb.u > 0.3);
      st(e, 'transform', 'translateY(' + dy.toFixed(1) + 'px) rotate(' + ((1 - b.u) * (b[1] === 'l' ? -12 : 12)).toFixed(2) + 'deg) scale(' + (0.25 + 0.75 * b.u).toFixed(3) + ')');
      rede(e, p, b[3]);
    }
  }
  /* Den Flügel der Seite gibt es nur auf breiten Fenstern; sonst zeigt der Bote sein eigenes Flügelbild */
  function eigen() { return hoch && !document.documentElement.classList.contains('flug-an'); }
  /* Maße des Hochformats neu nehmen (Start, Drehen, Fenstergröße, Schrift geladen) */
  function mass() {
    var war = hoch; hoch = MQ.matches;
    if (hoch !== war) HB.slice().reverse().forEach(function (b) {   // rückwärts, damit beim Zurückhängen jede Blase ihre Nachbarin wiederfindet
      var e = $(b[0]);
      if (hoch) { e._heim = [e.parentNode, e.nextSibling]; $('fChat').insertBefore(e, $('fChat').firstChild); e.classList.add('h-' + b[1]); }
      else { e._heim[0].insertBefore(e, e._heim[1]); e.classList.remove('h-l', 'h-r', 'alt'); }
    });
    if (!hoch) { if (war) { $('fBote').style.removeProperty('--fr'); alt = {}; p = -1; hKey = ''; } sitze($('fR').getBoundingClientRect().width / 160); return; }
    var R0 = $('fR'), FH = function (q, x) { return x - spur(KAMH, q, 1); }, z = $('fZ');
    hU = parseFloat(getComputedStyle(B).fontSize) || 4; hO = parseFloat(getComputedStyle(z).fontSize) || 10;
    hW = R0.clientWidth / hU; hY = R0.clientHeight / hU - 100;
    hWz = 29 * hO / (27.5 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16));
    KAMH = STOPS.map(function (s) { return [s[0], s[1] - s[2] * hW]; });
    hZx = z.offsetLeft / hU - 2.2; hZy = z.offsetTop / hU + 6.5;
    sitze(hU);
    var mi = 0.55 * hW, ho = hY - 3, eY = eP[1] - ZS * hO / hU;   // boteP rechnet das Absenken des Zettels dazu, der Schlusssatz steht aber fest
    BOTEH = [
      [0.05, hW + 10, hY - 34, 10, 0.85], [0.105, FH(0.105, H1), hY + 38.8, 5, 0.6],
      [0.256, FH(0.256, H1), hY + 38.8, 5, 0.6], [0.276, FH(0.276, H1 + 20), hY + 16, -16, 0.9], [0.30, mi, ho, 8, 0.85], [0.335, mi, ho, 2, 0.85], [0.364, FH(0.364, H2), hY + 54.2, 5, 0.52],
      [0.49, FH(0.49, H2), hY + 54.2, 5, 0.52], [0.506, 0.5 * hW, hY + 14, -10, 0.9], [0.5425, FH(0.5425, XB + 214), hY + 66, 12, 0.85], [0.562, mi, hY + 20, -12, 0.9], [0.60, 0.6 * hW, ho, -6, 0.85], [0.64, FH(0.64, H3), hY + 46.4, 5, 0.56],
      [0.774, FH(0.774, H3), hY + 46.4, 5, 0.56], [0.79, mi, hY + 14, -12, 0.9], [0.835, 0.5 * hW, ho, 6, 0.85], [0.868, hZx, hZy, 10, 0.6], [0.972, hZx, hZy, 10, 0.6],
      [0.983, (hZx + eP[0]) / 2, Math.min(hZy, eY) - 4, -8, 0.8], [0.994, eP[0], eY, 10, eP[2]], [1, eP[0], eY, 10, eP[2]]];
    var hh = ''; HB.forEach(function (b) { b.h = $(b[0]).offsetHeight; hh += b.h + ','; });
    var key = [hU, hO, hW, hY, hZx, hZy, hh, eP.join()].join('|');
    if (key !== hKey) { hKey = key; alt = {}; p = -1; }
  }

  function bild(p) {
    var da = function (el, an) { st(el, 'visibility', an ? 'inherit' : 'hidden'); };
    var nick = function (a, b) { var u = seg(p, a, b); return u > 0 && u < 1 ? Math.sin(u * Math.PI * 3) * -2.2 : 0; };   // wer spricht, nickt
    var c = kam(p), i;

    /* Kamera und Tiefe: ferne Schichten ziehen langsamer */
    st($('fW'), 'transform', 'translateX(' + (-c).toFixed(3) + 'em)');
    st($('fL0'), 'transform', 'translateX(' + (-c * 0.2).toFixed(3) + 'em)'); st($('fL1'), 'transform', 'translateX(' + (-c * 0.45).toFixed(3) + 'em)');
    for (i = 0; i < 4; i++) da($(orte[i][0]), Math.abs(c - orte[i][1]) < 310);

    /* Himmel und Tageslauf: Morgenrot → Tag → Abendrot → Nacht; die Sonne zieht ihren Bogen, dann geht der Mond auf */
    st($('fH2'), 'opacity', (seg(p, 0.1, 0.3) * (1 - seg(p, 0.72, 0.8))).toFixed(3)); st($('fH3'), 'opacity', seg(p, 0.7, 0.79).toFixed(3)); st($('fH4'), 'opacity', seg(p, 0.8, 0.875).toFixed(3));
    st($('fL0'), 'color', farbe(FERN, p)); st($('fL1'), 'color', farbe(NAH, p));
    var t = seg(p, 0, 0.84), m = aus(seg(p, 0.83, 0.93));
    if (hoch) {   // die Sonne steigt links über den Dächern auf und geht rechts hinter ihnen unter; der Mond steht oben rechts
      st($('fSo'), 'transform', 'translate(' + (9.4 + (hW - 18.8) * glatt(seg(t, 0.5, 1))).toFixed(2) + 'em,' + (hY + 6 - Math.sin(Math.PI * (0.08 + 0.92 * t)) * 50).toFixed(2) + 'em)');
      st($('fMo'), 'transform', 'translate(' + (hW - 10).toFixed(2) + 'em,' + (hY + 12 - (hY + 12 - 5 * hO / hU) * m).toFixed(2) + 'em) rotate(-24deg)');
    } else {
      st($('fSo'), 'transform', 'translate(' + (98 + 40 * t).toFixed(2) + 'em,' + (84 - Math.sin(Math.PI * (0.1 + 0.9 * t)) * 66).toFixed(2) + 'em)');
      st($('fMo'), 'transform', 'translate(90em,' + (70 - 50 * m).toFixed(2) + 'em) rotate(-24deg)');
    }
    da($('fSo'), p < 0.86); da($('fMo'), p > 0.83);
    st($('fSt'), 'opacity', seg(p, 0.82, 0.9).toFixed(3));

    /* Titel zieht mit der Welt hinaus; die Uhr läuft mit */
    if (hoch) { st($('fTitel'), 'transform', 'translateX(' + (-(c - KAMH[0][1]) * hU).toFixed(1) + 'px)'); da($('fTitel'), c - KAMH[0][1] < hW + 20); }
    else { st($('fTitel'), 'transform', 'translateX(' + (-(c + 170)).toFixed(2) + 'em)'); da($('fTitel'), c < 0); }
    st($('fHinweis'), 'opacity', p < 0.006 ? '.7' : '0');
    var h = spur(UHR, p, 1), min = Math.round(h * 12) * 5; text($('fUz'), ('0' + Math.floor(min / 60)).slice(-2) + ':' + ('0' + min % 60).slice(-2));
    var cm = hoch ? c + hW / 2 - 80 : c; for (i = 0; NAMEN[i][0] < cm; i++); text($('fUo'), NAMEN[i][1]);
    st($('fUhr'), 'transform', 'translateY(' + (-(1 - aus(seg(p, 0.04, 0.075))) * 22).toFixed(2) + 'em) rotate(-1deg)');

    /* 1 · Morgen: das Handy weckt Caesar mit dem Tagesplan; aus «Kleopatra kommt» wird der Auftrag. Das Gespräch läuft von oben nach unten: was neu gesagt wird, steht unten. */
    var wach = glatt(seg(p, 0.128, 0.146)) * (1 - glatt(seg(p, 0.264, 0.278)));
    st($('fAc'), 'transform', 'translate(' + (6 * (1 - wach)).toFixed(2) + 'em,' + (3 * (1 - wach)).toFixed(2) + 'em) rotate(' + (50 * (1 - wach) + nick(0.194, 0.21)).toFixed(2) + 'deg)');
    da($('fAz'), p < 0.128 || p > 0.278);
    kls($('fAh'), 'plan', p >= 0.112); kls($('fAh'), 'weckt', p >= 0.112 && p < 0.146);
    kls($('fAk3'), 'da', p >= 0.216); text($('fAk3t'), p < 0.256 ? 'wird erledigt' : 'Hermes ruft an&nbsp;…');
    schieb($('fAk'), p, 0.118, 0.136, 0.236, 0.248);
    if (hoch) gespraech(p); else {
    falte($('fAb1'), p, 0.148, 0.162, 0.216, 0.224); rede($('fAb1'), p, [[0.154, 0.188]]);
    falte($('fAb2'), p, 0.192, 0.206, 0.258, 0.264, -28 * glatt(seg(p, 0.218, 0.23))); rede($('fAb2'), p, [[0.198, 0.214]]);
    falte($('fAb3'), p, 0.228, 0.24, 0.258, 0.264); rede($('fAb3'), p, [[0.233, 0.252]]); }

    /* 2 · Taverne: der Flügel setzt sich auf das Handy des Kochs; im Hermes-Fenster sieht man denselben Anruf */
    schieb($('fBh'), p, 0.348, 0.366, 0.49, 0.502); schieb($('fWk'), p, 0.512, 0.528, 0.558, 0.57);
    /* Hochformat: das Fenster zeigt das Wählen; sobald abgenommen ist, macht es dem Gespräch Platz */
    var w = hoch ? aus(seg(p, 0.344, 0.366)) * (1 - glatt(seg(p, 0.399, 0.412))) : aus(seg(p, 0.352, 0.376)) * (1 - glatt(seg(p, 0.488, 0.502))); da($('fBw'), w > 0.002); st($('fBw'), 'transform', 'translateX(' + (-(1 - w) * (hoch ? hW + 10 : 70)).toFixed(2) + 'em) rotate(' + ((1 - w) * -4).toFixed(2) + 'deg)');
    if (p > 0.3 && p < 0.56) fenster(p < 0.397 ? 0 : p < 0.478 ? 1 : 2);
    anruf($('fBp'), p, 0.366, 0.39, 0.397, 0.478);
    if (!hoch) { falte($('fBb1'), p, 0.402, 0.416, 0.482, 0.488); rede($('fBb1'), p, [[0.408, 0.438]]);
    falte($('fBb2'), p, 0.442, 0.454, 0.482, 0.488); rede($('fBb2'), p, [[0.446, 0.456], [0.462, 0.476]]); }
    st($('fBc'), 'transform', 'rotate(' + (nick(0.442, 0.456) + nick(0.462, 0.476)).toFixed(2) + 'deg)');

    /* 3 · Senat: Caesar redet, sein Handy klingelt, alle schauen hin – Hermes nimmt ab, die Rede geht weiter */
    var hoert = glatt(seg(p, 0.642, 0.66)) * (1 - glatt(seg(p, 0.684, 0.702)));
    sen.forEach(function (e, j) { st(e, 'transform', 'rotate(' + ((j > 1 ? -1 : 1) * (j % 2 ? 9 : 6) * hoert).toFixed(2) + 'deg)'); });
    if (!hoch) { falte($('fCb1'), p, 0.598, 0.612, 0.772, 0.778); rede($('fCb1'), p, [[0.602, 0.618], [0.644, 0.652], [0.69, 0.702]]); }
    st($('fCc'), 'transform', 'rotate(' + (nick(0.598, 0.614) + nick(0.688, 0.704)).toFixed(2) + 'deg)');
    kls($('fCh'), 'klingelt', p >= 0.644 && p < 0.686); kls($('fCh'), 'verbunden', p >= 0.686 && p < 0.772); kls($('fCh'), 'hermes', p >= 0.686);
    schieb($('fCk'), p, 0.688, 0.706, 0.768, 0.78);
    if (!hoch) { falte($('fCb2'), p, 0.7, 0.712, 0.766, 0.772); rede($('fCb2'), p, [[0.704, 0.722]]);
    falte($('fCb3'), p, 0.726, 0.738, 0.766, 0.772); rede($('fCb3'), p, [[0.731, 0.756]]); }

    /* 4 · Abend: das Fest steht */
    st($('fDk'), 'transform', 'rotate(' + (nick(0.887, 0.899) + nick(0.921, 0.933)).toFixed(2) + 'deg)'); st($('fDc'), 'transform', 'rotate(' + (nick(0.902, 0.912) + nick(0.936, 0.946)).toFixed(2) + 'deg)');
    if (!hoch) {
      falte($('fDb1'), p, 0.886, 0.896, 0.914, 0.919); rede($('fDb1'), p, [[0.888, 0.898]]); falte($('fDb2'), p, 0.9, 0.91, 0.914, 0.919); rede($('fDb2'), p, [[0.902, 0.909]]);
      falte($('fDb3'), p, 0.92, 0.93, 0.948, 0.954); rede($('fDb3'), p, [[0.922, 0.932]]); falte($('fDb4'), p, 0.934, 0.944, 0.948, 0.954); rede($('fDb4'), p, [[0.936, 0.944]]);
    }
    maske($('fDh'), p, 0.957, 0.984); st($('fUhr'), 'opacity', p > 0.955 ? '0' : '1');

    /* Der Bote. Der Flügel selbst ist der Flügel der ganzen Seite (fluegel.js fragt hier seinen Ort ab); dieser Abschnitt gibt ihm
       die Goldmünze und die versiegelte Rolle mit, solange er einen Auftrag trägt, und zeichnet seine Spur durch die Stadt. */
    var ab = 0, d = ''; fracht = 0;
    FRACHT.forEach(function (f) { var u = aus(seg(p, f[0], f[0] + 0.012)) * (1 - glatt(seg(p, f[1] - 0.008, f[1]))); if (u > fracht) { fracht = u; ab = f[0]; } });
    if (!eigen()) da($('fBote'), fracht > 0.01); kls($('fBote'), 'leer', p > 0.868);
    /* Statt einer Spur: das rote Siegelband der Rolle weht hinter dem Flügel her, breit an der Rolle, spitz am Ende */
    if (fracht > 0.01 && p < 0.868) {
      var pts = [], bL = '', bR = '';
      var lang = 0; for (i = 0; i <= 140 && lang < 30; i++) { var q = p - i * 0.0005; if (q < ab) break; var bq = boteP(q), pk = [bq[0] + kam(q) - c, bq[1] - 1.2 * bq[3]], pv = pts[pts.length - 1]; if (pv) { var dl = Math.hypot(pk[0] - pv[0], pk[1] - pv[1]); if (dl < 0.9) continue; lang += dl; } pts.push(pk); }
      var mx = pts.length - 1;
      if (mx > 1) {
        for (i = 0; i <= mx; i++) {
          var pa0 = pts[Math.max(0, i - 1)], pb0 = pts[Math.min(mx, i + 1)], ddx = pb0[0] - pa0[0], ddy = pb0[1] - pa0[1], ll = Math.hypot(ddx, ddy) || 1, nx = -ddy / ll, ny = ddx / ll;
          var uu = i / mx, halb = 1.3 * fracht * (1 - uu * 0.8), wv = Math.sin(i * 0.42 - p * 900) * 2.2 * uu, bx = pts[i][0] + nx * wv, by = pts[i][1] + ny * wv;
          bL += (i ? 'L' : 'M') + (bx + nx * halb).toFixed(1) + ',' + (by + ny * halb).toFixed(1); bR = 'L' + (bx - nx * halb).toFixed(1) + ',' + (by - ny * halb).toFixed(1) + bR;
        }
        d = bL + bR + 'Z';
      }
    }
    if (d !== spAlt) { spAlt = d; $('fSp').setAttribute('d', d); }

    /* Der Zettel: ab dem Auftrag hängt er oben rechts und hakt sich durch den Tag ab */
    var zu = aus(seg(p, 0.24, 0.256));
    da($('fZ'), zu > 0.002); st($('fZ'), 'transform', 'translateY(' + (-(1 - zu) * 40 + (hoch ? zSenk(p) / hO : 0)).toFixed(2) + 'em) rotate(' + (1.2 + (1 - zu) * 5).toFixed(2) + 'deg)');
    var zeile = function (nr, a, b) { kls($('fZ' + nr), 'lf', p >= a && p < b); kls($('fZ' + nr), 'ok', p >= b); text($('fZ' + nr + 'e'), p >= b ? FLI + 'per Anruf' : p >= a ? FLI + 'ruft an&nbsp;…' : ''); };
    zeile(1, 0.364, 0.478); zeile(2, 0.505, 0.546); zeile(3, 0.731, 0.764); kls($('fZ3'), 'da', p >= 0.722);
    text($('fZs'), p >= 0.862 ? 'alles erledigt' : p >= 0.764 ? '19 Uhr · 52 Gäste' : '19 Uhr · 40 Gäste');
  }

  var pZiel = 0, p = -1, zuletzt = 0, ruhig = matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* Überspringen: ein kleiner Anhänger unten rechts. Er zeigt in die Richtung, in die man gerade scrollt, und springt dorthin aus dem Abschnitt hinaus. */
  var skip = $('fSkip'), altY = scrollY, rauf = false;
  skip.addEventListener('click', function () {
    var oben = sec.getBoundingClientRect().top + scrollY;
    scrollTo({ top: rauf ? Math.max(0, oben - innerHeight) : oben + sec.offsetHeight, behavior: 'instant' });
  });
  function lies() {
    if (Math.abs(scrollY - altY) > 4) { rauf = scrollY < altY; altY = scrollY; skip.classList.toggle('rauf', rauf); }
    B.style.setProperty('--wz', (hoch ? hWz : Math.min(innerHeight / 100, innerWidth / 160) * 44 / 440).toFixed(4));   // Hermes-Fenster wächst mit dem Bild
    var r = sec.getBoundingClientRect(); pZiel = kl(-r.top / (r.height - innerHeight)); document.documentElement.classList.toggle('fahrt-an', r.top < innerHeight * 0.5 && r.bottom > innerHeight * 0.5); B.classList.toggle('ruht', r.bottom < 0 || r.top > innerHeight);
  }
  /* Ein Schritt je Bild. fluegel.js ruft ihn über window.HermesFahrt mit auf, damit Flügel und Münze im selben Bild stehen. */
  var R = null, em = 1, letzt = -1, stage = document.getElementById('fR');
  var ov = { g: 0, x: 0, y: 0, w: 0, rot: 0, luft: 0, nach: function (x, y, rot, w) {
    if (fracht <= 0.01) return;
    if (ov.g < 0.999) { x = ov.x; y = ov.y; rot = ov.rot; w = ov.w; }   // am Rand des Abschnitts bleibt die Münze, wo sie hingehört
    st($('fBote'), 'transform', 'translate(' + ((x - R.left) / em).toFixed(2) + 'em,' + ((y - R.top) / em).toFixed(2) + 'em) rotate(' + rot.toFixed(1) + 'deg) scale(' + (w / (10 * em) * fracht).toFixed(3) + ')');
  } };
  function schritt(now) {
    if (now === letzt) return; letzt = now;
    var r = sec.getBoundingClientRect(), h = innerHeight; if (r.bottom < -50 || r.top > h + 50) { zuletzt = now; ov.g = 0; return; }
    var dt = Math.min(0.05, (now - zuletzt) / 1000); zuletzt = now;
    var neu = p < 0 || ruhig ? pZiel : p + (pZiel - p) * (1 - Math.exp(-dt * 9));   // gleitet dem Scrollstand kurz nach
    if (Math.abs(neu - pZiel) < 0.0001) neu = pZiel;
    if (neu !== p) { p = neu; bild(p); skip.classList.toggle('da', p > 0.004 && p < 0.992); }
    R = stage.getBoundingClientRect(); em = hoch ? hU : R.width / 160;
    var b = boteP(p); ov.x = R.left + b[0] * em; ov.y = R.top + b[1] * em; ov.w = 10 * em * b[3]; ov.rot = b[2]; ov.luft = luftP(p);
    ov.g = kl(1 - r.top / (0.5 * h)) * kl((r.bottom - 0.45 * h) / (0.55 * h));
    if (eigen()) {   // Hochformat ohne Seiten-Flügel: der Flügel sitzt sichtbar auf den Handys, Münze und Rolle kommen nur mit einem Auftrag dazu
      var sicht = seg(p, 0.055, 0.08), bo = $('fBote');
      st(bo, 'visibility', sicht > 0.01 ? 'inherit' : 'hidden');
      st(bo, 'transform', 'translate(' + b[0].toFixed(2) + 'em,' + b[1].toFixed(2) + 'em) rotate(' + b[2].toFixed(1) + 'deg) scale(' + (b[3] * sicht).toFixed(3) + ')');
      var fr = fracht.toFixed(2); if (alt.fr !== fr) { alt.fr = fr; bo.style.setProperty('--fr', fr); }
    } else if (!document.documentElement.classList.contains('flug-an')) ov.nach(ov.x, ov.y, ov.rot, ov.w);
  }
  window.HermesFahrt = function (now) { schritt(now); return ov; };
  function schleife(now) { requestAnimationFrame(schleife); schritt(now); }
  var neuMass = function () { mass(); lies(); };
  addEventListener('scroll', lies, { passive: true }); addEventListener('resize', neuMass); mass(); lies(); requestAnimationFrame(schleife);
  if (MQ.addEventListener) MQ.addEventListener('change', neuMass);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(neuMass);
})();
