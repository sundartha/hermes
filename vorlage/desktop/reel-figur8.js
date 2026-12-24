/* figur8.js – Aphrodite (Fassung 8): neue Büste im Stil der Serie, trägt sich über P.CH in P.character ein.
   Strenges Profil nach rechts (wie alle Figuren), heller Marmor, klassisch-griechische Frisur: Mittelscheitel, Wellen nach hinten,
   Haarknoten im Nacken, Band, Ohrring; Chiton mit goldener Spange. Alles Papierflächen mit Schatten, keine Verläufe. */
(function () {
'use strict';
var P = window.Parts, E = P.EAR, f2 = function (n) { return +(+n).toFixed(2); };
var SAND = '#C8A673', SAND_L = '#DCC393', GOLD_D = '#8E6F45', CREME = '#F2ECE3', NACHT = '#15130F';
var NUM2 = /(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g;
P.CH.aphrodite = {
  label: 'APHRODITE', size: 0.92, ped: 0.7, tilt: 0, ear: false,
  fh: 'M326,326 L347,388 L358,414 L363,427',
  nose: ' L381,458 L394,484 Q401,497 393,505 L384,508 Q379,505 376,509 L373,513',
  low: ' L380,521 L389,529 L387,536 L372,539 L384,545 L388,553 Q384,559 374,560 L366,565 Q382,576 376,596 Q368,610 348,614 L320,620 Q306,656 312,700',
  back: ' Q150,650 166,552 Q60,466 140,366 C160,262 290,256 326,326Z',
  zig: [[363, 427], [354, 437], [361, 447], [352, 457], [359, 467], [351, 478], [358, 489], [354, 499], [364, 506], [373, 513]],
  brk: [[363, 427], [344, 444], [340, 470], [344, 494], [358, 508], [373, 513]],
  ala: 'M392,506 Q378,510 375,498 Q376,488 387,488 Q381,493 383,499 Q386,505 392,506Z',
  hair: function () {
    var outer = [[344, 366], [338, 328], [320, 290], [288, 264], [246, 250], [204, 250], [162, 264], [126, 294], [100, 336], [84, 384], [78, 436], [80, 488], [92, 534], [116, 566], [148, 584], [172, 570]];
    var inner = [[188, 524], [194, 480], [210, 444], [236, 424], [262, 404], [300, 384], [338, 372]];
    var hair = P.EAR.hairD(outer, inner, -0.07);
    var waves = '<path d="M330,336 Q290,284 214,266 M322,314 Q270,268 196,262 M316,380 Q262,340 176,332 M290,392 Q226,366 140,392 M256,408 Q190,404 112,456 M196,284 Q148,312 122,366 M186,520 Q150,500 100,500 M222,268 Q276,276 318,314" fill="none" stroke="' + GOLD_D + '" stroke-width="3.2" stroke-linecap="round" opacity=".9"/>';
    var band = '<path d="M342,358 Q240,316 112,380" fill="none" stroke="' + GOLD_D + '" stroke-width="15" stroke-linecap="round"/><path d="M342,358 Q240,316 112,380" fill="none" stroke="' + CREME + '" stroke-width="10" stroke-linecap="round"/>';
    var tails = '<path d="M112,378 L74,430 L90,432 L84,452 L124,390Z M108,388 L92,468 L104,462 L108,478 L126,394Z" fill="' + CREME + '" stroke="' + GOLD_D + '" stroke-width="1.6"/>';
    var bun = '<g filter="url(#sh)"><circle cx="92" cy="528" r="46" fill="' + SAND_L + '"/></g>' +
      '<path d="M92,528 m0,-30 a30,30 0 1 1 -8,58 a18,18 0 1 1 20,-34 a9,9 0 1 1 -9,14" fill="none" stroke="' + GOLD_D + '" stroke-width="3.4" stroke-linecap="round"/>' +
      '<path d="M54,508 Q92,574 138,520" fill="none" stroke="' + SAND + '" stroke-width="9" stroke-linecap="round"/><path d="M54,508 Q92,574 138,520" fill="none" stroke="' + GOLD_D + '" stroke-width="2.4" stroke-linecap="round" opacity=".7"/>';
    var ear = '<g filter="url(#sh)"><g filter="url(#marble)"><path d="' + E.D + '" fill="#E1DBCF"/></g></g><path d="' + E.IN + '" fill="#A39C90" opacity=".6"/>' +
      '<circle cx="233" cy="514" r="6" fill="' + SAND + '" stroke="' + GOLD_D + '" stroke-width="1.6"/><circle cx="233" cy="530" r="6.4" fill="' + CREME + '" stroke="' + GOLD_D + '" stroke-width="1.8"/>';
    var chiton = '<g filter="url(#marble)"><path d="M132,716 Q228,734 312,700 Q318,724 350,738 Q394,758 398,802 L394,828 L96,828 Q80,786 102,750 Q114,728 132,716Z" fill="#E4DED1"/></g>' +
      '<path d="M150,742 Q210,790 196,828 M190,736 Q250,792 246,828 M246,730 Q292,786 300,828 M120,760 Q150,800 142,828" fill="none" stroke="#B9B19F" stroke-width="3.4" stroke-linecap="round"/>' +
      '<path d="M132,716 Q228,734 312,700 Q318,724 350,738" fill="none" stroke="' + SAND + '" stroke-width="7" stroke-linecap="round"/>' +
      '<path d="M356,750 Q342,792 360,828 M340,742 Q324,790 332,828" fill="none" stroke="#B9B19F" stroke-width="3.4" stroke-linecap="round"/>' +
      '<g filter="url(#sh)"><circle cx="352" cy="744" r="11" fill="' + SAND + '" stroke="' + GOLD_D + '" stroke-width="2.4"/></g><circle cx="352" cy="744" r="4" fill="' + GOLD_D + '"/>';
    return { under: chiton, over: '<g filter="url(#sh)"><path d="' + hair + '" fill="' + SAND_L + '"/></g>' + waves + ear + '<g filter="url(#sh)">' + tails + band + '</g>' + bun };
  }
};

/* Cleopatra (Anruferporträt): Profil wie Aphrodite, aber gestreiftes Kopftuch (Nemes) in Gold/Türkis, schwarzer Pagenkopf, Uräus-Schlange, Lidstrich-Flügel, breiter goldener Halskragen */
var TURQ = '#2F8F9B';
P.CH.cleopatra = {
  label: 'CLEOPATRA', size: 0.92, ped: 0.7, tilt: 0, ear: false,
  fh: P.CH.aphrodite.fh, nose: P.CH.aphrodite.nose, low: P.CH.aphrodite.low, back: P.CH.aphrodite.back, zig: P.CH.aphrodite.zig, brk: P.CH.aphrodite.brk, ala: P.CH.aphrodite.ala,
  hair: function () {
    var outer = [[346, 360], [340, 326], [322, 288], [290, 262], [246, 248], [200, 250], [156, 268], [120, 302], [96, 350], [84, 410], [82, 470], [90, 540], [104, 610], [124, 670]];
    var inner = [[214, 650], [206, 560], [208, 480], [224, 440], [250, 418], [284, 398], [318, 384], [340, 374]];
    var cloth = P.EAR.hairD(outer, inner, -0.05), st = '', y;
    for (y = 236; y < 700; y += 24) st += '<rect x="60" y="' + y + '" width="320" height="11" fill="' + TURQ + '"/>';
    var nemes = '<defs><clipPath id="nemesClip"><path d="' + cloth + '"/></clipPath></defs><g filter="url(#sh)"><path d="' + cloth + '" fill="' + SAND + '"/></g><g clip-path="url(#nemesClip)">' + st + '</g>' +
      '<path d="' + cloth + '" fill="none" stroke="' + GOLD_D + '" stroke-width="3"/>';
    var band = '<path d="M346,364 Q246,322 120,372" fill="none" stroke="' + GOLD_D + '" stroke-width="15" stroke-linecap="round"/><path d="M346,364 Q246,322 120,372" fill="none" stroke="' + SAND + '" stroke-width="10" stroke-linecap="round"/>';
    var bob = '<path d="M252,430 Q226,470 230,524 L256,518 Q250,476 264,440Z" fill="' + NACHT + '"/><path d="M340,376 L306,388 L338,398Z" fill="' + NACHT + '"/>';
    var cobra = '<g filter="url(#sh)"><path d="M350,356 Q338,344 342,326 Q350,306 358,322 Q364,342 356,356Z" fill="' + SAND + '" stroke="' + GOLD_D + '" stroke-width="2.4"/><ellipse cx="348" cy="332" rx="8" ry="13" fill="' + SAND + '" stroke="' + GOLD_D + '" stroke-width="2.4"/><circle cx="352" cy="312" r="6" fill="' + SAND + '" stroke="' + GOLD_D + '" stroke-width="2.4"/></g><circle cx="354" cy="311" r="1.8" fill="' + NACHT + '"/>';
    var kohl = '<path d="M396,388 L452,356 L424,402 L410,424Z" fill="' + NACHT + '"/>';
    var ear = '<g filter="url(#sh)"><g filter="url(#marble)"><path d="' + E.D + '" fill="#E1DBCF"/></g></g><path d="' + E.IN + '" fill="#A39C90" opacity=".6"/><circle cx="233" cy="516" r="7" fill="' + SAND + '" stroke="' + GOLD_D + '" stroke-width="1.8"/><circle cx="233" cy="534" r="6" fill="' + TURQ + '"/>';
    var collar = '<g filter="url(#marble)"><path d="M120,712 Q230,764 350,738 Q394,758 398,802 L394,828 L96,828 Q80,786 102,750 Q114,728 120,712Z" fill="' + SAND + '"/></g>' +
      '<path d="M132,736 Q232,786 372,754" fill="none" stroke="' + TURQ + '" stroke-width="15" stroke-linecap="round"/><path d="M146,764 Q238,812 384,782" fill="none" stroke="' + CREME + '" stroke-width="9" stroke-dasharray="3 11" stroke-linecap="round"/>' +
      '<path d="M118,716 Q230,768 352,740" fill="none" stroke="' + GOLD_D + '" stroke-width="4"/><path d="M108,800 Q240,846 392,806" fill="none" stroke="' + GOLD_D + '" stroke-width="4"/>';
    return { under: collar, over: nemes + bob + ear + band + cobra + kohl };
  }
};
P.CHARACTERS = Object.keys(P.CH);
})();
