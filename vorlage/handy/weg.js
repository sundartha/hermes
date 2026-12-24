/* Buchungsweg, die zwei kurzen Seiten (gehört zu weg.css). Im Entwurf wird nichts gesendet.
   anmelden.html: „Weiter“ führt mit dem mitgebrachten Tarif in die Bezahlansicht, ohne Tarif in den eigenen Bereich.
   nummer.html:   zeigt den gebuchten Tarif und kopiert die Nummer. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var tarif = (/[?&]tarif=(starter|pro)\b/.exec(location.search) || [])[1];

  var form = $('anForm');
  if (form) form.addEventListener('submit', function (e) {
    e.preventDefault();
    location.href = tarif ? 'bezahlen.html?tarif=' + tarif : 'dashboard.html';
  });

  var name = $('nrTarif');
  if (name && tarif) name.textContent = tarif === 'starter' ? 'Starter' : 'Pro';

  var k = $('nrKopie'), nr = $('nrNummer'), alt = k && k.textContent, uhr;
  if (k && nr) k.addEventListener('click', function () {
    var was = nr.textContent.replace(/\s/g, '');
    var fertig = function () { k.textContent = k.getAttribute('data-fertig'); k.classList.add('fertig'); clearTimeout(uhr); uhr = setTimeout(function () { k.textContent = alt; k.classList.remove('fertig'); }, 1800); };
    var vonHand = function () {                       // ohne sichere Verbindung (Vorschau im WLAN) gibt es navigator.clipboard nicht
      var f = document.createElement('textarea'); f.value = was; f.setAttribute('readonly', ''); f.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
      document.body.appendChild(f); f.select(); f.setSelectionRange(0, was.length); try { if (document.execCommand('copy')) fertig(); } catch (_) {} document.body.removeChild(f); k.focus({ preventScroll: true });
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(was).then(fertig, vonHand); else vonHand();
  });
})();
