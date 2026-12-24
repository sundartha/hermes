/* Abschnitt 2 der Handy-Seite: Ein Tag im Leben von Julius Caesar.
   Eine durchgehende Fahrt seitwärts durch Rom, die am Scrollstand hängt (vor und zurück): Schlafzimmer → Taverne → Senat → Gastmahl.
   Morgens sagt Caesar einen Satz, abends steht das Fest. Dazwischen trägt der Hermes-Flügel jeden Anruf durch die Stadt.
   Der Himmel läuft von Morgenrot bis Nacht, die Uhr läuft mit.

   Zeichnungen, Figuren und Ablauf stammen von der Desktop-Seite (fahrt.js, Fassung 30). Fürs Handy gilt:
   - Die Bühne steht fest, solange der Abschnitt durchläuft. Das macht fahrt.css mit einer Animation, die am Scrollstand hängt;
     dieses Skript liefert nur zwei Maße dafür (--pa: ab wo, --pl: wie lange).
   - Es gibt kein Einrasten. Die Liste STUECKE sagt, wie viel Scrollweg jedes Stück der Geschichte bekommt.
   - Eine Sprechblase steht sofort ganz da. Im Bild stehen höchstens zwei Blasen zugleich, die neuere unten.
   - Der Flügel der Seite (fluegel.js) landet auf dem Titel; ab dort fliegt der Flügel dieser Bühne weiter.
   Maße: 1em der Welt = ein Hundertstel ihrer Höhe, ein Ort ist 160 × 100 groß. */
