/* Ein Tag im Leben von Julius Caesar, Fassung 21: vier kurze, sofort lesbare Bilderbuch-Szenen mit Handlung, immer mit Claude.
   08:00 Schlafzimmer (Sonne geht auf, Hahn kräht, Handy klingelt, Caesar richtet sich im Bett auf),
   11:30 Küche (Kessel, Feuer, Dampf; das Handy des Kochs klingelt: Claude über Hermes; er hält es ans Ohr),
   14:20 Senat (Halbrund, Caesar redet im Lichtkegel; Kleopatra ruft an, Senatoren drehen sich um, Hermes nimmt an),
   18:00 Therme (Abendrot, Sterne, Fackeln; Claude meldet: erledigt).
   Raster je Bild 640 × 360. Jede bewegte Sache ist eine eigene Ebene (div) und wird nur per CSS-Transform/Opacity bewegt,
   damit nichts neu gezeichnet werden muss. chat.js liest window.Szenen (zeit(), schritt, box), um den Chat im Takt aufzubauen. */
(function () {
  'use strict';
  var P = window.Parts; if (!P) return;
  var N = '#15130F', SG = '#C8A673', ROT = '#8C3B32';
  var FL = 'assets/reel-fluegel.png';
  var SANS = 'font-family="Space Grotesk, Arial, sans-serif"', SERIF = 'font-family="Instrument Serif, Georgia, serif"';
  var HOERER = 'M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1A17 17 0 0 1 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1z';
  var ruhig = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var f2 = function (n) { return +(+n).toFixed(2); };
  var clamp = function (v) { return Math.max(0, Math.min(1, v)); };
  var seg = function (t, a, b) { return clamp((t - a) / (b - a)); };
  var aus = function (u) { return 1 - Math.pow(1 - u, 3); };
  var inout = function (u) { return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; };
  var feder = function (u) { return u >= 1 ? 1 : 1 - Math.cos(u * Math.PI * 2.6) * Math.exp(-u * 5.5); };   // mit kleinem Überschwingen
  /* Ebenen-Transforms in Bildeinheiten (640 × 360) */
  var tr = function (dx, dy) { return 'translate(' + f2(dx / 6.4) + '%,' + f2(dy / 3.6) + '%)'; };
  var rot = function (a) { return ' rotate(' + f2(a) + 'deg)'; };
  var sc = function (k) { return ' scale(' + (+k).toFixed(3) + ')'; };

  /* Filter der Büsten und die Schatten dieses Abschnitts, einmal im Dokument */
  document.body.insertAdjacentHTML('afterbegin', '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
    '<filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="5" dy="8" stdDeviation="6" flood-color="#000" flood-opacity=".32"/></filter>' +
    '<filter id="shF" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="-5" dy="8" stdDeviation="6" flood-color="#000" flood-opacity=".32"/></filter>' +
    '<filter id="shk" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="2" dy="3" stdDeviation="2.4" flood-color="#000" flood-opacity=".3"/></filter>' +
    '<filter id="marble" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.012 0.03" numOctaves="4" seed="7" result="n"/><feColorMatrix in="n" type="matrix" values="0 0 0 0 0.42 0 0 0 0 0.42 0 0 0 0 0.46 0 0 0 1.7 -0.78" result="veins"/><feComposite in="veins" in2="SourceGraphic" operator="in" result="v"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="v"/></feMerge></filter>' +
    '<pattern id="dotsK" width="11" height="11" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx="5.5" cy="5.5" r="2.1" fill="#15130F"/></pattern>' +
    '<pattern id="dotsG" width="13" height="13" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx="6.5" cy="6.5" r="2.5" fill="#8E6F45"/></pattern>' +
    '<filter id="tgB" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="5" dy="7" stdDeviation="4" flood-color="#1a0d05" flood-opacity=".3"/></filter>' +
    '<filter id="tgS" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="3" dy="4" stdDeviation="2.5" flood-color="#1a0d05" flood-opacity=".28"/></filter>' +
    '<filter id="tgT" x="-40%" y="-30%" width="180%" height="170%"><feDropShadow dx="6" dy="9" stdDeviation="6" flood-color="#1a0d05" flood-opacity=".36"/></filter>' +
    '</defs></svg>');

  /* ── Zeichenhilfen ── */
  var R = function (x, y, w, h, f, ex) { return '<rect x="' + f2(x) + '" y="' + f2(y) + '" width="' + f2(w) + '" height="' + f2(h) + '" fill="' + f + '"' + (ex || '') + '/>'; };
  var C = function (x, y, r, f, ex) { return '<circle cx="' + f2(x) + '" cy="' + f2(y) + '" r="' + f2(r) + '" fill="' + f + '"' + (ex || '') + '/>'; };
  var E = function (x, y, rx, ry, f, ex) { return '<ellipse cx="' + f2(x) + '" cy="' + f2(y) + '" rx="' + f2(rx) + '" ry="' + f2(ry) + '" fill="' + f + '"' + (ex || '') + '/>'; };
  var Pf = function (d, f, ex) { return '<path d="' + d + '" fill="' + f + '"' + (ex || '') + '/>'; };
  var Tx = function (x, y, s, size, f, ex) { return '<text x="' + f2(x) + '" y="' + f2(y) + '" font-size="' + size + '" fill="' + f + '" ' + (ex || '') + '>' + s + '</text>'; };
  var schatten = function (s) { return '<g filter="url(#tgS)">' + s + '</g>'; };
  var Z = function (name, inner, pop) { return '<g class="z' + (pop ? ' pop' : '') + '" data-z="' + name + '">' + inner + '</g>'; };   // schaltbarer Teil
  function lg(id, st, y2) {
    return '<linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="' + (y2 || 1) + '">' +
      st.map(function (s) { return '<stop offset="' + s[0] + '" stop-color="' + s[1] + '"/>'; }).join('') + '</linearGradient>';
  }
  function zypresse(x, y, h, f) { return Pf('M' + x + ',' + y + ' C' + (x - 3) + ',' + (y - h * 0.45) + ' ' + (x + 4) + ',' + (y - h * 0.8) + ' ' + (x + 7) + ',' + (y - h) + ' C' + (x + 10) + ',' + (y - h * 0.8) + ' ' + (x + 17) + ',' + (y - h * 0.45) + ' ' + (x + 14) + ',' + y + 'Z', f); }
  function bueste(name, o) {
    var ch = P.character(name, o);
    ch.svg = ch.bustSvg.replace(/url\(#shF?\)/g, 'url(#tgB)');
    return ch;
  }
  function stern(x, y, r, f) { return Pf('M' + x + ',' + (y - r) + ' Q' + x + ',' + y + ' ' + (x + r) + ',' + y + ' Q' + x + ',' + y + ' ' + x + ',' + (y + r) + ' Q' + x + ',' + y + ' ' + (x - r) + ',' + y + ' Q' + x + ',' + y + ' ' + x + ',' + (y - r) + 'Z', f); }
  function zacken(cx, cy, rx, ry, n, f, ex) {   // Comic-Knall
    var p = [];
    for (var i = 0; i < n * 2; i++) { var a = Math.PI * i / n, k = i % 2 ? 0.74 : 1; p.push(f2(cx + Math.cos(a) * rx * k) + ',' + f2(cy + Math.sin(a) * ry * k)); }
    return '<polygon points="' + p.join(' ') + '" fill="' + f + '"' + (ex || '') + '/>';
  }

  /* ── Das Handy: großer Name, darunter lesbar „über Hermes“ mit Flügel ── */
  function knopf(x, y, art, r) {
    r = r || 15;
    var f = art === 'an' ? '#34C759' : art === 'aus' ? '#FF3B30' : '#3A3A3C', k = r / 15;
    return C(x, y, r, f) + '<path d="' + HOERER + '" fill="#fff" transform="translate(' + x + ' ' + y + ') scale(' + f2(k) + ')' + (art === 'an' ? '' : ' rotate(135)') + ' translate(-9.4 -9.4) scale(.78)"/>';
  }
  function pegel(y, n) {
    var g = '';
    for (var i = 0; i < n; i++) { var x = (i - (n - 1) / 2) * 7, h = [6, 11, 16, 9, 14, 18, 10, 15, 7][i % 9]; g += R(x - 1.6, y - h / 2, 3.2, h, '#fff', ' rx="1.6" class="pegel" style="animation-delay:' + f2(-i * 0.23) + 's" opacity=".85"'); }
    return g;
  }
  function wellen(f) {
    var g = '';
    [1, -1].forEach(function (d) { [0, 1].forEach(function (i) { var x = d * (72 + i * 14); g += '<path class="welle" style="animation-delay:' + (i * 0.18) + 's" d="M' + x + ',-32 Q' + (x + d * 13) + ',0 ' + x + ',32" fill="none" stroke="' + (f || N) + '" stroke-opacity=".8" stroke-width="5" stroke-linecap="round"/>'; }); });
    return g;
  }
  function gehaeuse(gid, farbe) {
    return '<defs><radialGradient id="' + gid + '" cx="50%" cy="22%" r="70%"><stop offset="0" stop-color="' + farbe + '" stop-opacity=".55"/><stop offset=".55" stop-color="' + farbe + '" stop-opacity=".12"/><stop offset="1" stop-color="' + farbe + '" stop-opacity="0"/></radialGradient></defs>' +
      '<g filter="url(#tgT)"><rect x="-58" y="-116" width="116" height="232" rx="22" fill="#2B2825"/></g>' +
      '<rect x="-55" y="-113" width="110" height="226" rx="19" fill="#0E0E10"/><rect x="-55" y="-113" width="110" height="226" rx="19" fill="url(#' + gid + ')"/>' +
      R(-16, -106, 32, 9, '#000', ' rx="4.5"');
  }
  /* Claude ruft an (Handy steht in der Szene) */
  function telefon(ki, o) {
    var s = '<g transform="' + o.tf + '">' + Z('wl', wellen(o.welle)) + gehaeuse(o.id + '-g', ki.a);
    var lw = 32;
    s += R(-27, -90, 54, 54, ki.k, ' rx="13"') + '<image href="' + ki.l + '" x="' + f2(-lw / 2) + '" y="' + f2(-63 - lw / 2) + '" width="' + lw + '" height="' + lw + '"/>';
    s += Tx(0, -10, ki.n, 23, '#fff', 'text-anchor="middle" ' + SANS + ' font-weight="700"');
    s += '<image href="' + FL + '" x="-40" y="1" width="9" height="13.6"/>' + Tx(-27, 12.5, 'über Hermes', 13.5, '#F4E2B8', SANS + ' font-weight="500"');
    s += Z('ruf', Tx(0, 44, 'ruft an …', 13, '#fff', 'text-anchor="middle" ' + SANS + ' opacity=".85"') + knopf(-27, 86, 'aus', 16) + knopf(27, 86, 'an', 16)) +
      Z('live', Tx(0, 44, 'verbunden', 13, '#9EE6B0', 'text-anchor="middle" ' + SANS + ' font-weight="600"') + pegel(66, 9) + knopf(0, 94, 'aus', 13));
    return s + '</g>';
  }
  /* Kleopatra ruft Caesar an; Hermes nimmt für ihn an (Senat, Großaufnahme) */
  function telefonEin(o) {
    var cid = o.id + '-c';
    var kopf = bueste(o.figur, { x: 0, y: -50, scale: 0.088 }).svg.replace(/ filter="url\(#(tgB|marble)\)"/g, '');
    var s = '<defs><clipPath id="' + cid + '"><circle cx="0" cy="-60" r="25"/></clipPath></defs><g transform="' + o.tf + '">' + Z('wl', wellen('#F4E2B8')) + gehaeuse(o.id + '-g', SG) +
      C(0, -60, 25, '#E9DCC6') + '<g clip-path="url(#' + cid + ')">' + kopf + '</g>' +
      Tx(0, -14, o.name, 22, '#fff', 'text-anchor="middle" ' + SANS + ' font-weight="700"');
    s += Z('ruf', Tx(0, 6, 'ruft an …', 13, '#fff', 'text-anchor="middle" ' + SANS + ' opacity=".85"') + knopf(-27, 86, 'aus', 16) + knopf(27, 86, 'an', 16));
    s += Z('live', '<g transform="translate(0 30)">' + R(-50, -26, 100, 52, SG, ' rx="13"') +
      '<image href="' + FL + '" x="-44" y="-20" width="26" height="39"/>' +
      Tx(-14, -3, 'Hermes', 17, N, SANS + ' font-weight="700"') + Tx(-14, 14, 'nimmt an', 12.5, N, SANS + ' font-weight="600"') + '</g>', true);
    s += Z('lv2', pegel(80, 7) + knopf(0, 100, 'aus', 11));
    s += Z('fertig', Tx(0, 84, '✓ notiert', 15, '#fff', 'text-anchor="middle" ' + SANS + ' font-weight="700"'), true);
    return s + '</g>';
  }
  /* Klingeln: zittern, Wellen, nach dem Abnehmen „verbunden“ */
  function klingeln(t, X, e, a, b, k) {
    var ring = t >= a && t < b;
    if (ring) X[k] = (X[k] || '') + rot(Math.sin(t * 46) * 2.2 * (Math.sin(t * 9) > -0.3 ? 1 : 0.2));
    e.schalte('wl', ring); e.schalte('ruf', t < b); e.schalte('live', t >= b);
  }

  /* ════ 1 · 08:00 · Schlafzimmer: die Sonne geht auf, der Hahn kräht, Claude ruft an, Caesar richtet sich auf ════ */
  function morgen(ki) {
    var SX = 255, SY = 188, PX = 428, PY = 304;
    var himmel = '<defs>' + lg('a-h', [[0, '#F08F66'], [0.45, '#F9B97C'], [0.75, '#FDDDA4'], [1, '#FFF0C9']], 0.7) + '</defs>' + R(-30, -30, 700, 420, 'url(#a-h)');
    var strahlen = '';
    for (var i = 0; i < 12; i++) { var a = i * Math.PI / 6, b = 0.13; strahlen += Pf('M' + f2(SX + Math.cos(a - b) * 40) + ',' + f2(SY + Math.sin(a - b) * 40) + ' L' + f2(SX + Math.cos(a) * 70) + ',' + f2(SY + Math.sin(a) * 70) + ' L' + f2(SX + Math.cos(a + b) * 40) + ',' + f2(SY + Math.sin(a + b) * 40) + 'Z', '#FFF1C2'); }
    var sonne = strahlen + C(SX, SY, 37, '#FFD98A') + C(SX, SY, 29, '#FFF4D2');
    var land = Pf('M160,214 Q205,192 248,206 Q292,188 350,208 V245 H160Z', '#D9925F') + zypresse(196, 212, 40, '#B5764B') + zypresse(212, 210, 28, '#B5764B') + zypresse(300, 204, 44, '#B5764B') +
      Pf('M160,226 Q230,214 290,224 Q330,218 350,224 V245 H160Z', '#C98250');
    // Wand mit Bogenfenster, Fensterbank, Fliesenboden
    var wand = '<defs>' + lg('a-w', [[0, '#E2BE92'], [1, '#EFD3AC']]) + '</defs>' +
      Pf('M-30,-30 H670 V390 H-30Z M175,234 V118 A80,80 0 0 1 335,118 V234Z', 'url(#a-w)', ' fill-rule="evenodd"') +
      Pf('M165,234 V118 A90,90 0 0 1 345,118 V234 H335 V118 A80,80 0 0 0 175,118 V234Z', '#F8E6C8') +
      R(160, 232, 190, 10, '#F6E1BE') + R(160, 242, 190, 4, '#C99D70') +
      Pf('M175,246 L335,246 L420,330 L190,330Z', '#FFF2D2', ' opacity=".28"') +
      R(-30, 326, 700, 60, '#B0694A') + R(-30, 326, 700, 3, '#C98462');
    for (var x = -10; x < 660; x += 48) wand += R(x, 329, 1.5, 40, '#9A5A3E');
    // Der Hahn auf der Fensterbank (schaut zum Bett) und sein Kikeriki
    var hahn = '<g transform="translate(300 232)">' + schatten(
      Pf('M-10,-26 Q-40,-40 -38,-66 Q-30,-54 -24,-52 Q-36,-74 -26,-86 Q-20,-66 -12,-58 Q-14,-78 -2,-84 Q-4,-62 -2,-48Z', '#2F3A2E') +
      E(-2, -24, 21, 15, '#C0603A') + Pf('M6,-32 Q10,-52 16,-58 L26,-52 Q22,-40 18,-28Z', '#C0603A') + C(17, -56, 9.5, '#C0603A') +
      Pf('M10,-64 Q12,-74 16,-68 Q19,-77 22,-68 Q27,-74 26,-62Z', '#D8342A') + Pf('M24,-50 Q30,-44 24,-40 Q20,-44 22,-50Z', '#D8342A') +
      Pf('M25,-60 L36,-56 L25,-52Z', '#F2B33D') + E(-6, -24, 12, 7, '#9E4A2C') +
      Pf('M-4,-10 L-6,0 M6,-10 L6,0', 'none', ' stroke="#E0A23A" stroke-width="3" stroke-linecap="round"')) + C(19, -58, 1.9, N) + '</g>';
    var kiki = zacken(398, 150, 70, 34, 11, '#FFF8E2', ' stroke="' + N + '" stroke-width="2.5" stroke-linejoin="round"') +
      Tx(398, 157, 'KIKERIKI!', 19, '#B0402A', 'text-anchor="middle" ' + SANS + ' font-weight="700" letter-spacing=".5"');
    // Bett: Kopfteil rechts, Kissen, Decke vorn
    var bett = R(612, 176, 40, 160, '#7A4A2E', ' rx="6"') + R(612, 176, 40, 8, '#94603E', ' rx="4"') +
      R(338, 266, 290, 30, '#F3E8D3', ' rx="8"') + E(568, 270, 62, 20, '#FFFBF2') + Pf('M512,270 Q568,256 630,266', 'none', ' stroke="#E7DCC6" stroke-width="2"');
    var fig = bueste('caesar', { x: PX, y: PY - 0.36 * 324, scale: 0.36, flip: true }).svg;
    var decke = Pf('M330,262 Q360,248 400,256 Q440,244 476,256 Q500,262 512,286 L522,350 L330,350Z', '#9C3B2E') +
      Pf('M330,262 Q360,248 400,256 Q440,244 476,256 Q500,262 512,286 L509,296 Q492,272 470,268 Q436,258 398,268 Q360,262 330,276Z', '#F3E8D3') +
      Pf('M340,300 Q420,290 514,306 M338,322 Q430,312 519,330', 'none', ' stroke="' + SG + '" stroke-width="5"') +
      R(318, 330, 330, 24, '#7A4A2E', ' rx="4"') + R(318, 330, 330, 4, '#94603E');
    var zzz = Tx(540, 214, 'z', 20, '#5C4A6E', SANS + ' font-weight="700"') + Tx(556, 190, 'z', 27, '#5C4A6E', SANS + ' font-weight="700"') + Tx(576, 160, 'Z', 36, '#5C4A6E', SANS + ' font-weight="700"');
    var tisch = schatten(R(30, 298, 172, 12, '#8A5A3A', ' rx="3"') + R(42, 310, 148, 60, '#734A30') + R(54, 322, 124, 22, '#82563A', ' rx="2"')) + C(116, 333, 3.5, SG);
    return {
      dauer: 10, poster: 5.2, uhr: '08:00',
      ebenen: [{ k: 'himmel', svg: himmel }, { k: 'sonne', o: [SX, SY], svg: sonne }, { k: 'land', svg: land }, { k: 'wand', svg: wand },
        { k: 'hahn', o: [300, 232], svg: hahn }, { k: 'kiki', o: [330, 175], svg: kiki }, { k: 'bett', svg: bett }, { k: 'fig', o: [PX, PY], svg: fig },
        { k: 'decke', svg: decke }, { k: 'zzz', o: [556, 200], svg: zzz }, { k: 'tisch', svg: tisch },
        { k: 'tel', o: [112, 200], svg: telefon(ki, { id: 'a-t', tf: 'translate(112 200) rotate(-4) scale(.84)' }) }],
      blasen: [{ ki: 1, text: 'Guten Morgen! Gallien: weiterhin erobert.', von: 4.0, bis: 6.6, l: 17 },
        { wer: 'Caesar', text: 'Gastmahl am Freitag. 40&nbsp;Gäste.', von: 6.9, bis: 9.6, r: 22 }],
      bild: function (t, X, O, e) {
        X.sonne = tr(0, 78 * (1 - aus(seg(t, 0.15, 3.2)))) + rot(t * 4);
        var kraeh = seg(t, 0.35, 0.65) - seg(t, 1.7, 2.0);
        X.hahn = rot(-16 * kraeh + (kraeh > 0.9 ? Math.sin(t * 30) * 1.5 : 0));
        O.kiki = clamp(seg(t, 0.45, 0.6) - seg(t, 1.9, 2.1)); X.kiki = sc(0.6 + 0.4 * feder(seg(t, 0.45, 0.95)));
        var auf = feder(seg(t, 3.0, 3.9)), spricht = t > 6.9 && t < 9.4;
        X.fig = rot(74 * (1 - auf) + (t < 3 ? Math.sin(t * 2.4) * 1.2 : 0) + (spricht ? Math.sin(t * 9) * 1.6 : 0));
        var zz = (t % 1.4) / 1.4; O.zzz = t < 2.4 ? Math.sin(zz * Math.PI) : 0; X.zzz = tr(-8 * zz, -16 * zz);
        klingeln(t, X, e, 1.3, 3.6, 'tel');
      }
    };
  }

  /* ════ 2 · 11:30 · Küche: der Koch rührt im Kessel, sein Handy klingelt (Claude über Hermes), er hält es ans Ohr ════ */
  if (!P.CH.koch) P.CH.koch = Object.assign({}, P.CH.alexander, {
    label: 'KOCH', ear: 'over',
    hair: function () { return { under: '', over: '<path d="M393,514 Q382,509 370,515 Q358,523 346,514 Q348,530 366,529 Q381,526 393,521Z" fill="#4A3426"/>' }; }
  });
  function koch(o) {
    var ch = bueste('koch', o), tp = ch.anchors.top, k = 1.35 * o.scale / 0.46;
    var stroke = ' stroke="#CFC3AE" stroke-width="1.4" stroke-linejoin="round"';
    var muetze = '<g transform="translate(' + f2(tp.x - 8) + ' ' + f2(tp.y + 21) + ') rotate(-6) scale(' + f2(k) + ')">' +
      schatten(Pf('M-34,-4 C-50,-10 -50,-44 -28,-44 C-26,-66 4,-72 12,-52 C26,-68 54,-54 44,-32 C56,-24 50,-6 34,-4 Z', '#FFFDF8', stroke) +
        R(-34, -8, 68, 22, '#FFFDF8', ' rx="3"' + stroke)) +
      '<path d="M-18,-8 Q-20,-26 -14,-40 M2,-8 V-46 M20,-8 Q22,-26 18,-38" fill="none" stroke="#E2D8C6" stroke-width="2" stroke-linecap="round"/></g>';
    // Schürze über der Brust
    return ch.svg + muetze;
  }
  function kueche(ki) {
    var KX = 505, KY = 222, KS = 0.42;
    var hg = '<defs>' + lg('b-w', [[0, '#C68C5C'], [1, '#A86C44']]) + '<radialGradient id="b-g" cx="325" cy="270" r="150" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FFB45A" stop-opacity=".55"/><stop offset="1" stop-color="#FFB45A" stop-opacity="0"/></radialGradient></defs>' +
      R(-30, -30, 700, 420, 'url(#b-w)');
    for (var y = 40, r = 0; y < 300; y += 26, r++) for (var x = -30 + (r % 2) * 30; x < 660; x += 60) hg += R(x + 2, y + 2, 56, 22, '#B57A4D', ' rx="3"');
    hg += R(-30, 300, 700, 70, '#5E3E2C') + R(-30, 300, 700, 3, '#7A5038') +
      Pf('M215,300 V205 A110,110 0 0 1 435,205 V300Z', '#E0BD92') + Pf('M231,300 V205 A94,94 0 0 1 419,205 V300Z', '#2A1610') + R(-30, -30, 700, 420, 'url(#b-g)') +
      R(250, 290, 150, 10, '#3B2216') + R(262, 286, 60, 8, '#5A3522', ' rx="4" transform="rotate(-8 292 290)"') + R(322, 286, 64, 8, '#5A3522', ' rx="4" transform="rotate(7 354 290)"');
    var feuer = Pf('M262,300 Q252,262 276,238 Q276,264 294,268 Q288,232 318,204 Q324,244 342,248 Q348,226 366,220 Q360,258 390,300Z', '#F07A26') +
      Pf('M286,300 Q280,276 296,262 Q300,280 312,280 Q310,258 326,240 Q334,268 346,270 Q354,258 362,256 Q360,282 370,300Z', '#FFC94A');
    var kessel = Pf('M325,116 V196', 'none', ' stroke="#2B2623" stroke-width="4" stroke-dasharray="7 4"') + Pf('M266,204 Q325,150 384,204', 'none', ' stroke="#2B2623" stroke-width="4"') +
      schatten(Pf('M262,204 H388 Q400,262 354,288 H296 Q250,262 262,204Z', '#2E2926') + R(254, 196, 142, 13, '#45403B', ' rx="6"')) +
      E(325, 200, 62, 5.5, '#C9632E') + Pf('M270,214 Q266,246 290,272', 'none', ' stroke="#55504A" stroke-width="5" stroke-linecap="round"');
    var dampf = function (dx) { return '<g opacity=".92">' + C(318 + dx, 184, 15, '#FFF9F0') + C(334 + dx, 178, 12, '#FFF9F0') + C(305 + dx, 179, 11, '#FFF9F0') + C(324 + dx, 170, 10, '#FFF9F0') + '</g>'; };
    var arm = '<path d="M456,356 Q446,322 438,300" fill="none" stroke="#FFFDF8" stroke-width="30" stroke-linecap="round"/>' +
      '<path d="M444,316 Q424,240 402,162" fill="none" stroke="#ECE6DA" stroke-width="20" stroke-linecap="round"/>' +
      '<path d="M402,158 L350,206" stroke="#8A5A3A" stroke-width="7" stroke-linecap="round"/>' + C(404, 158, 13, '#E4DDCF') + Pf('M394,150 Q404,146 414,152', 'none', ' stroke="#C9C0B0" stroke-width="2"');
    var fig = koch({ x: KX, y: KY, scale: KS, flip: true });
    // Haken: Würste, Knoblauch, Kräuter
    var haken = R(-30, 16, 700, 16, '#4A2E20');
    var wurst = function (x0, x1) { var s = ''; for (var i = 0; i <= 7; i++) { var u = i / 7, x = x0 + (x1 - x0) * u, y = 36 + 50 * Math.sin(Math.PI * u); s += E(x, y, 9, 13, i % 2 ? '#9A3E2C' : '#A8472F', ' transform="rotate(' + f2((u - 0.5) * 70) + ' ' + f2(x) + ' ' + f2(y) + ')"'); } return s; };
    haken += wurst(36, 190) + Pf('M36,32 V40 M190,32 V40', 'none', ' stroke="#2B1A12" stroke-width="3"');
    for (var g = 0; g < 6; g++) haken += C(604 + (g % 2 ? 6 : -6), 44 + g * 15, 10, '#F3EEDF', ' stroke="#CFC4AE" stroke-width="1.5"');
    haken += Pf('M604,32 V130', 'none', ' stroke="#B79E6E" stroke-width="3"');
    var kraut = ''; for (var k2 = 0; k2 < 7; k2++) kraut += Pf('M0,0 Q' + (k2 * 6 - 18) + ',' + (30 + k2 % 3 * 8) + ' ' + (k2 * 7 - 21) + ',' + (54 + k2 % 2 * 10) + ' Q' + (k2 * 5 - 12) + ',30 0,0Z', k2 % 2 ? '#6E8B4E' : '#58763E');
    haken += '<g transform="translate(262 32)">' + kraut + R(-5, 0, 10, 8, '#C8A673') + '</g><g transform="translate(392 32)">' + kraut + R(-5, 0, 10, 8, '#C8A673') + '</g>';
    var theke = schatten(R(-30, 298, 270, 12, '#8E6040', ' rx="2"')) + R(-30, 310, 260, 60, '#6E4A33') +
      schatten(R(150, 288, 80, 10, '#D9B98C', ' rx="3"')) + Pf('M162,288 Q172,274 186,278 Q196,272 200,288Z', '#E0722E') + Pf('M188,278 l4,-9 M192,279 l7,-6', 'none', ' stroke="#5E8A3C" stroke-width="2.5" stroke-linecap="round"') + C(214, 281, 8, '#D9C08A') + Pf('M214,273 l1,-6', 'none', ' stroke="#8A6A3A" stroke-width="2"');
    var ohr = { x: KX - KS * (232 - 262), y: KY + KS * (498 - 504) };
    return {
      dauer: 9.4, poster: 6.6, uhr: '11:30', ohr: ohr,
      ebenen: [{ k: 'hg', svg: hg }, { k: 'feuer', o: [325, 300], svg: feuer }, { k: 'kessel', svg: kessel },
        { k: 'arm', o: [470, 300], svg: arm }, { k: 'fig', o: [KX, KY + 136], svg: fig },
        { k: 'd0', o: [320, 180], svg: dampf(0) }, { k: 'd1', o: [320, 180], svg: dampf(-14) }, { k: 'd2', o: [320, 180], svg: dampf(12) },
        { k: 'haken', o: [320, 24], svg: haken }, { k: 'theke', svg: theke },
        { k: 'tel', o: [112, 198], svg: telefon(ki, { id: 'b-t', tf: 'translate(112 198) rotate(-4) scale(.84)', welle: '#FFF1D6' }) }],
      blasen: [{ ki: 1, text: 'Koch für Freitag? 40&nbsp;Gäste.', von: 3.4, bis: 5.7, r: 30 },
        { wer: 'Der Koch', text: 'Für Caesar? Natürlich!', von: 5.9, bis: 8.9, r: 30 }],
      bild: function (t, X, O, e) {
        X.feuer = sc(1) + ' scaleY(' + f2(1 + Math.sin(t * 13) * 0.06 + Math.sin(t * 7.3) * 0.05) + ') scaleX(' + f2(1 + Math.sin(t * 9.1) * 0.03) + ')';
        var ruehrt = t < 1.0 || t > 8.9, w = t * 5.5;
        X.arm = ruehrt ? tr(Math.cos(w) * 7, Math.sin(w) * 3) + rot(Math.sin(w) * 2) : '';
        for (var i = 0; i < 3; i++) { var u = ((t + i * 0.8) % 2.4) / 2.4; X['d' + i] = tr(Math.sin(u * 6 + i) * 6, -120 * u) + sc(0.6 + 0.9 * u); O['d' + i] = Math.sin(u * Math.PI) * 0.9; }
        X.haken = rot(Math.sin(t * 1.6) * 0.6);
        // der Koch dreht den Kopf zum Handy, nickt beim Sprechen
        var spricht = t > 5.9 && t < 8.6;
        X.fig = rot(-4 * seg(t, 1.1, 1.5) * (1 - seg(t, 2.7, 3.0)) + (spricht ? Math.sin(t * 10) * 1.8 : Math.sin(t * 1.4) * 0.4));
        // Handy klingelt, fliegt ans Ohr des Kochs
        klingeln(t, X, e, 0.9, 2.7, 'tel');
        var fl = inout(seg(t, 2.6, 3.2)) * (1 - inout(seg(t, 9.0, 9.4)));
        if (fl > 0) { var o = this.ohr; X.tel = tr((o.x - 112) * fl, (o.y - 198) * fl) + rot(-4 * (1 - fl) + 14 * fl) + sc(1 - 0.58 * fl); }
      }
    };
  }

  /* ════ 3 · 14:20 · Senat: Halbrund, alle Blicke auf Caesar. Kleopatra ruft an, Senatoren drehen sich um, Hermes nimmt an ════ */
  function senat() {
    var CX = 330, CY = 352;
    var hg = '<defs>' + lg('c-w', [[0, '#3E1A13'], [1, '#26100B']]) +
      '<radialGradient id="c-d" cx="' + CX + '" cy="190" r="360" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#1c0a06" stop-opacity="0"/><stop offset=".35" stop-color="#1c0a06" stop-opacity=".1"/><stop offset="1" stop-color="#1c0a06" stop-opacity=".7"/></radialGradient>' +
      '</defs>' + R(-30, -30, 700, 420, 'url(#c-w)');
    [20, 120, 520, 610].forEach(function (x) { hg += R(x, -30, 26, 170, '#55281E') + R(x, -30, 7, 170, '#63302A') + R(x - 6, 136, 38, 10, '#5E2D22'); });
    hg += Pf('M462,-30 H520 V54 L491,68 L462,54Z', ROT) + R(462, 44, 58, 2.5, SG) + Tx(491, 24, 'SPQR', 13, SG, 'text-anchor="middle" ' + SANS + ' font-weight="700" letter-spacing="2"');
    var reihen = [
      { rx: 380, ry: 260, s: 0.1, schritt: 74, frei: 60, f: '#5C2A1F', h: '#7A3E2F', d: 14, n: ['socrates', 'marcus', 'alexander', 'napoleon', 'marcus', 'socrates', 'alexander', 'marcus', 'socrates', 'napoleon'] },
      { rx: 330, ry: 186, s: 0.125, schritt: 92, frei: 80, f: '#6C3426', h: '#8E4D39', d: 18, n: ['marcus', 'alexander', 'socrates', 'napoleon', 'marcus', 'alexander', 'socrates'] },
      { rx: 290, ry: 112, s: 0.155, schritt: 118, frei: 112, f: '#7C3F2D', h: '#A35E45', d: 24, n: ['socrates', 'alexander', 'marcus', 'napoleon', 'marcus'] }
    ];
    var bogen = function (rx, ry, x) { var u = (x - CX) / rx; return CY - ry * Math.sqrt(Math.max(0, 1 - u * u)); };
    var ebenen = [{ k: 'hg', svg: hg }], gags = [];
    reihen.forEach(function (r, ri) {
      var sen = '', ga = '', gb = '', i = 0;
      for (var x = CX - Math.floor((r.rx * 0.97) / r.schritt) * r.schritt + (ri === 1 ? r.schritt / 2 : 0); x <= CX + r.rx * 0.97; x += r.schritt) {
        if (Math.abs(x - CX) < r.frei || x < -30 || x > 670) continue;
        var nah = Math.abs(x - CX) / r.rx, s = r.s * (1 + 0.35 * nah), y = bogen(r.rx, r.ry, x) - 92 * s, name = r.n[i++ % r.n.length];
        var gag = ri >= 1 && x > 150 && x < CX - 40;
        var b0 = P.character(name, { x: x, y: y, scale: s, flip: x > CX }).bustSvg.replace(/url\(#shF?\)/g, 'url(#tgS)');
        if (!gag) { sen += b0; continue; }
        ga += b0;
        gb += P.character(name, { x: x, y: y, scale: s, flip: true }).bustSvg.replace(/url\(#shF?\)/g, 'url(#tgS)') +
          Tx(x + 4, y - 150 * s - 6, '!', 30, '#FFD76A', 'text-anchor="middle" ' + SANS + ' font-weight="700" stroke="' + N + '" stroke-width="1.5"');
      }
      var pts = [], pts2 = [];
      for (var k = 0; k <= 48; k++) { var xx = CX - r.rx + (2 * r.rx) * k / 48; pts.push(f2(xx) + ',' + f2(bogen(r.rx, r.ry, xx))); pts2.unshift(f2(xx) + ',' + f2(bogen(r.rx, r.ry, xx) + r.d)); }
      var band = Pf('M' + pts.join(' L') + ' L' + pts2.join(' L') + 'Z', r.f) + Pf('M' + pts.join(' L'), 'none', ' stroke="' + r.h + '" stroke-width="3"');
      ebenen.push({ k: 'r' + ri, svg: sen + band });
      if (ga) { ebenen.push({ k: 'ga' + ri, svg: ga + band }, { k: 'gb' + ri, svg: gb + band }); gags.push(ri); }
    });
    var licht = R(-30, -30, 700, 420, 'url(#c-d)') +
      Pf('M' + (CX - 30) + ',-30 L' + (CX + 30) + ',-30 L' + (CX + 120) + ',304 L' + (CX - 110) + ',304Z', '#FFE6B8', ' opacity=".16"') +
      E(CX + 5, 302, 116, 14, '#FFE6B8', ' opacity=".26"') +
      schatten(R(CX - 74, 276, 156, 34, '#EFE6D6') + R(CX - 74, 276, 156, 3, '#FFF9EE') + R(CX - 66, 288, 140, 2, '#D8CBB4') + R(CX - 74, 300, 156, 10, '#D8CBB4'));
    var ch = bueste('caesar', { x: CX, y: 180, scale: 0.29 }), mx = ch.svg.match(/^<g[^>]*?transform="([^"]+)"/);
    var arm = mx ? '<g transform="' + mx[1] + '"><g filter="url(#tgB)"><g filter="url(#marble)">' +
      '<path d="M300,780 C326,716 370,672 424,618 L468,570 L494,594 L452,642 C404,700 372,748 352,800Z" fill="#ECE8E0"/>' +
      '<path d="M466,572 C462,548 470,528 484,518 L488,486 L499,486 L500,512 L510,488 L521,492 L512,520 L526,506 L534,514 L518,540 C514,562 504,582 494,594Z" fill="#F1EEE7"/>' +
      '</g></g><path d="M330,742 C362,700 400,662 446,616" fill="none" stroke="#CFC8BB" stroke-width="5" stroke-linecap="round"/></g>' : '';
    var sch = ch.pt(330, 760), fuss = ch.anchors.foot;
    var vg = R(-30, 336, 700, 40, '#1E0C08') + R(-30, 336, 700, 4, ROT);
    var fluegel = '<image href="' + FL + '" x="-26" y="-39" width="52" height="79"/>';
    ebenen.push({ k: 'licht', svg: licht }, { k: 'arm', o: [sch.x, sch.y], svg: arm }, { k: 'fig', o: [fuss.x, fuss.y], svg: ch.svg }, { k: 'vg', svg: vg },
      { k: 'tel', o: [104, 236], svg: telefonEin({ id: 'c-t', figur: 'cleopatra', name: 'Kleopatra', tf: 'translate(104 236) rotate(-6) scale(1.02)' }) },
      { k: 'fl', o: [0, 0], svg: '<g transform="translate(0 0)">' + fluegel + '</g>' });
    return {
      dauer: 10.6, poster: 6.0, uhr: '14:20', ebenen: ebenen,
      blasen: [{ wer: 'Caesar', text: 'Senatoren! Rom braucht mich!', von: 0.3, bis: 2.4, l: 54 },
        { wer: 'Hermes', fl: 1, dunkel: 1, text: 'Er hält gerade eine Rede.', von: 4.8, bis: 7.4, l: 21 },
        { wer: 'Kleopatra', dunkel: 1, text: 'Sag ihm: Ich komme Freitag.', von: 7.5, bis: 10.1, l: 21 }],
      bild: function (t, X, O, e) {
        X.fig = rot(Math.sin(t * 5.2) * 1.1 + Math.sin(t * 1.3) * 0.6);
        X.arm = rot(Math.sin(t * 2.6) * 7 - 3);
        klingeln(t, X, e, 2.2, 4.4, 'tel');
        e.schalte('lv2', t >= 4.4 && t < 10.0); e.schalte('fertig', t >= 10.0);
        // Senatoren drehen sich zum klingelnden Handy um
        var um = t >= 2.4 && t < 5.2;
        gags.forEach(function (ri) { O['ga' + ri] = um ? 0 : 1; O['gb' + ri] = um ? 1 : 0; X['gb' + ri] = um ? tr(0, -3 * Math.abs(Math.sin((t - 2.4) * 7)) * (1 - seg(t, 2.4, 3.2))) : ''; });
        // der Hermes-Flügel fliegt von oben rechts auf das Handy
        var u = seg(t, 3.6, 4.4);
        O.fl = u > 0 && t < 4.6 ? Math.min(1, u * 4) * (1 - seg(t, 4.4, 4.6)) : 0;
        var bx = 620 + (104 - 620) * inout(u), by = 20 + (262 - 20) * inout(u) - Math.sin(u * Math.PI) * 60;
        X.fl = O.fl ? tr(bx, by) + rot(-30 + 30 * u + Math.sin(t * 30) * 12) + sc(1.6 - 0.9 * u) : '';
      }
    };
  }

  /* ════ 4 · 18:00 · Therme: Abendrot, Sterne, Fackeln; Caesar im Becken, Claude meldet: alles erledigt ════ */
  function therme(ki) {
    var hg = '<defs>' + lg('d-h', [[0, '#3A3160'], [0.4, '#7E4A78'], [0.72, '#E07A5C'], [1, '#F6B06A']], 0.72) + '</defs>' + R(-30, -30, 700, 420, 'url(#d-h)');
    var sterne = stern(250, 60, 6, '#FFF4D8') + stern(380, 46, 5, '#FFF4D8') + stern(330, 92, 4, '#FFF4D8') + stern(214, 112, 4, '#FFF4D8') + stern(420, 104, 5, '#FFF4D8') + C(300, 40, 1.8, '#FFF4D8') + C(410, 70, 1.8, '#FFF4D8') + C(236, 84, 1.6, '#FFF4D8') +
      Pf('M392,70 A16,16 0 1 0 410,92 A13,13 0 1 1 392,70Z', '#FFF1CC');
    var sonne = C(316, 214, 46, '#FF9A5A', ' opacity=".45"') + C(316, 214, 32, '#FF7A3C');
    var land = Pf('M170,226 Q230,210 290,222 Q350,206 410,220 Q450,214 480,224 V262 H170Z', '#56304E') + R(170, 236, 310, 26, '#6C3A57') + R(170, 236, 310, 2, '#E8916A', ' opacity=".7"');
    var wand = '<defs>' + lg('d-w', [[0, '#7E4A3A'], [1, '#9C6448']]) + '</defs>' +
      Pf('M-30,-30 H670 V390 H-30Z M190,262 V152 A130,130 0 0 1 450,152 V262Z', 'url(#d-w)', ' fill-rule="evenodd"') +
      Pf('M178,262 V152 A142,142 0 0 1 462,152 V262 H450 V152 A130,130 0 0 0 190,152 V262Z', '#B98463') +
      C(112, 112, 46, '#FFC070', ' opacity=".22"') + C(540, 112, 46, '#FFC070', ' opacity=".22"') +
      R(104, 118, 16, 34, '#3A2418', ' rx="2"') + R(98, 114, 28, 8, '#5A3A26', ' rx="2"') + R(532, 118, 16, 34, '#3A2418', ' rx="2"') + R(526, 114, 28, 8, '#5A3A26', ' rx="2"') +
      R(-30, 248, 700, 16, '#2F6466');
    for (var i = 0; i < 44; i++) wand += R(i * 16 - 24, 252, 8, 8, '#E7D9BD');
    var flamme = function (x) { return Pf('M' + (x - 10) + ',114 Q' + (x - 14) + ',96 ' + x + ',78 Q' + (x + 14) + ',96 ' + (x + 10) + ',114Z', '#FF9A3C') + Pf('M' + (x - 5) + ',114 Q' + (x - 7) + ',102 ' + x + ',92 Q' + (x + 7) + ',102 ' + (x + 5) + ',114Z', '#FFE07A'); };
    var fig = bueste('caesar', { x: 482, y: 192, scale: 0.4, flip: true }).svg;
    var wa = '<defs>' + lg('d-x', [[0, '#6FA8A6'], [1, '#24525A']]) + '</defs>' + R(-30, 264, 700, 110, 'url(#d-x)') + R(-30, 264, 700, 2.5, '#DDF0E9', ' opacity=".85"') +
      Pf('M260,290 Q300,286 340,290 M420,320 Q470,314 520,320 M560,296 Q590,292 620,296', 'none', ' stroke="#BFE3DC" stroke-width="2" opacity=".6"');
    var ringe = E(474, 270, 80, 7, 'none', ' stroke="#E3F3EE" stroke-width="2.5"');
    var dampf = function (x) { return Pf('M' + x + ',260 Q' + (x - 14) + ',236 ' + x + ',214 Q' + (x + 14) + ',192 ' + x + ',170', 'none', ' stroke="#FFF6EC" stroke-width="9" stroke-linecap="round" opacity=".5"'); };
    var ente = schatten(Pf('M352,282 Q350,266 370,266 Q376,254 386,256 Q396,260 392,270 Q402,272 398,282 Q376,292 352,282Z', '#F6D84A')) +
      Pf('M393,262 l10,3 l-10,3z', '#E08A3C') + C(387, 261, 1.8, N);
    var rand = Pf('M-30,298 L232,298 L252,378 L-30,378Z', '#EDE3D1') + R(-30, 298, 262, 3, '#FFF9EE') + Pf('M232,298 L252,378 L244,378 L228,301Z', '#D2C4AB') +
      schatten(Pf('M196,298 L204,298 L206,288 Q188,284 186,268 H218 Q216,284 200,288Z', SG)) + E(202, 268, 16, 3, '#7A2236');
    return {
      dauer: 9.6, poster: 4.2, uhr: '18:00',
      ebenen: [{ k: 'himmel', svg: hg }, { k: 'sterne', svg: sterne }, { k: 'sonne', o: [316, 214], svg: sonne }, { k: 'land', svg: land }, { k: 'wand', svg: wand },
        { k: 'fa', o: [112, 114], svg: flamme(112) }, { k: 'fb', o: [540, 114], svg: flamme(540) },
        { k: 'fig', o: [482, 300], svg: fig }, { k: 'wa', svg: wa }, { k: 'ringe', o: [474, 270], svg: ringe },
        { k: 'da', o: [380, 260], svg: dampf(380) }, { k: 'db', o: [590, 260], svg: dampf(590) }, { k: 'ente', o: [375, 280], svg: ente }, { k: 'rand', svg: rand },
        { k: 'tel', o: [112, 200], svg: telefon(ki, { id: 'd-t', tf: 'translate(112 200) rotate(-3) scale(.84)', welle: '#FFF1D6' }) }],
      blasen: [{ ki: 1, text: 'Alles erledigt. 52&nbsp;Gäste.', von: 2.7, bis: 5.2, l: 17 },
        { wer: 'Caesar', text: 'Und Brutus?', von: 5.5, bis: 7.3, r: 22 },
        { ki: 1, text: 'Sitzt neben dir.', von: 7.6, bis: 9.4, l: 17 }],
      bild: function (t, X, O, e) {
        X.sonne = tr(0, 34 * (t / 9.6));
        O.sterne = 0.75 + 0.25 * Math.sin(t * 2.2);
        X.fa = ' scaleY(' + f2(1 + Math.sin(t * 12) * 0.08) + ')'; X.fb = ' scaleY(' + f2(1 + Math.sin(t * 11 + 2) * 0.08) + ')';
        var spricht = t > 5.5 && t < 7.1;
        X.fig = tr(0, Math.sin(t * 1.3) * 2.5) + rot(Math.sin(t * 0.9) * 1.2 - 3 * seg(t, 0.8, 1.4) + (spricht ? Math.sin(t * 9) * 1.5 : 0));
        var u = (t % 2.4) / 2.4; X.ringe = sc(0.7 + 0.6 * u); O.ringe = 1 - u;
        var a = (t % 3.2) / 3.2, b = ((t + 1.6) % 3.2) / 3.2;
        X.da = tr(0, -40 * a) + sc(0.8 + 0.4 * a); O.da = Math.sin(a * Math.PI);
        X.db = tr(0, -40 * b) + sc(0.8 + 0.4 * b); O.db = Math.sin(b * Math.PI);
        X.ente = tr(0, Math.sin(t * 2.1) * 2) + rot(Math.sin(t * 1.7) * 5);
        klingeln(t, X, e, 0.5, 2.4, 'tel');
      }
    };
  }

  /* ── Aufbau ── */
  var KI = {
    claude: { n: 'Claude', l: 'assets/logo-claude.svg', k: '#D97757', a: '#D97757' },
    openai: { n: 'ChatGPT', l: 'assets/logo-openai.svg', k: '#131313', a: '#10A37F' },
    gemini: { n: 'Gemini', l: 'assets/logo-gemini-farbe.svg', k: '#FFFFFF', a: '#3186FF' },
    muse: { n: 'Muse', l: 'assets/logo-muse.svg', k: '#FFFFFF', a: '#0A6CFF' }
  };
  var BAU = { morgen: morgen, taverne: kueche, kueche: kueche, senat: senat, therme: therme };
  /* Sprechblase: dunkel = Stimme aus dem Handy (Assistent, Hermes, Anrufer), hell = Person im Bild.
     l/r = Abstand vom linken/rechten Rand in %; die Spitze zeigt zur jeweiligen Seite nach unten. */
  function blaseHtml(b, ki) {
    var wer = b.ki ? '<span class="sb-k" style="background:' + ki.k + '"><img src="' + ki.l + '" alt=""></span>' + ki.n
      : (b.fl ? '<span class="sb-k sb-h"><img src="' + FL + '" alt=""></span>' : '') + b.wer;
    var lage = b.l != null ? 'left:' + b.l + '%;right:auto' : 'right:' + b.r + '%;left:auto';
    return '<p class="sb ' + (b.ki || b.dunkel ? 'sb-ki' : 'sb-du') + (b.l != null ? ' sp-l' : ' sp-r') + '" style="' + lage + '"><b>' + wer + '</b>' + b.text + '</p>';
  }
  var laufend = []; window.Szenen = laufend;
  [].forEach.call(document.querySelectorAll('.tg-szene[data-szene]'), function (box) {
    var bau = BAU[box.dataset.szene]; if (!bau) return;
    var ki = KI[box.dataset.ki] || KI.claude, sz = bau(ki);
    box.innerHTML = '<div class="fm">' + sz.ebenen.map(function (L) {
      return '<div class="eb" data-e="' + L.k + '"' + (L.o ? ' style="transform-origin:' + f2(L.o[0] / 6.4) + '% ' + f2(L.o[1] / 3.6) + '%"' : '') + '><svg viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' + L.svg + '</svg></div>';
    }).join('') + '<div class="vig"></div>' + (sz.uhr ? '<p class="tg-uhr">' + sz.uhr + '</p>' : '') +
      sz.blasen.map(function (b) { return blaseHtml(b, ki); }).join('') + '<div class="dip"></div></div>';
    var e = { box: box, sz: sz, eb: {}, an: false, t0: 0, schritt: box.closest('.tg-schritt'), zust: {}, tr: {}, op: {},
      bl: [].slice.call(box.querySelectorAll('.sb')), dip: box.querySelector('.dip') };
    [].forEach.call(box.querySelectorAll('.eb'), function (d) { e.eb[d.dataset.e] = d; });
    e.schalte = function (z, an) {   // Teil im Bild ein- oder ausblenden, nur wenn es sich ändert
      if (e.zust[z] === an) return; e.zust[z] = an;
      [].forEach.call(box.querySelectorAll('[data-z=' + z + ']'), function (el) { el.classList.toggle('zan', an); });
    };
    /* Sekunden seit Filmstart (ohne Schleife), -1 wenn der Film nicht läuft – für den Chat */
    e.zeit = function () { return !e.an ? -1 : e.scrub ? e.tS : (performance.now() - e.t0) / 1000; };
    e.fest = box.dataset.t != null ? +box.dataset.t : null;   // Standbild: genau dieser Moment, läuft nie (Bildergeschichte)
    laufend.push(e); bild(e, e.fest != null ? e.fest : sz.poster);
  });

  function bild(e, t) {
    var sz = e.sz, X = {}, O = {};
    sz.bild.call(sz, t, X, O, e);
    sz.ebenen.forEach(function (L) {
      var k = L.k, d = e.eb[k], x = X[k] || '', o = O[k] == null ? 1 : f2(clamp(O[k]));
      if (e.tr[k] !== x) { e.tr[k] = x; d.style.transform = x; }
      if (e.op[k] !== o) { e.op[k] = o; d.style.opacity = o === 1 ? '' : o; d.style.visibility = o === 0 ? 'hidden' : ''; }
    });
    e.bl.forEach(function (b, i) { var B = sz.blasen[i], an = t >= B.von && t < B.bis; if (b._an !== an) { b._an = an; b.classList.toggle('an', an); } });
    var dip = f2(Math.max(1 - seg(t, 0, 0.35), seg(t, sz.dauer - 0.35, sz.dauer)));
    if (e.scrub) dip = 0;   // am Scrollstand geführt: keine Abblende, das Bild steht immer
    if (e._dip !== dip) { e._dip = dip; e.dip.style.opacity = dip; }
  }

  if (ruhig) return;
  var tag = document.getElementById('tag');
  var schmal = window.matchMedia('(max-width: 1000px)');
  function imBild(el) { var r = el.getBoundingClientRect(); return r.top < innerHeight - r.height * 0.6 && r.bottom > r.height * 0.6; }
  (function schleife(now) {
    var r = tag ? tag.getBoundingClientRect() : { bottom: 1, top: 0 }, sichtbar = r.bottom > 0 && r.top < innerHeight;
    var L = !schmal.matches && window.TagLauf;
    laufend.forEach(function (e) {
      if (e.fest != null) return;
      if (L && e.schritt) {
        /* Breite Fenster: Die Szene läuft nicht von allein. Wo im Ablauf sie steht, bestimmt der Scrollstand (chat.js: TagLauf);
           das Bild gleitet dem Ziel kurz hinterher, damit einzelne Scroll-Rucke weich werden. */
        var nr = +e.schritt.dataset.i, nah = sichtbar && Math.abs(nr - L.pos) < 1;
        var ziel = nr < L.i ? e.sz.dauer - 0.5 : nr > L.i ? 0.5 : 0.5 + L.pl * (e.sz.dauer - 1);
        if (e.tS == null) e.tS = ziel;
        e.tS += (ziel - e.tS) * Math.min(1, Math.max(0, now - (e.tA || now)) / 1000 * 7); e.tA = now; e.scrub = true;
        if (nah !== e.an) e.box.classList.toggle('laeuft', nah);
        e.an = nah; if (nah) bild(e, e.tS);
        return;
      }
      e.scrub = false;
      var aktiv = sichtbar && imBild(e.box) && (schmal.matches || !!(e.schritt && e.schritt.classList.contains('an')));
      if (aktiv !== e.an) { e.box.classList.toggle('laeuft', aktiv); if (aktiv) e.t0 = now; else bild(e, e.sz.poster); }
      e.an = aktiv; if (!aktiv) return;
      bild(e, ((now - e.t0) / 1000) % e.sz.dauer);
    });
    requestAnimationFrame(schleife);
  })(performance.now());
})();
