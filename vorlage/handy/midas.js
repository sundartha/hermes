/* midas.js – König Midas als Büste im Stil der Serie (trägt sich wie Aphrodite über P.CH in P.character ein)
   und das Ausstellungsstück der Bezahlseite: Midas auf dem Sockel, daneben auf einer Säule der Hörer, den er angefasst hat.
   Strenges Profil, heller Marmor; Haar und Bart sind schon zu Gold geworden, darauf eine Zackenkrone mit roten Steinen.
   Hinter der Krone schauen die Eselsohren heraus, die ihm Apollon der Sage nach verpasst hat. Alles Papierflächen mit Schatten. */
(function () {
'use strict';
var P = window.Parts; if (!P) return;
var E = P.EAR, f2 = function (n) { return +(+n).toFixed(2); };
var GOLD = '#C8A673', GOLD_H = '#DCC393', GOLD_T = '#8E6F45', GOLD_S = '#A98A58', ROT = '#8F3A2C', NACHT = '#15130F';

P.CH.midas = {
  label: 'MIDAS', size: 1, ped: 0.9, tilt: -4, ear: 'under',
  fh: 'M322,334 L342,392 L350,412 L356,424',
  nose: ' L398,480 Q414,498 404,509 L391,513 Q385,509 380,514 L377,518',
  low: ' L385,524 L394,532 L387,537 L370,540 L383,545 L389,553 Q388,560 377,561 L368,566 Q386,578 380,596 Q373,609 350,612 L320,619 Q306,656 312,700',
  back: ' Q150,650 166,552 Q60,466 140,366 C160,262 290,256 322,330Z',
  zig: [[356, 424], [348, 435], [355, 446], [346, 457], [354, 468], [345, 480], [353, 492], [347, 504], [362, 511], [377, 518]],
  brk: [[356, 424], [338, 443], [333, 470], [338, 497], [356, 513], [377, 518]],
  ala: 'M401,509 Q382,514 379,500 Q380,487 395,487 Q387,494 389,502 Q392,508 401,509Z',
  hair: function () {
    // Eselsohren (dunklerer Marmor), liegen hinter Krone und Haar
    var ohr = function (x, y, len, w, ang) {
      return '<g transform="translate(' + x + ' ' + y + ') rotate(' + ang + ')"><path d="M0,0 Q' + f2(len * 0.5) + ',' + (-w) + ' ' + len + ',-6 Q' + f2(len * 0.55) + ',' + f2(w * 0.9) + ' 0,0Z" fill="' + E.MARBLE_D + '"/>' +
        '<path d="M' + f2(len * 0.16) + ',0 Q' + f2(len * 0.52) + ',' + f2(-w * 0.5) + ' ' + f2(len * 0.9) + ',-5 Q' + f2(len * 0.55) + ',' + f2(w * 0.42) + ' ' + f2(len * 0.16) + ',0Z" fill="#B5AEA1"/></g>';
    };
    var ohren = '<g filter="url(#sh)"><g filter="url(#marble)">' + ohr(214, 272, 150, 52, -96) + ohr(158, 290, 146, 52, -126) + '</g></g>';
    // goldenes Haar und goldener Vollbart
    var hair = E.hairD([[332, 376], [344, 344], [334, 308], [308, 278], [272, 256], [232, 248], [194, 254], [160, 270], [130, 296], [108, 330], [96, 370], [94, 412], [102, 452], [118, 490], [142, 520]],
      [[172, 506], [190, 466], [222, 434], [262, 414], [300, 400], [332, 376]], -0.42);
    var beard = E.hairD([[368, 568], [394, 586], [406, 618], [402, 654], [384, 686], [354, 706], [318, 708], [284, 692], [256, 662], [236, 620]],
      [[224, 560], [228, 506], [244, 462], [254, 434], [272, 446], [288, 490], [314, 528], [344, 552], [368, 568]], -0.42);
    var must = '<path d="M368,522 Q388,520 398,534 Q384,540 368,534Z" fill="' + NACHT + '"/>';
    var locken = E.curls([[140, 340, 12, 10], [124, 400, 12, 10], [130, 460, 12, 10], [186, 420, 12, 10], [300, 610, 12, 10], [344, 640, 12, 10], [262, 596, 12, 10], [326, 572, 10, 8], [300, 668, 12, 10], [240, 440, 10, 8]], '#3A342C', 3);
    // Zackenkrone
    var kr = 'M112,304 L98,206 L131,262 L162,196 L193,262 L224,186 L255,262 L286,196 L317,262 L350,206 L336,304 Q224,322 112,304Z';
    var krone = '<path d="' + kr + '" fill="' + GOLD + '"/>' +
      '<path d="M112,304 L108,276 Q224,294 340,276 L336,304 Q224,322 112,304Z" fill="' + GOLD_S + '"/>' +
      '<path d="M162,196 L193,262 L176,262Z M224,186 L255,262 L238,262Z M286,196 L317,262 L300,262Z M350,206 L338,290 L326,290Z" fill="#000" opacity=".1"/>' +
      [[98, 206], [162, 196], [224, 186], [286, 196], [350, 206]].map(function (p) { return '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="9" fill="' + GOLD_H + '"/>'; }).join('') +
      [[162, 288], [224, 293], [286, 288]].map(function (p) { return '<path d="M' + p[0] + ',' + (p[1] - 11) + ' L' + (p[0] + 9) + ',' + p[1] + ' L' + p[0] + ',' + (p[1] + 11) + ' L' + (p[0] - 9) + ',' + p[1] + 'Z" fill="' + ROT + '"/>'; }).join('');
    return {
      under: '',
      over: '<g filter="url(#sh)"><path d="' + hair + '" fill="' + NACHT + '"/><path d="' + beard + '" fill="' + NACHT + '"/>' + must + '</g>' + locken +
        '<g filter="url(#sh)">' + krone + '</g>'
    };
  }
};

/* Kleiner vierzackiger Glanzpunkt */
function funke(x, y, r) {
  return '<path class="funke" d="M' + x + ',' + (y - r) + ' Q' + x + ',' + y + ' ' + (x + r) + ',' + y + ' Q' + x + ',' + y + ' ' + x + ',' + (y + r) + ' Q' + x + ',' + y + ' ' + (x - r) + ',' + y + ' Q' + x + ',' + y + ' ' + x + ',' + (y - r) + 'Z" fill="#F7E7B4"/>';
}

/* Das Ausstellungsstück. Raster 704 × 528, Boden bei y = 528. */
window.MidasExponat = function (el) {
  var W = 704, H = 528, FLOOR = 528;
  var defs = '<defs>' +
    '<filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="5" dy="8" stdDeviation="6" flood-color="#000" flood-opacity=".34"/></filter>' +
    '<filter id="shF" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="-5" dy="8" stdDeviation="6" flood-color="#000" flood-opacity=".34"/></filter>' +
    '<filter id="marble" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.012 0.03" numOctaves="4" seed="7" result="n"/><feColorMatrix in="n" type="matrix" values="0 0 0 0 0.42 0 0 0 0 0.42 0 0 0 0 0.46 0 0 0 1.7 -0.78" result="veins"/><feComposite in="veins" in2="SourceGraphic" operator="in" result="v"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="v"/></feMerge></filter>' +
    '<pattern id="dotsK" width="11" height="11" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx="5.5" cy="5.5" r="2.1" fill="#15130F"/></pattern>' +
    '<pattern id="dotsG" width="13" height="13" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx="6.5" cy="6.5" r="2.5" fill="#8E6F45"/></pattern>' +
    '</defs>';

  // Sonnenscheibe hinter Midas (wie die Sandgold-Scheiben der Serie)
  var scheibe = '<circle cx="580" cy="290" r="168" fill="#2C1118"/><circle cx="580" cy="290" r="168" fill="url(#dotsG)" opacity=".28"/>';

  // Midas, Blick nach links zum Hörer
  var midas = P.character('midas', { x: 570, floor: FLOOR, scale: 0.64, flip: true, ped: { h: 84, w: 214, label: 'MIDAS', labelSize: 14 } });

  // Säule mit dem vergoldeten Hörer; der Hörer der Serie, nur aus Gold
  var saeule = P.column({ x: 358, y: 292, h: 400, scale: 0.6 });
  var hoerer = P.phone({ x: 358, y: 262, scale: 0.72, cable: null })
    .replace(/#15130F/g, GOLD).replace(/fill="#F2ECE3" opacity="\.85"/g, 'fill="' + GOLD_T + '" opacity=".9"')
    .replace(/stroke="#F2ECE3" stroke-width="2" opacity="\.4"/, 'stroke="' + GOLD_H + '" stroke-width="3" opacity=".9"');
  var funken = funke(286, 246, 12) + funke(426, 236, 9) + funke(362, 214, 7) + funke(448, 300, 6);

  var kapitell = '<rect x="296.8" y="292" width="122.4" height="15.6" fill="' + GOLD + '"/><polygon points="316,322 400,322 414.4,307.6 301.6,307.6" fill="' + GOLD_S + '"/>';
  // Was Midas sonst noch kurz angefasst hat: je nach Schritt im Formular liegt etwas anderes auf der Säule
  var st = function (name, inhalt, an) { return '<g class="stueck' + (an ? ' an' : '') + '" data-stueck="' + name + '"><g filter="url(#sh)">' + inhalt + '</g></g>'; };
  var karte = '<g transform="translate(358 249) rotate(-9)"><rect x="-64" y="-41" width="128" height="82" rx="9" fill="' + GOLD + '"/>' +
    '<rect x="-64" y="-41" width="128" height="82" rx="9" fill="url(#dotsG)" opacity=".16"/>' +
    '<rect x="-47" y="-14" width="27" height="20" rx="4" fill="' + GOLD_H + '"/><path d="M-47,-4 h27 M-38,-14 v20 M-29,-14 v20" stroke="' + GOLD_T + '" stroke-width="1.5" fill="none"/>' +
    [-47, -20, 7, 34].map(function (x) { return '<rect x="' + x + '" y="19" width="19" height="6" rx="3" fill="' + GOLD_T + '"/>'; }).join('') +
    '<circle cx="38" cy="-20" r="10" fill="' + GOLD_S + '"/><circle cx="48" cy="-20" r="10" fill="' + GOLD_H + '" opacity=".85"/></g>';
  var feder = '<path d="M356,266 Q366,206 424,150 Q434,214 378,262Z" fill="' + GOLD + '"/>' +
    '<path d="M357,268 L420,158" stroke="' + GOLD_T + '" stroke-width="2.5" fill="none"/>' +
    '<path d="M376,226 l-12,-6 M388,206 l-13,-7 M400,188 l-12,-7 M392,224 l14,2 M402,204 l14,1" stroke="' + GOLD_T + '" stroke-width="2" fill="none" opacity=".8"/>' +
    '<rect x="343" y="258" width="30" height="10" fill="' + GOLD_H + '"/><path d="M336,292 L340,268 H376 L380,292Z" fill="' + GOLD_S + '"/>';
  var rolle = '<rect x="316" y="226" width="84" height="66" fill="' + GOLD + '"/><rect x="309" y="218" width="98" height="16" rx="8" fill="' + GOLD_H + '"/>' +
    '<path d="M330,250 h40 M330,262 h56 M330,274 h56" stroke="' + GOLD_T + '" stroke-width="3" fill="none"/><path d="M374,250 h12" stroke="' + ROT + '" stroke-width="3"/>';
  el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMaxYMax meet">' + defs + saeule + kapitell +
    st('hoerer', hoerer, true) + st('karte', karte) + st('feder', '<g transform="translate(358 292) scale(.76) translate(-358 -292)">' + feder + '</g>') + st('rolle', rolle) + '<g id="mBueste">' + midas.svg + '</g></svg>';
};
})();