(function () {
  var sec = document.getElementById('tag'), B = document.getElementById('fa');
  if (!sec || !B) return;
  var BILD = window.HermesBild;   // bilder.js: jedes Bild liegt einmal vor
  var FL = BILD('fluegel');
  var SO = BILD('socrates'), MA = BILD('marcus'), NA = BILD('napoleon'), AL = BILD('alexander'), AP = BILD('aphrodite'), CA = BILD('caesar'), KL = BILD('cleopatra');
  var kl = function (x) { return Math.max(0, Math.min(1, x)); };
  var seg = function (p, a, b) { return kl((p - a) / (b - a)); };
  var aus = function (u) { return 1 - Math.pow(1 - u, 4); };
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
  var LOGOS = document.querySelector('.vb-logos'), KIS = '<span class="f-kis">' + (LOGOS ? LOGOS.innerHTML : '') + '</span>';   // die vier Logos stehen schon im Knopf des Startbildschirms
  var claude = KIS + 'Dein Assistent', hermes = '<span class="lk f-fl"><img src="' + FL + '" alt=""></span>Hermes';
  var kleo = '<span class="lk f-kopfbild"><img src="' + KL + '" alt=""></span>Kleopatra';
  /* Sprechblase: die Spitze sitzt an der Seite und zeigt zum Sprecher (l = nach links unten, r = nach rechts unten) */
  /* Hat eine Blase mehrere Fassungen ihres Textes, liegen sie übereinander, damit die Blase ihre Größe behält */
  var blase = function (id, x, y, w, sp, k, wer, text) { return '<div class="f-bl sp-' + sp + (k ? ' ' + k : '') + '" id="' + id + '"><b>' + wer + '</b><div class="f-tx">' + [].concat(text).map(function (t) { return '<p>' + t + '</p>'; }).join('') + '</div></div>'; };
  var stand = function (id) { return '<em id="' + id + '"></em>'; }, FLI = '<img src="' + FL + '" alt="">';
  var HUT = '<svg class="f-hut" viewBox="0 0 200 170" aria-hidden="true"><path d="M44,150 V96 C8,92 2,40 44,36 C52,2 104,-4 118,26 C150,6 196,34 176,76 C190,88 180,104 160,100 V150Z" fill="#fbf7ee"/><path d="M44,150 V118 H160 V150Z" fill="#e9dfcd"/><path d="M78,112 V58 M104,112 V48 M130,112 V62" stroke="#d9ccb4" stroke-width="5" fill="none" stroke-linecap="round"/></svg>';

  /* ── Zeichenhilfen. Alles ist «ausgeschnittenes Papier»: klare Flächen, harter Schatten, Rasterpunkte als Schattierung ── */
  var GOLD = '#d2ab6a', GOLD2 = '#b08a4f', CREME = '#fbf5ea', SAND = '#e6d6b8', TINTE = '#1e1b17', HOLZ = '#6e3a2b';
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
    r(-420, 90, 1480, 70, 'url(#fBo)') + r(-420, 90, 1480, 70, 'url(#fMos)') + r(-420, 90, 1480, 0.9, 'rgba(60,30,20,.28)');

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
  /* Hochformat: die Wand jedes Raums reicht bis an den oberen Bildrand, die Dachkante sitzt dort (Höhe --hy setzt mass) */
  var ober = function (a, b) { var w = b - a + 12; return '<div class="f-ober" style="left:' + (a - 6) + 'em;width:' + w + 'em"><svg viewBox="' + (a - 6) + ' 0 ' + w + ' 11" aria-hidden="true">' + dach(a, b) + '</svg></div>'; };
  var zimmerHinten =
    r(-18, -130, 4, 220, '#d6b48c') + r(174, -130, 4, 220, '#d6b48c') +
    pa('M-14,-130H174V62H-14Z M100,62V34a19,19 0 0 1 38,0V62Z', '#f1d9b8', ' fill-rule="evenodd"') + pa('M-14,-130H104L8,62H-14Z', 'url(#fPu)', ' opacity=".5"') +
    r(-14, 62, 188, 28, '#a04a37') + r(-14, 62, 188, 0.8, GOLD) + r(-14, 64.4, 188, 3.6, 'url(#fMae)') + r(-14, 86.4, 188, 3.6, '#8a3d2d') +
    /* Fenster mit Sims und Vorhängen */
    '<g transform="translate(54,0)">' + li('M44.4,62V34a20.6,20.6 0 0 1 41.2,0V62', CREME, 2.6) + S(r(41, 60, 48, 2.8, CREME, 0.7)) +
    S(pa('M39,15C46,30 39,46 45.4,60H38C35.4,46 37,28 36.4,15Z', '#7b2a3c') + pa('M91,15C84,30 91,46 84.6,60H92C94.6,46 93,28 93.6,15Z', '#7b2a3c')) +
    li('M39.6,19C43,32 39,46 42,58M90.4,19C87,32 91,46 88,58', 'rgba(255,220,190,.28)', 0.5) +
    r(33, 13.4, 64, 1.3, GOLD, 0.6) + ci(33, 14, 1.5, GOLD) + ci(97, 14, 1.5, GOLD) + '</g>' +
    /* Bord mit kleiner Caesar-Büste, Schriftrollen, Öllampe */
    S(r(3, 31, 30, 1.5, HOLZ) + pa('M6,32.5v4l3,-4ZM30,32.5v4l-3,-4Z', HOLZ)) +
    pa('M8.4,31v-2.2h1.2v-1.6q-2,-1 -2,-3.4a3.1,3.1 0 0 1 6.2,0q0,2.4 -2,3.4v1.6h1.2V31Z', CREME) + li('M8.2,23.2q2.6,-1.6 5.2,0', GOLD2, 0.7) +
    r(17, 28.2, 8, 2.8, '#efe2c6', 1.4) + ci(17, 29.6, 1.7, GOLD) + ci(25, 29.6, 1.7, GOLD) + r(18.4, 25.6, 7, 2.6, '#e6d6b8', 1.3) + ci(18.4, 26.9, 1.5, GOLD2) +
    pa('M26.6,31q0,-2.2 2.6,-2.2h1.8l1.6,-1v1.6q0,1.6 -1.8,1.6Z', GOLD) +
    /* Boden */
    r(-18, 90, 196, 70, SAND) + r(-18, 90, 196, 70, 'url(#fMos)') + r(-18, 90, 196, 0.9, 'rgba(90,50,30,.3)') +
    /* Sandalen */
    pa('M60,96.6h8.4q1.2,0 1.2,1v.6H60Z', HOLZ) + li('M62,96.6q1,-3 2.6,0M65,96.6q1,-2.6 2.4,0', HOLZ, 0.45) +
    /* Bett hinten */
    S(r(150, 35, 8, 60, '#6e3a2b', 3) + ci(154, 34, 4.6, '#6e3a2b')) + ci(154, 34, 2.2, GOLD) + r(151.6, 44, 4.8, 0.6, GOLD) + r(151.6, 46.4, 4.8, 0.6, GOLD) +
    r(84, 80, 70, 10, '#f5e9d4', 3) + S('<rect x="123" y="60" width="29" height="18" rx="8" fill="#fffaf0" transform="rotate(-14 138 69)"/>') + ci(151.4, 62.4, 1.1, GOLD) +
    /* Nachttisch: Säulenstumpf */
    '<g transform="translate(41,0)">' + S(r(9, 84, 33, 3.2, CREME, 0.8) + r(12.5, 87.2, 26, 14, '#efe4d0')) + li('M17,89V101M21.5,89V101M26,89V101M30.5,89V101M35,89V101', '#dccdb2', 0.9) + r(30, 87.2, 8.5, 14, 'url(#fPu)') + '</g>';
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
    S(r(-18, -130, 196, 220, '#8f4630')) + r(-14, -130, 188, 220, '#b65f3f') + r(-14, -130, 188, 220, 'url(#fRau)', 0, ' opacity=".5"') + r(100, -130, 74, 202, 'url(#fPu)', 0, ' opacity=".6"') +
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
    r(-18, 90, 80, 70, '#7a3a28') + r(-18, 90, 80, 70, 'url(#fMos)');
  var kuecheVorn =
    S(r(63, 83, 113, 20, '#5a2a1c') + r(61, 80, 117, 3.6, '#f0e6d4', 1)) + tresenSteine + r(63, 83.6, 113, 1.2, 'rgba(0,0,0,.25)') +
    /* auf dem Tresen: Brett mit Fisch und Messer, Brot, Oliven */
    S(r(88, 78.6, 20, 1.5, '#c9a777', 0.6)) + pa('M91,78.4q4,-3.6 9,0q-5,3 -9,0Zm9,0l2.6,-1.8v3.4Z', '#8fa9ab') + ci(93.2, 78, 0.35, TINTE) + pa('M102,77.4l6,.5l-.2,.9l-5.8,-.4Z', '#e9e4da') + r(107.6, 77.6, 3.2, 1, '#3a2622', 0.4) +
    S(pa('M113,80q0,-5 5.4,-5q5.4,0 5.4,5Z', '#c98f4e')) + li('M115.6,77.2l1,1.4M118.2,76.4l1,1.6M120.8,77l.8,1.4', '#a56e33', 0.4) +
    pa('M127,77h8q-.4,3 -4,3q-3.6,0 -4,-3Z', '#efe4d0') + ci(129.4, 76.6, 0.9, '#3d5a4c') + ci(131.4, 76.4, 0.9, '#2b2b20') + ci(133, 76.7, 0.8, '#3d5a4c');
  /* draußen: das Wirtshausschild, dann der Weinstand */
  var schild = li('M250,24h-12', '#3a2622', 0.9) + li('M247,24v4M241,24v4', '#3a2622', 0.4) + S(r(236, 28, 16, 10, '#f3e7d2', 1)) +
    li('M241,37q3,-4.5 6,0', '#4f6e58', 0.7) + li('M241.6,36.1l-.75,-1.05M242.95,35.05l-.45,-1.2M245.05,35.05l.45,-1.2M246.4,36.1l.75,-1.05', '#4f6e58', 0.5) + '<text x="244" y="31.6" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="2.3" letter-spacing=".3" fill="#6e3a2b">TABERNA</text>';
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
    var s = S(r(-18, -130, 196, 220, '#2e0f17')) + S(saeule(-29, 21.4, 91, 6.4, '#efe4d0', '#d6c8ad') + saeule(183, 21.4, 91, 6.4, '#cdbfa6', '#b3a58c')) + r(-14, -130, 188, 220, '#4d1d28') + r(-14, -130, 188, 220, 'url(#fRau)', 0, ' opacity=".22"'), x;
    /* Lichtbahnen aus den Oberfenstern */
    s += pa('M30,10h16L18,90H-6Z', 'rgba(255,214,170,.07)') + pa('M84,10h18L74,90H48Z', 'rgba(255,214,170,.07)') + pa('M140,10h16L130,90H106Z', 'rgba(255,214,170,.07)');
    /* Gebälk mit Inschrift, dunkle Säulen dahinter */
    for (x = -8; x < 170; x += 24) s += saeule(x, 21.4, 80, 6.4, '#632836', '#501e2b');
    s += r(-14, 10, 188, 8.6, '#6b2c3b') + r(-14, 18.2, 188, 0.7, GOLD2) + r(-14, 10, 188, 0.8, 'rgba(255,225,200,.2)') +
      '<text id="fIns" x="80" y="16.2" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="4.2" letter-spacing="1.5" fill="' + GOLD + '" opacity=".85">SENATVS · POPVLVSQVE · ROMANVS</text>';
    /* Standarte mit Adler */
    s += r(124.4, 24, 0.9, 50, GOLD2) + S(r(118, 30, 13.6, 17, '#7b2a3c') + pa('M118,47h13.6l-3.4,3l-3.4,-3l-3.4,3Z', '#7b2a3c')) + r(118, 30, 13.6, 1, GOLD) +
      '<text x="124.8" y="40.6" text-anchor="middle" font-family="Instrument Serif,Georgia,serif" font-size="3.6" letter-spacing=".3" fill="' + GOLD + '">SPQR</text>' +
      pa('M124.8,22.4c-2.6,-3.4 -6,-3 -8.4,-1c2.6,.4 3.6,1.6 4.6,3.4h7.6c1,-1.8 2,-3 4.6,-3.4c-2.4,-2 -5.8,-2.4 -8.4,1Z', GOLD) + ci(124.8, 21.4, 1.2, GOLD);
    s += raenge(0) + raenge(1);
    s += r(-18, 91, 196, 69, '#e9dcc3') + r(-18, 91, 196, 69, 'url(#fMos)') + r(-18, 91, 196, 0.9, 'rgba(60,20,20,.35)');
    return s;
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
    '<g transform="translate(0,6)">' + S(r(-40, 80, 240, 44, '#efe7d8'), 0, -0.9) + r(-40, 84.4, 240, 3.6, 'url(#fMae)') + r(-40, 83.6, 240, 0.5, GOLD) + r(-40, 88.4, 240, 0.5, GOLD) +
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
    ort('fA', XA, '', svg('', vorVilla + strasse1 + schild + zimmerHinten) + ober(-18, 178) +
      fig('fAc', CA, 112, 96, 64, 1, 'f-bew') + '<span class="f-zzz f-zg" id="fAz"><b>z</b><b>z</b><b>Z</b></span>' + svg('f-vorn', zimmerVorn) +
      '<div class="f-karte" id="fAh"><div class="fk"><i class="f-nadel"></i><p class="fk-k">' + KIS + 'Dein Tag</p>' +
      '<p class="fk-z"><em>14&nbsp;Uhr</em><b>Rede im Senat</b></p><p class="fk-z"><em>Heute Abend</em><b>Kleopatra</b></p>' +
      '<p class="fk-z fk-gold" id="fAk3"><em>Gastmahl, 40&nbsp;Gäste</em><b>Koch buchen</b><b>Wein bestellen</b><span id="fAk3t">wird erledigt</span></p></div></div>' +
      blase('fAb1', 42, 25, 45, 'l', 'f-dk f-kl', claude, 'Guten Morgen, Caesar. Um 14&nbsp;Uhr sprichst du im Senat. Und heute Abend kommt Kleopatra.') +
      blase('fAb2', 43, 53, 42, 'r', 'f-kl', 'Caesar', 'Heute schon?! Dann gebe ich ein Gastmahl. 40&nbsp;Gäste.') +
      blase('fAb3', 42, 47, 45, 'l', 'f-dk f-kl', claude, 'Ich kümmere mich: Koch, Wein, alles. Du musst nur in den Senat.')) +

    /* 2 · Taverne */
    ort('fB', XB, 'f-dunkel', svg('', '<g transform="translate(-8,0)">' + weinstand + '</g>' + kuecheHinten) + ober(-18, 178) +
      fig('fBc', MA, 122, 107, 70, 1, 'f-koch f-bew', HUT) + svg('f-vorn', kuecheVorn) +
      handy('fBp', 63, 29.7, 50.3, { uhr: '10:30', datum: 'Sonntag, 14. März', name: 'Hermes', unter: 'für Julius Caesar', bild: '<img src="' + FL + '" alt="">', ton: '#6b5326' }) +
      blase('fBb1', 63, 22, 46, 'l', 'f-dk f-kl', hermes, 'Guten Tag, hier ist Hermes. Ich rufe für Julius Caesar an. Kochen Sie heute Abend für 40&nbsp;Gäste?') +
      blase('fBb2', 75, 46, 32, 'r', 'f-kl', 'Der Koch', ['40&nbsp;Gäste? Heute Abend?', 'Für Caesar: ja.<br>Um 18&nbsp;Uhr bin ich&nbsp;da.'])) +

    /* 3 · Senat */
    ort('fC', XC, 'f-dunkel', svg('', strasse3 + senatHinten) + ober(-18, 178) +
      fig('', MA, 13, 88, 36, 0, 'f-sil') + fig('', AP, 31, 88, 36, 0, 'f-sil') + fig('', SO, 133, 88, 36, 1, 'f-sil') + fig('', AL, 151, 88, 36, 1, 'f-sil') + '<span class="f-zzz f-zk" style="left:9.6em;top:15.4em">z<i>z</i><em>z</em></span>' +
      fig('', SO, 2, 108, 44, 0, 'f-sen f-bew') + fig('', NA, 23, 108, 44, 0, 'f-sen f-bew') + fig('', AL, 140, 108, 44, 1, 'f-sen f-bew') + fig('', AP, 160, 108, 44, 1, 'f-sen f-bew') +
      svg('', pult) + fig('fCc', CA, 74, 86, 66, 1, 'f-bew') +
      handy('fCh', 102.4, 38.3, 43.3, { uhr: '14:20', datum: 'Sonntag, 14. März', name: 'Kleopatra', unter: 'Alexandria', live: '<img src="' + FL + '" alt="">Hermes spricht für dich', bild: '<img src="' + KL + '" alt="">', rund: 1, ton: '#1f5a5c' }) +
      blase('fCb1', 13, 31, 40, 'r', '', 'Caesar', ['Senatoren! Gallien ist erobert&nbsp;…', 'Senatoren! Gallien ist&nbsp;… äh&nbsp;…', '…&nbsp;und Rom ist größer denn&nbsp;je!']) +
      blase('fCb2', 122, 35, 36, 'l', 'f-kl f-eng', kleo, 'Julius? Ich bringe heute Abend 12&nbsp;Gäste mehr mit.') +
      blase('fCb3', 122, 55, 36, 'l', 'f-dk f-kl f-eng', hermes, 'Hier ist Hermes. Caesar spricht gerade im Senat. Ich gebe es dem Koch weiter.')) +

    /* 4 · Gastmahl */
    ort('fD', XD, 'f-dunkel f-kerzen', svg('', gartenHinten) +
      fig('', NA, 21, 92, 38, 0, 'f-sil') + fig('', AL, 62, 92, 38, 0, 'f-sil') + fig('', MA, 100, 92, 38, 1, 'f-sil') + fig('', SO, 122, 92, 38, 1, 'f-sil') + fig('', AP, 143, 92, 38, 1, 'f-sil') +
      fig('', MA, 6, 100, 48, 0, 'f-koch', HUT) + fig('', SO, 27, 100, 48, 0, '') + fig('', AP, 154, 100, 48, 1, '') + fig('', AL, 134, 100, 48, 1, '') + fig('', NA, 114, 100, 48, 1, '') +
      fig('fDk', KL, 47, 100, 50, 0, 'f-bew') + fig('fDc', CA, 88, 106, 62, 1, 'f-bew') + svg('f-vorn', tafel) +
      blase('fDb1', 12, 30, 38, 'r', 'f-kl', kleo, 'Wer hat das alles organisiert?') +
      blase('fDb2', 76, 35, 33, 'l', 'f-kl', 'Caesar', 'Mein Assistent.') +
      blase('fDb3', 12, 30, 38, 'r', 'f-kl', kleo, 'Der kann telefonieren?') +
      blase('fDb4', 76, 35, 33, 'l', 'f-kl', 'Caesar', 'Seit er Hermes hat.')) +
    '</div><div class="f-chat" id="fChat"></div>' +

    /* feste Einblendungen */
    '<div class="f-titel" id="fTitel"><p>Ein Tag im Leben von</p><h2><span>Julius</span> <span>Caesa<span class="f-sitz">r<i data-sitz="tag"></i></span></span></h2></div>' +
    '<p class="f-uhr" id="fUhr"><b id="fUz">07:00</b><span id="fUo">Rom</span></p>' +
    '<div class="f-widget" id="fBw" style="' + P(8, 30) + '"><div class="widget-rahmen" style="--s:1"><iframe class="widget" title="Hermes-Fenster im Assistenten, Beispiel" data-src="widgets/call-stein.html"></iframe></div></div>' +
    '<svg class="f-svg f-spur" viewBox="0 0 160 100" aria-hidden="true"><path id="fSp" d=""/></svg>' +
    '<div class="f-bote" id="fBote"><i class="f-muenze"></i><svg class="f-rolle" viewBox="0 0 30 14" aria-hidden="true"><path d="M3,3h24v8H3z" fill="#fdf9f0"/><ellipse cx="3" cy="7" rx="1.6" ry="4" fill="#e6d6b8"/><ellipse cx="27" cy="7" rx="1.6" ry="4" fill="#e6d6b8"/><path d="M13,3h4v8h-4z" fill="#c9532f"/><circle cx="15" cy="10" r="3.4" fill="#c9532f"/><circle cx="15" cy="10" r="1.5" fill="#8f3b2e"/></svg><img id="fBi" src="' + FL + '" alt=""></div>' +
    '<h3 class="f-gross" id="fDh">' + zeilen(['Planen kann dein', 'Assistent allein.', '<em>Anrufen kann</em>', '<em>er mit Hermes<span class="f-sitz f-sitz-e">.<i data-sitz="ende"></i></span></em>']) + '</h3>' +
    '<div class="f-zettel" id="fZ" style="' + P(113, 4.6, 43.4) + '"><i class="f-nadel"></i><p class="f-zk">' + KIS + 'Dein Assistent erledigt</p><p><b>Gastmahl</b><span id="fZs">19 Uhr · 40 Gäste</span></p>' +
    '<div class="f-zl" id="fZ1">' + haken + '<span>Koch buchen</span>' + stand('fZ1e') + '</div><div class="f-zl" id="fZ2">' + haken + '<span>Wein bestellen</span>' + stand('fZ2e') + '</div>' +
    '<div class="f-zl f-neu" id="fZ3">' + haken + '<span>12 Gäste mehr</span>' + stand('fZ3e') + '</div></div>' +
    '</div><i class="f-korn" id="fKorn"></i>' +
    '<button type="button" class="f-skip" id="fSkip" aria-label="Diesen Abschnitt überspringen"><span>Überspringen</span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6,1.5V10M2.4,6.6L6,10.2L9.6,6.6"/></svg></button>' +
    '<i class="f-weiter" id="fWeiter" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M2.2,4.2L6,8L9.8,4.2"/></svg></i>';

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
  /* Eine Blase kann nacheinander mehrere Fassungen ihres Textes zeigen: V = [ab welchem Stand, …] */
  function fassung(el, p, V) {
    var ps = el._p || (el._p = el.querySelectorAll('.f-tx > p')), v = 0, i;
    for (i = 1; i < V.length; i++) if (p >= V[i]) v = i;
    if (el._k === v) return; el._k = v;
    for (i = 0; i < ps.length; i++) ps[i].classList.toggle('an', i === v);
  }
  function anruf(el, p, klingelt, tipp, an, aus2) { kls(el, 'klingelt', p >= klingelt && p < an); kls(el, 'tipp', p >= tipp && p < an); kls(el, 'verbunden', p >= an && p < aus2); }
  var sen = [].slice.call(B.querySelectorAll('.f-sen'));

  /* Kamera: steht an den vier Orten fast still und fährt dazwischen seitwärts durch die Stadt */
  var UHR = [[0, 6.5], [0.10, 7], [0.19, 7.0833], [0.216, 7.1667], [0.254, 7.25], [0.28, 7.25], [0.31, 8.5], [0.32, 8.5], [0.385, 10.5], [0.398, 10.5], [0.44, 10.6667], [0.48, 10.75], [0.50, 10.75], [0.55, 12.8333], [0.585, 14], [0.62, 14], [0.672, 14.1667], [0.697, 14.25], [0.726, 14.3333], [0.76, 14.4167], [0.78, 14.4167], [0.806, 15.8333], [0.85, 19], [0.872, 19], [0.905, 19.1667], [0.935, 19.3333], [1, 19.5]];   // an jedem Halt eine eigene Uhrzeit
  /* ── Hochformat (Fenster höher als breit, dieselbe Bedingung wie in fahrt.css) ──
     Die Welt steht groß im unteren Teil, die Kamera geht dicht an die Stelle, an der gerade etwas geschieht; Uhr, Zeile, Zettel und das
     Gespräch stehen fest darüber. hU = ein em der Welt in px, hO = ein em der Einblendungen in px, hW = sichtbare Breite der Welt in em,
     hY = Dachkante der Welt in em von oben. Stützpunkte der Kamera: [p, Ort in der Welt, Anteil der Bildbreite, an dem er steht]. */
  var hoch = false, hU = 4, hO = 10, hW = 90, hY = 78, hZx = 0, hZy = 0, hKey = '';
  var ZM = 1.6;   // die Welt ist in dieser Größe gezeichnet und wird verkleinert gezeigt: so bleibt sie in jeder Stufe scharf
  var STOPS = [[0, -70, 0.5, 1, 0], [0.03, -70, 0.5, 1, 0], [0.088, 131, 0.5, 1.6, 0], [0.118, 131, 0.5, 1.6, 0], [0.142, 90.5, 0.5, 1.05, 0], [0.266, 90.5, 0.5, 1.05, 0],
    [0.3, 222, 0.5, 1.15, 0], [0.32, 222, 0.5, 1.15, 0], [0.35, XB + 75.15, 0.5, 1.45, 8], [0.398, XB + 75.15, 0.5, 1.45, 8], [0.418, XB + 99.4, 0.5, 1.05, 6], [0.494, XB + 99.4, 0.5, 1.05, 6],
    [0.53, XB + 213, 0.5, 1.46, 0], [0.55, XB + 213, 0.5, 1.46, 0],
    [0.59, XC + 92, 0.5, 1.22, 6], [0.772, XC + 92, 0.5, 1.22, 6], [0.798, XC + 213.5, 0.5, 1.26, 0], [0.814, XC + 213.5, 0.5, 1.26, 0],
    [0.85, XD + 70, 0.5, 1.32, 0], [0.948, XD + 70, 0.5, 1.32, 0], [0.966, XD + 70, 0.5, 1.2, 0], [1, XD + 70, 0.5, 1.2, 0]];
  var KAMH = [[0, 0], [1, 0]], BOTEH = [[0, 0, 0, 0, 1], [1, 0, 0, 0, 1]];
  /* Das Gespräch: [Blase, Seite des Sprechers, da ab, weg ab, Fassungen des Textes ab, es folgt eine weitere Blase derselben Szene] */
  var HB = [
    ['fAb1', 'l', 0.150, 0.216, [0], 1], ['fAb2', 'r', 0.192, 0.274, [0], 1], ['fAb3', 'l', 0.224, 0.274, [0], 0],
    ['fBb1', 'l', 0.408, 0.497, [0], 1], ['fBb2', 'r', 0.44, 0.497, [0, 0.457], 0],
    ['fCb1', 'l', 0.592, 0.701, [0, 0.644, 0.686], 0],
    ['fCb2', 'l', 0.707, 0.781, [0], 1], ['fCb3', 'l', 0.728, 0.781, [0], 0],
    ['fDb1', 'l', 0.886, 0.918, [0], 1], ['fDb2', 'r', 0.900, 0.918, [0], 1], ['fDb3', 'l', 0.918, 0.951, [0], 1], ['fDb4', 'r', 0.934, 0.951, [0], 0]];
  var kam = function (p) { return -spur(KAMH, p, 1); };
  /* Ort in der Welt → Ort im Bild (em), wenn die Kamera bei q steht */
  var WX = function (q, x) { return spur(KAMH, q, 1) + x * spur(KAMH, q, 2); }, WY = function (q, y) { return hY + 100 + spur(KAMH, q, 3) - (100 - y) * spur(KAMH, q, 2); };
  var FERN = [[0, [226, 168, 130]], [0.3, [176, 201, 190]], [0.6, [176, 201, 190]], [0.76, [150, 78, 96]], [0.875, [26, 21, 46]], [1, [26, 21, 46]]];
  var NAH = [[0, [203, 133, 100]], [0.3, [133, 168, 152]], [0.6, [133, 168, 152]], [0.76, [100, 46, 72]], [0.875, [17, 14, 32]], [1, [17, 14, 32]]];
  /* Der Flügel ist der Bote: er trägt jeden Anruf durch die Stadt. Stützpunkte [p, x im Bild, y, Drehung, Größe] */
  var STOPS0 = null, quer = false, SXa = '', KOa = '', FRS = null, FRa = '', TPF = null, TPa = '', soO = 0;
  var H1 = XA + 25.5, H2 = XB + 75.15, H3 = XC + 112.85, P2 = 30.5, P3 = 39.1;   // Oberkante der drei Handys: dort sitzt der Flügel, solange telefoniert wird
  var SITZ = [[0.134, 0.266, H1, 38.8, 5, 0.6], [0.364, 0.49, H2, P2, 5, 0.6], [0.612, 0.774, H3, P3, 5, 0.6]];
  var FRACHT = [[0.266, 0.36], [0.49, 0.546], [0.774, 0.872]];
  /* Fußpunkt des Flügels im Bild: [x, y, Neigung, Größe]. Sitzt er auf einem Handy, hängt er fest an dessen Ort in der Welt. */
  function boteP(q) {
    for (var i = 0; i < SITZ.length; i++) if (q >= SITZ[i][0] && q <= SITZ[i][1]) return [WX(q, SITZ[i][2]), WY(q, SITZ[i][3]), SITZ[i][4], SITZ[i][5] * spur(KAMH, q, 2)];
    return [spur(BOTEH, q, 1), spur(BOTEH, q, 2), spur(BOTEH, q, 3), spur(BOTEH, q, 4)];
  }
  var spAlt = '', fracht = 0;
  var orte = [['fA', XA], ['fB', XB], ['fC', XC], ['fD', XD]];
  var SAETZE = [[0.118, 0.246, 'Caesars Assistent stellt den Tag vor.'], [0.348, 0.5, 'Der Assistent lässt Hermes anrufen.'], [0.512, 0.556, 'Nächster Anruf: der Weinhändler.'], [0.688, 0.776, 'Caesar redet weiter. Hermes nimmt ab.']];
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


  /* Das Gespräch steht als Verlauf über den Köpfen: die erste Blase einer Szene oben, die nächste darunter. Geht die ältere, rückt die jüngere nach.
     Ob eine Blase da ist, hängt am Stand der Geschichte; das Erscheinen selbst läuft in fahrt.css in einer Viertelsekunde ab. */
  function gespraech(p) {
    var i, k, b, top;
    for (i = 0; i < HB.length; i++) { b = HB[i]; b.an = p >= b[2] && p < b[3]; }
    for (i = 0; i < HB.length; i++) {
      b = HB[i]; top = b.y;
      for (k = b.g; k < i; k++) if (HB[k].an) top += HB[k].h + 10;
      kls(b.e, 'da', b.an); kls(b.e, 'alt', !!(b[5] && HB[i + 1].an));
      st(b.e, 'transform', 'translateY(' + top + 'px)');
      fassung(b.e, p, b[4]);
    }
  }
  /* Maße des Hochformats neu nehmen (Start, Drehen, Fenstergröße, Schrift geladen) */
  function mass() {
    if (!hoch) { hoch = true; HB.slice().reverse().forEach(function (b) { b.e = $(b[0]); $('fChat').insertBefore(b.e, $('fChat').firstChild); b.e.classList.add('h-' + b[1]); }); }   // einmal: die Blasen hängen als Verlauf über dem Bild
    var R0 = $('fR'), FH = WX, FY = WY, FZ = function (q) { return spur(KAMH, q, 2); }, z = $('fZ');
    hU = parseFloat(getComputedStyle(B).fontSize) || 4; hO = parseFloat(getComputedStyle(z).fontSize) || 10;
    hW = R0.clientWidth / hU; hY = R0.clientHeight / hU - 100;
    /* niedrige Schirme: im Schlafzimmer rückt die Kamera so weit ab und senkt sich, dass Karte und Flügel unter den Blasen frei stehen; das Schlussbild senkt sich unter die Schlusszeilen */
    var kaF = $('fAh'), kgF = $('fAk3'); kgF.classList.add('mass'); var khF = kaF.offsetHeight / (hU * ZM); kgF.classList.remove('mass');
    if (!STOPS0) STOPS0 = STOPS.map(function (s) { return s.slice(); });
    STOPS.forEach(function (s, i) { for (var k = 0; k < 5; k++) s[k] = STOPS0[i][k]; });
    quer = R0.clientWidth > R0.clientHeight * 1.25;
    var Hpx = (hY + 100) * hU, bbA = Math.round(7.6 * hO) + Math.max($('fAb1').offsetHeight + 10 + $('fAb2').offsetHeight, $('fAb2').offsetHeight + 10 + $('fAb3').offsetHeight), zA = 1.05, sA = 0;
    if ((hY + 100 - (24.4 + khF) * 1.05) * hU < bbA + 8) { zA = Math.max(0.8, Math.min(1.05, (Hpx - bbA - 22) / ((khF + 8.4) * hU))); sA = Math.max(0, 16 - 14 / (hU * zA)); }
    STOPS.forEach(function (s) { if (s[0] === 0.142 || s[0] === 0.266) { s[3] = zA; s[4] = sA; } if (s[0] === 0.966 || s[0] === 1) s[4] = Hpx < 620 ? 8 : 0; });
    var wf = $('fBw'), wbE = (wf.offsetTop + Math.max(wf.offsetHeight, 280) + 16) / hU, zt = Math.max(0.85, Math.min(1.1, (hY + 97 - wbE - 40 / hU) / 50.3)), sk = Math.max(0, (wbE - hY - 100) / zt + (100 - P2) + 40 / hU / zt);
    STOPS.forEach(function (s) { if (s[0] === 0.35 || s[0] === 0.398) { s[2] = 0.36; s[3] = zt; s[4] = sk; } });
    /* Kulisse und Blasen: Gardinenstange, Topfleiste und Fries stehen entweder frei unter den Blasen oder ganz dahinter */
    var obB = Math.round(7.6 * hO), hB = function (id) { return $(id).offsetHeight; }, senk = function (zz, yy, L) { return L / hU / zz - (hY + 100) / zz + 100 - yy; };
    sA = Math.max(sA, senk(zA, 11.5, bbA + 10));
    var sT = Math.max(6, Math.min(16, senk(1.05, 9.6, obB + hB('fBb1') + 10 + hB('fBb2') + 8))), sS = Math.max(0, Math.min(8, senk(1.22, 9.6, obB + Math.max(hB('fCb1'), hB('fCb2')) + 10)));
    STOPS.forEach(function (s) { if (s[0] === 0.142 || s[0] === 0.266) s[4] = sA; if (s[0] === 0.418 || s[0] === 0.494) s[4] = sT; if (s[0] === 0.59 || s[0] === 0.772) s[4] = sS; if (s[0] === 0.798 || s[0] === 0.814) s[3] = Math.max(1.26, hW / 68); if (s[0] === 0.53 || s[0] === 0.55) s[3] = Math.max(1.46, hW / 59); });
    /* Querformat am Handy: volle Breite. Die Blasen stehen links, darum rückt jede Szene so, dass Figuren und Handy rechts davon frei stehen. */
    if (quer) {
      var zq = hW / 164, Q = [[0, 0.03, -83, 0.5, hW / 126, 12], [0.088, 0.118, 131, 0.7, zq, 6], [0.142, 0.266, 51, 0.42, zq, 0], [0.3, 0.32, 222, 0.42, hW / 137, 0], [0.35, 0.494, XB + 63, 0.42, zq, 6],
        [0.53, 0.55, XB + 185, 0.37, hW / 137, 0], [0.59, 0.772, XC + 47, 0.42, zq, 8], [0.798, 0.814, XC + 213.5, 0.3, hW / 117, 0], [0.85, 1, XD + 34.6, 0.42, hW / 173, 0]];
      STOPS.forEach(function (s) { Q.forEach(function (q) { if (s[0] >= q[0] && s[0] <= q[1]) { s[1] = q[2]; s[2] = q[3]; s[3] = q[4]; s[4] = q[5]; } }); });
    }
    /* Die Tafel „Dein Tag“ hält links Abstand zum Rand */
    if (!quer) STOPS.forEach(function (s) { if (s[0] === 0.142 || s[0] === 0.266) s[1] = Math.min(s[1], 51 + (hW / 2 - 20 / hU) / s[3]); });
    /* Inschrift im Senat: im Hochformat steht sie ganz im Bild */
    var ins = $('fIns'); ins.setAttribute('x', 80); ins.setAttribute('font-size', 4.2); ins.setAttribute('letter-spacing', 1.5);
    if (!quer) { var iv = Math.min(1, hW / 1.22 * 0.9 / 95.6); ins.setAttribute('x', 92); ins.setAttribute('font-size', 4.2 * iv); ins.setAttribute('letter-spacing', 1.5 * iv); }
    KAMH = STOPS.map(function (s) { return [s[0], s[2] * hW - s[1] * s[3], s[3], s[4] * s[3]]; });
    soO = ($('fUhr').offsetTop + $('fUhr').offsetHeight) / hU + 6.4;   // die Sonne steigt nie hinter das Namensschild
    hZx = z.offsetLeft / hU - 2.2; hZy = z.offsetTop / hU + 6.5;
    var ka = $('fAh'), kg = $('fAk3'); kg.classList.add('mass'); var kh = ka.offsetHeight / (hU * ZM); kg.classList.remove('mass'); ka.style.top = (84 - kh).toFixed(2) + 'em'; B.style.setProperty('--hy', (hY + R0.offsetTop / hU).toFixed(2));   // die Dachkante sitzt am oberen Rand der Bühne, also hinter der Uhrzeit des iPhones
    H1 = XA + 51 + ka.offsetWidth / (hU * ZM) / 2; SITZ[0][2] = H1; SITZ[0][3] = 84 - kh - 0.6;
    /* Landeplatz auf dem Titel: genau dort sitzt der Flügel der Seite, wenn die Bühne stehen bleibt (gleiche Breite, gleiche Neigung) */
    var ti = $('fTitel'), tAlt = ti.style.transform; ti.style.transform = 'none';
    var sr = B.querySelector('[data-sitz="tag"]').getBoundingClientRect(), rr = R0.getBoundingClientRect(), fk = rr.width / (R0.offsetWidth || 1) || 1; ti.style.transform = tAlt;
    var tB = Math.max(40, 0.115 * R0.offsetWidth), tS = tB / (9.909 * hU), tX = ((sr.left - rr.left) / fk - 0.056 * tB) / hU, tY = ((sr.top - rr.top) / fk - 0.03 * tB) / hU;
    /* Landeplatz am Schluss: neben dem letzten Wort „Hermes.“ Von dort fliegt der Flügel der Seite weiter zu Hermes im nächsten Abschnitt (fluegel.js) */
    var ez = $('fDh').querySelectorAll('.ml > span'), el = ez[ez.length - 1], eAlt = el.style.transform; el.style.transform = 'none';
    var er = B.querySelector('[data-sitz="ende"]').getBoundingClientRect(); el.style.transform = eAlt;
    var eB = Math.max(30, 0.085 * R0.offsetWidth), eS = eB / (9.909 * hU), eX = ((er.left - rr.left) / fk - 0.056 * eB) / hU, eY = ((er.top - rr.top) / fk - 0.03 * eB) / hU;
    var mi = 0.55 * hW, ho = 34;
    var zM = quer ? 0.62 * hW : 0.5 * hW, zU = quer ? hY + 22 : Math.max(hY + 34, (z.offsetTop + z.offsetHeight + 115) / hU);
    var zL = quer ? (z.offsetLeft + z.offsetWidth + 34) / hU : 0.13 * hW;   // Landeplatz der Münze neben dem Auftragszettel
    BOTEH = [
      [0, tX, tY, 12, tS], [0.03, tX + 2, tY - 7, 2, tS * 1.15], [0.088, 0.72 * hW, hY + 30, -8, 0.8], [0.116, 0.72 * hW, hY + 31, 4, 0.8], [0.134, FH(0.134, H1), FY(0.134, SITZ[0][3]), 5, 0.6 * FZ(0.134)],
      [0.266, FH(0.266, H1), FY(0.266, SITZ[0][3]), 5, 0.6 * FZ(0.266)], [0.285, 0.3 * hW, hY + 16, -12, 0.9], [0.304, mi, ho, 8, 0.85], [0.33, mi, ho, 2, 0.85], [0.344, 0.62 * hW, FY(0.364, P2) - 3, 8, 0.7], [0.364, FH(0.364, H2), FY(0.364, P2), 5, 0.6 * FZ(0.364)],
      [0.49, FH(0.49, H2), FY(0.49, P2), 5, 0.6 * FZ(0.49)], [0.506, 0.5 * hW, hY + 40, -10, 0.9], [0.5425, FH(0.5425, XB + 214), FY(0.5425, 66), 12, 0.85 * FZ(0.5425)], [0.562, mi, hY + 34, -12, 0.9], [0.588, 0.8 * hW, hY + 14, -6, 0.85], [0.612, FH(0.612, H3), FY(0.612, P3), 5, 0.6 * FZ(0.612)],
      [0.774, FH(0.774, H3), FY(0.774, P3), 5, 0.6 * FZ(0.774)], [0.79, mi, hY + 40, -12, 0.9], [0.8, zM, zU, -4, 0.9], [0.812, zM, zU, 4, 0.9], [0.828, 0.5 * hW, ho, 6, 0.85], [0.852, zL, z.offsetTop / hU + 7, -6, 0.7], [0.868, zL, z.offsetTop / hU + 7, -6, 0.7], [0.886, -16, z.offsetTop / hU + 9, -14, 0.7],
      [0.95, -16, eY - 20, -14, eS * 1.25], [0.958, hW + 12, eY - 22, 18, eS * 1.25], [0.99, eX, eY, 10, eS], [1, eX, eY, 10, eS]];   // er verschwindet links und kommt zum Schlusssatz von rechts zurück
    var hh = ''; HB.forEach(function (b) { b.h = b.e.offsetHeight; hh += b.h + ','; });
    /* Plätze der Blasen: unter dem Schild; eine Gruppe ist so hoch wie ihr höchstes Paar, die neueste Blase steht unten */
    var oben = Math.round(7.6 * hO), gi = 0, gj, gk, unten;
    while (gi < HB.length) { gj = gi; while (HB[gj][5]) gj++; unten = HB[gi].h; for (gk = gi; gk < gj; gk++) unten = Math.max(unten, HB[gk].h + 10 + HB[gk + 1].h); for (gk = gi; gk <= gj; gk++) { HB[gk].y = oben; HB[gk].g = gi; } gi = gj + 1; }
    var key = [hU, hO, hW, hY, hZx, hZy, hh].join('|');
    if (key !== hKey) { hKey = key; alt = {}; p = -1; }
  }

  function bild(p) {
    var da = function (el, an) { st(el, 'visibility', an ? 'inherit' : 'hidden'); };
    var nick = function (a, b) { var u = seg(p, a, b); return u > 0 && u < 1 ? Math.sin(u * Math.PI * 3) * -2.2 : 0; };   // wer spricht, nickt
    var c = kam(p), i, kz = spur(KAMH, p, 2), ktx = spur(KAMH, p, 1), kty = spur(KAMH, p, 3), cl = -ktx / kz;

    /* Kamera und Tiefe: ferne Schichten ziehen langsamer */
    st($('fW'), 'transform', 'translate3d(' + (ktx * hU).toFixed(1) + 'px,' + (kty * hU).toFixed(1) + 'px,0) scale(' + (kz / ZM).toFixed(4) + ')');
    st($('fL0'), 'transform', 'translateX(' + (-c * 0.2).toFixed(3) + 'em)'); st($('fL1'), 'transform', 'translateX(' + (-c * 0.45).toFixed(3) + 'em)');
    for (i = 0; i < 4; i++) da($(orte[i][0]), Math.abs(cl - orte[i][1]) < 310);

    /* Himmel und Tageslauf: Morgenrot → Tag → Abendrot → Nacht; die Sonne zieht ihren Bogen, dann geht der Mond auf */
    st($('fH2'), 'opacity', (seg(p, 0.1, 0.3) * (1 - seg(p, 0.72, 0.8))).toFixed(3)); st($('fH3'), 'opacity', seg(p, 0.7, 0.79).toFixed(3)); st($('fH4'), 'opacity', seg(p, 0.8, 0.875).toFixed(3));
    st($('fL0'), 'color', farbe(FERN, p)); st($('fL1'), 'color', farbe(NAH, p));
    var t = seg(p, 0, 0.84), m = aus(seg(p, 0.838, 0.866));
    {   // die Sonne steigt links über den Dächern auf und geht rechts hinter ihnen unter; der Mond steht oben rechts
      st($('fSo'), 'transform', 'translate(' + (9.4 + (hW - 18.8) * glatt(seg(t, 0.5, 1))).toFixed(2) + 'em,' + Math.max(soO, hY + 6 - Math.sin(Math.PI * (0.08 + 0.92 * t)) * 50).toFixed(2) + 'em)');
      st($('fMo'), 'transform', 'translate(' + (hW - 10).toFixed(2) + 'em,' + (3.6 * hO / hU + 5 * (1 - m)).toFixed(2) + 'em) rotate(-24deg)'); st($('fMo'), 'opacity', m.toFixed(3));
    }
    da($('fSo'), p < 0.86); da($('fMo'), p > 0.83);
    st($('fSt'), 'opacity', (seg(p, 0.82, 0.9) * (1 - seg(p, 0.944, 0.956))).toFixed(3));

    /* Titel zieht mit der Welt hinaus; die Uhr läuft mit */
    st($('fTitel'), 'transform', 'translateX(' + (-(c + KAMH[0][1]) * hU).toFixed(1) + 'px)'); da($('fTitel'), c + KAMH[0][1] < hW + 20);
    var h = spur(UHR, p, 1), min = Math.round(h * 12) * 5; var uz = ('0' + Math.floor(min / 60)).slice(-2) + ':' + ('0' + min % 60).slice(-2); text($('fUz'), uz);
    if (alt.uz !== uz) { alt.uz = uz; B.querySelectorAll('.fp-ruhe b,.fp-st span:first-child').forEach(function (e) { e.textContent = uz; }); }   // die Handys gehen nach derselben Uhr
    var cm = cl + hW / (2 * kz) - 80; for (i = 0; NAMEN[i][0] < cm; i++); var sz = ''; SAETZE.forEach(function (s) { if (p >= s[0] && p < s[1]) sz = s[2]; }); text($('fUo'), sz || NAMEN[i][1]); kls($('fUo'), 'satz', !!sz);   // ein Schild: Uhrzeit und der Satz der Szene, sonst der Ort
    st($('fUhr'), 'transform', 'translateY(' + (-(1 - aus(seg(p, 0.04, 0.075))) * 22).toFixed(2) + 'em) rotate(-1deg)');

    /* 1 · Morgen: das Handy weckt Caesar mit dem Tagesplan; aus «Kleopatra kommt» wird der Auftrag. Das Gespräch läuft von oben nach unten: was neu gesagt wird, steht unten. */
    var wach = glatt(seg(p, 0.128, 0.146)) * (1 - glatt(seg(p, 0.264, 0.278)));
    st($('fAc'), 'transform', 'translate(' + (6 * (1 - wach)).toFixed(2) + 'em,' + (3 * (1 - wach)).toFixed(2) + 'em) rotate(' + (50 * (1 - wach) + nick(0.194, 0.21)).toFixed(2) + 'deg)');
    da($('fAz'), p < 0.128 || p > 0.278);
    var ku = aus(seg(p, 0.114, 0.132)); da($('fAh'), ku > 0.01); st($('fAh'), 'transform', 'rotate(' + ((1 - ku) * -9 - 1).toFixed(2) + 'deg) scale(' + (0.3 + 0.7 * ku).toFixed(3) + ')');
    kls($('fAc'), 'schlaeft', p < 0.128 || p > 0.278);
    kls($('fAk3'), 'da', p >= 0.216); text($('fAk3t'), p < 0.256 ? 'wird erledigt' : 'Hermes ruft an&nbsp;…');
    gespraech(p);

    /* 2 · Taverne: der Flügel setzt sich auf das Handy des Kochs; im Hermes-Fenster sieht man denselben Anruf */
    /* Das Fenster zeigt das Wählen; sobald abgenommen ist, macht es dem Gespräch Platz */
    var w = aus(seg(p, 0.344, 0.366)) * (1 - glatt(seg(p, 0.399, 0.412))); da($('fBw'), w > 0.002); if (!TPF) TPF = [].slice.call($('fB').querySelector('svg').children, 22, 45); var tpO = quer ? '0' : (1 - w).toFixed(2); if (tpO !== TPa) { TPa = tpO; TPF.forEach(function (n) { n.style.opacity = tpO; }); }   // Topfleiste weicht dem Fenster, statt halb darunter hervorzuschauen
    st($('fBw'), 'transform', 'translateX(' + (-(1 - w) * (hW + 10)).toFixed(2) + 'em) rotate(' + ((1 - w) * -4).toFixed(2) + 'deg)');
    if (p > 0.3 && p < 0.56) fenster(p < 0.397 ? 0 : p < 0.478 ? 1 : 2);
    anruf($('fBp'), p, 0.366, 0.39, 0.397, 0.494);
    st($('fBc'), 'transform', 'rotate(' + (nick(0.442, 0.456) + nick(0.462, 0.476)).toFixed(2) + 'deg)');

    /* 3 · Senat: Caesar redet, sein Handy klingelt, alle schauen hin – Hermes nimmt ab, die Rede geht weiter */
    var hoert = glatt(seg(p, 0.642, 0.66)) * (1 - glatt(seg(p, 0.684, 0.702)));
    sen.forEach(function (e, j) { st(e, 'transform', 'rotate(' + ((j > 1 ? -1 : 1) * (j % 2 ? 9 : 6) * hoert).toFixed(2) + 'deg)'); });
    st($('fCc'), 'transform', 'rotate(' + (nick(0.598, 0.614) + nick(0.688, 0.704)).toFixed(2) + 'deg)');
    var sxO = quer ? glatt(seg(p, 0.558, 0.586)).toFixed(2) : '1'; if (sxO !== SXa) { SXa = sxO; st($('fx0'), 'opacity', sxO); st($('fx1'), 'opacity', sxO); }
    var koO = quer ? (1 - glatt(seg(p, 0.5, 0.522))).toFixed(2) : '1'; if (koO !== KOa) { KOa = koO; st($('fBc'), 'opacity', koO); }   // Querformat: die Senatoren stehen noch nicht im Bild, solange der Markt zu sehen ist
    if (!FRS) FRS = [].slice.call($('fC').querySelector('svg').children, 148, 152);
    var frO = quer ? '0' : (1 - glatt(seg(p, 0.724, 0.734)) + glatt(seg(p, 0.781, 0.79))).toFixed(3); if (frO !== FRa) { FRa = frO; FRS.forEach(function (n) { n.style.opacity = frO; }); }
    kls($('fCh'), 'klingelt', p >= 0.644 && p < 0.686); kls($('fCh'), 'verbunden', p >= 0.686 && p < 0.772); kls($('fCh'), 'hermes', p >= 0.686);

    /* 4 · Abend: das Fest steht */
    st($('fDk'), 'transform', 'rotate(' + (nick(0.887, 0.9) + nick(0.919, 0.933)).toFixed(2) + 'deg)'); st($('fDc'), 'transform', 'rotate(' + (nick(0.902, 0.916) + nick(0.936, 0.949)).toFixed(2) + 'deg)');
    maske($('fDh'), p, 0.957, 0.99); st($('fUhr'), 'opacity', p > 0.955 ? '0' : '1');

    /* Der Bote. Der Flügel selbst ist der Flügel der ganzen Seite (fluegel.js fragt hier seinen Ort ab); dieser Abschnitt gibt ihm
       die Goldmünze und die versiegelte Rolle mit, solange er einen Auftrag trägt, und zeichnet seine Spur durch die Stadt. */
    var ab = 0, d = ''; fracht = 0;
    FRACHT.forEach(function (f) { var u = aus(seg(p, f[0], f[0] + 0.012)) * (1 - glatt(seg(p, f[1] - 0.008, f[1]))); if (u > fracht) { fracht = u; ab = f[0]; } });
    kls($('fBote'), 'leer', p > 0.868);
    /* Statt einer Spur: das rote Siegelband der Rolle weht hinter dem Flügel her, breit an der Rolle, spitz am Ende */
    if (fracht > 0.01 && p < 0.868) {
      var pts = [], bL = '', bR = '';
      var lang = 0; for (i = 0; i <= 140 && lang < 30; i++) { var q = p - i * 0.0005; if (q < ab) break; var bq = boteP(q), zq = spur(KAMH, q, 2), pk = [(bq[0] - spur(KAMH, q, 1)) / zq * kz + ktx, hY + 100 + kty - (hY + 100 + spur(KAMH, q, 3) - bq[1] + 1.2 * bq[3]) / zq * kz], pv = pts[pts.length - 1]; if (pv) { var dl = Math.hypot(pk[0] - pv[0], pk[1] - pv[1]); if (dl < 0.9) continue; lang += dl; } pts.push(pk); }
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
    var zu = 0; [[0.502, 0.522], [0.538, 0.562], [0.796, 0.816], [0.856, 0.886]].forEach(function (f) { zu = Math.max(zu, aus(seg(p, f[0], f[0] + 0.012)) * (1 - glatt(seg(p, f[1] - 0.01, f[1])))); });
    da($('fZ'), zu > 0.002); st($('fZ'), 'opacity', zu.toFixed(3)); st($('fSo'), 'opacity', (1 - zu).toFixed(3)); st($('fZ'), 'transform', 'translateY(' + (-(1 - zu) * 2.4).toFixed(2) + 'em) rotate(1.2deg)');
    var zeile = function (nr, a, b) { kls($('fZ' + nr), 'lf', p >= a && p < b); kls($('fZ' + nr), 'ok', p >= b); text($('fZ' + nr + 'e'), p >= b ? FLI + 'per Anruf' : p >= a ? FLI + 'ruft an&nbsp;…' : ''); };
    zeile(1, 0.364, 0.478); zeile(2, 0.505, 0.546); zeile(3, 0.731, 0.764); kls($('fZ3'), 'da', p >= 0.722);
    text($('fZs'), p >= 0.862 ? 'alles erledigt' : p >= 0.764 ? '19 Uhr · 52 Gäste' : '19 Uhr · 40 Gäste');
  }

  /* ── Vom Scrollstand zum Stand der Geschichte ──
     STUECKE: [bis zu welchem Stand, Scrollweg dafür in Bildschirmhöhen]. Fahrten zwischen den Orten bekommen viel Weg, damit die Kamera ruhig zieht.
     Wo nur gelesen wird, genügt ein kurzer Wisch bis zur nächsten Blase.
     Wie lang die Geschichte insgesamt ist, steht in fahrt.css (--lang, in Bildschirmhöhen): So hat die Seite vom ersten Layout an ihre
     endgültige Höhe. Setzte erst dieses Skript die Länge, spränge Safari bei index.html#preise an eine Stelle, die sich danach verschiebt.
     Hier wird die Länge nur auf die Stücke verteilt; --lang streckt oder staucht also alles gemeinsam. */
  var STUECKE = [
    [0.03, 0.12], [0.088, 0.6], [0.118, 0.2],                                  // Titel → der schlafende Caesar
    [0.146, 0.4], [0.152, 0.06], [0.192, 0.24], [0.224, 0.26], [0.262, 0.24],  // Schlafzimmer: Tafel, drei Blasen
    [0.3, 0.62], [0.32, 0.1], [0.366, 0.5],                                    // durch Rom zur Taverne, das Hermes-Fenster
    [0.397, 0.26], [0.42, 0.34], [0.44, 0.2], [0.457, 0.22], [0.486, 0.24],    // der Anruf beim Koch
    [0.53, 0.6], [0.552, 0.24],                                                // Weinstand, der Zettel hakt ab
    [0.592, 0.56], [0.612, 0.12], [0.644, 0.22], [0.686, 0.3],                 // Senat: Rede, das Handy klingelt
    [0.707, 0.22], [0.728, 0.22], [0.77, 0.26],                                // Kleopatra, Hermes nimmt ab
    [0.798, 0.5], [0.814, 0.2], [0.85, 0.56],                                  // Abend, in den Garten
    [0.886, 0.3], [0.9, 0.2], [0.918, 0.22], [0.934, 0.2], [0.948, 0.24], [1, 0.56]];   // das Fest: zwei Fragen, zwei Antworten, der Schlusssatz
  var MASS = parseFloat(getComputedStyle(sec).getPropertyValue('--lang')) / STUECKE.reduce(function (a, s) { return a + s[1]; }, 0);
  var WEG = [[0, 0]], lang = 0;
  STUECKE.forEach(function (s) { lang += s[1] * MASS; WEG.push([s[0], lang]); });
  var RUHIG = [0, 0.1, 0.146, 0.19, 0.216, 0.254, 0.31, 0.385, 0.398, 0.44, 0.48, 0.502, 0.55, 0.6, 0.62, 0.672, 0.697, 0.726, 0.76, 0.806, 0.872, 0.91, 0.942, 1];   // ohne Bewegung: nur diese Bilder

  var pZiel = 0, p = -1, zuletzt = 0, ruhig = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var rahmen = document.querySelector('.rahmen'), breit = matchMedia('(min-width:560px)'), stage = B.parentNode, kopf = document.documentElement;
  var pinA = 0, pinL = 1, voll = 800, fest = false, vorbei = false, zu = false, nah = true, altS = 0, rauf = false;
  var rolle = function () { return breit.matches && rahmen ? rahmen : null; };          // am Rechner scrollt der Rahmen, am Handy die Seite
  var scrollstand = function () { var r = rolle(); return r ? r.scrollTop : (window.scrollY || 0); };

  /* Überspringen: ein Papieranhänger unten rechts. Er zeigt in die Richtung, in die man gerade scrollt, und springt dorthin aus dem Abschnitt hinaus. */
  var skip = $('fSkip');
  skip.addEventListener('click', function () { document.getElementById(rauf ? 'top' : 'schutz').scrollIntoView({ behavior: 'instant', block: 'start' }); });   // genau auf den Rastpunkt des Nachbarn

  /* Die zwei Maße für fahrt.css: ab welchem Scrollstand die Bühne steht (--pa) und wie lange (--pl) */
  function pinMass() {
    var R0 = $('fR'); voll = R0.offsetHeight;
    pinA = sec.offsetTop + R0.offsetTop; pinL = Math.max(1, sec.offsetHeight - stage.offsetHeight);
    sec.style.setProperty('--pa', pinA + 'px'); sec.style.setProperty('--pl', pinL + 'px');
  }
  function lies() {
    var s = scrollstand(), u = (s - pinA) / pinL, x = kl(u) * lang, i = 1;
    if (Math.abs(s - altS) > 4) { rauf = s < altS; altS = s; skip.classList.toggle('rauf', rauf); }
    while (i < WEG.length - 1 && WEG[i][1] < x) i++;
    var a = WEG[i - 1], b = WEG[i], roh = a[0] + (b[0] - a[0]) * kl((x - a[1]) / ((b[1] - a[1]) || 1));
    if (ruhig) { for (var qi = RUHIG.length - 1; qi > 0 && RUHIG[qi] > roh + 0.004; qi--); roh = RUHIG[qi]; }
    pZiel = roh; fest = u >= 0 && u < 1; vorbei = u >= 0; nah = s > pinA - 1.6 * voll && s < pinA + pinL + 1.6 * voll;
    zu = u >= 1;
    kopf.classList.toggle('fahrt-an', fest); kopf.classList.toggle('fahrt-durch', vorbei); kopf.classList.toggle('fahrt-zu', zu);   // fahrt-durch: der Flügel der Seite hat übergeben; fahrt-zu: er hat ihn zurück
    B.classList.toggle('ruht', !nah);
  }
  /* Ein Schritt je Bild: Der Stand gleitet dem Scrollstand kurz nach, damit einzelne Rucke nicht durchschlagen */
  var letzt = -1;
  function schritt(now) {
    if (now === letzt) return; letzt = now;
    if (!nah) { zuletzt = now; return; }
    var dt = Math.min(0.05, (now - zuletzt) / 1000); zuletzt = now;
    var neu = p < 0 || ruhig ? pZiel : p + (pZiel - p) * (1 - Math.exp(-dt * 8));
    if (Math.abs(neu - pZiel) < 0.0001) neu = pZiel;
    if (neu !== p) { p = neu; bild(p); }
    kls(skip, 'da', fest && p > 0.004 && p < 0.952); kls($('fWeiter'), 'da', p < 0.012);
    var b = boteP(p), sicht = (vorbei ? 1 : 0) * (p < 0.92 ? 1 - seg(p, 0.874, 0.886) : seg(p, 0.958, 0.964)), bo = $('fBote');   // vor dem Abschnitt fliegt der Flügel der Seite; hier übernimmt dieser
    kls(bo, 'weg', zu && kopf.classList.contains('flug-an'));   // nach dem Abschnitt übernimmt wieder der Flügel der Seite, genau vom selben Platz
    st(bo, 'visibility', sicht > 0.01 ? 'inherit' : 'hidden');
    st(bo, 'transform', 'translate(' + b[0].toFixed(2) + 'em,' + b[1].toFixed(2) + 'em) rotate(' + b[2].toFixed(1) + 'deg) scale(' + (b[3] * sicht).toFixed(3) + ')');
    var fr = fracht.toFixed(2); if (alt.fr !== fr) { alt.fr = fr; bo.style.setProperty('--fr', fr); }
  }
  function schleife(now) { requestAnimationFrame(schleife); schritt(now); }
  var neuMass = function () { mass(); pinMass(); lies(); if (p >= 0) bild(p); };   // nach neuem Maß sofort neu zeichnen, sonst steht die Welt im alten Maß, bis wieder gewischt wird
  document.addEventListener('scroll', lies, { passive: true, capture: true }); addEventListener('resize', neuMass); neuMass(); requestAnimationFrame(schleife);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(neuMass);
  if (window.ResizeObserver) new ResizeObserver(neuMass).observe($('fBw'));
})();
