/* „Assistenten verbinden“: öffnet die Auswahlkarte. Für andere KIs lässt sich der Auftrag kopieren. */
(function () {
  var d = document.getElementById('vb'); if (!d || !d.showModal) return;
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-verbinden]')) d.showModal();
    else if (e.target === d || e.target.closest('[data-zu]')) d.close();
  });
  var k = document.getElementById('vb-kopie');
  k.addEventListener('click', function () {
    var t = document.getElementById('vb-prompt').textContent, TX = window.HERMES_I18N.t, fertig = function () { k.textContent = TX('vb.kopiert'); setTimeout(function () { k.textContent = TX('vb.kopieren'); }, 1800); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(fertig, fertig); else fertig();
  });
})();
