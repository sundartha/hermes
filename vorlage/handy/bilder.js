/* Bilder der Handy-Seite. Jedes Bild liegt genau einmal vor.
   Die Bilder des Startbildschirms stehen im HTML, damit das erste Bild der Seite sofort vollständig ist. Alle anderen stehen hier:
   In der gebauten Einzeldatei legt bauen.py sie als Daten in window.HERMES_BILDER. Aus jedem wird einmal eine kurze Adresse im Speicher,
   die beliebig viele Stellen benutzen (eine Büste steht in der Geschichte bis zu viermal). Ungebaut zeigt dieselbe Funktion auf assets/.

   Benutzung: window.HermesBild('caesar') gibt die Adresse. Ein <img data-bild="caesar"> und ein <image data-bild="fluegel"> in einer Zeichnung bekommen sie von selbst. */
window.HermesBild = (function () {
  var DATEI = { caesar: 'bueste-caesar.png', marcus: 'bueste-marcus.png', socrates: 'bueste-socrates.png', napoleon: 'bueste-napoleon.png',
    aphrodite: 'bueste-aphrodite.png', cleopatra: 'bueste-cleopatra.png', alexander: 'bueste-alexander.png', fluegel: 'fluegel-gross.png' };
  var IM_HTML = { caesar: '.caesar img', fluegel: '#flug-quelle' };      // diese zwei stehen schon für den Startbildschirm in der Seite
  var daten = window.HERMES_BILDER || {}, fertig = {};
  function ausDaten(d) {
    try {
      var k = d.indexOf(','), art = d.slice(5, d.indexOf(';')), roh = atob(d.slice(k + 1)), n = roh.length, a = new Uint8Array(n);
      while (n--) a[n] = roh.charCodeAt(n);
      return URL.createObjectURL(new Blob([a], { type: art }));
    } catch (e) { return d; }
  }
  function bild(name) {
    if (fertig[name]) return fertig[name];
    var d = daten[name], el = !d && IM_HTML[name] && document.querySelector(IM_HTML[name]), q = el && (el.getAttribute('src') || '');
    if (q && q.slice(0, 5) === 'data:') d = q;
    return (fertig[name] = d ? ausDaten(d) : (q || 'assets/' + DATEI[name]));
  }
  [].forEach.call(document.querySelectorAll('img[data-bild]'), function (b) { b.src = bild(b.getAttribute('data-bild')); });
  [].forEach.call(document.querySelectorAll('image[data-bild]'), function (b) { b.setAttribute('href', bild(b.getAttribute('data-bild'))); });   // Bilder in Zeichnungen (SVG)
  return bild;
})();
