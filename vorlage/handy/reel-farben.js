/* Ein Tag im Leben von Julius Caesar: drei kleine Filme im Stil der Büsten-Reels.
   Figuren, Hörer, Flügel und Filter kommen unverändert aus dem Reel-Code (reel-parts.js, reel-figur8.js).
   Bewegung weich (Easing), jede Szene läuft als Schleife, nur solange sie im Bild ist. */
(function () {
  'use strict';
  var C = { nacht: '#15130F', stein: '#E8E0D4', ziegel: '#8E6F45', sandgold: '#C8A673', schiefer: '#465C68', creme: '#F2ECE3', marmor: '#F1EEE7' };
  window.Reel = { C: C, col: function (c) { return C[c] || c; }, WING_URL: (window.REEL_BASE||"")+"assets/reel-fluegel.png" };
})();
