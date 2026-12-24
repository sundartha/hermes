/* Der Bildschirm nach dem Buchen, nummer.html (gehört zu weg.css). Im Entwurf wird nichts gesendet.
   Zeigt den gebuchten Tarif, kopiert die Nummer und nennt die E-Mail-Adresse, mit der man sich künftig anmeldet.
   „Ändern“ ist für Tippfehler da: Das Konto ist gerade erst entstanden, die Adresse noch nicht bestätigt. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var tarif = (/[?&]tarif=(starter|pro)\b/.exec(location.search) || [])[1];

  var name = $('nrTarif');
  if (name && tarif) name.textContent = tarif === 'starter' ? 'Starter' : 'Pro';

  var k = $('nrKopie'), nr = $('nrNummer'), alt = k && k.textContent, uhr;
  if (k && nr) k.addEventListener('click', function () {
    var was = nr.textContent.replace(/\s/g, '');
    var fertig = function () { k.textContent = window.HERMES_I18N.t('vb.kopiert'); k.classList.add('fertig'); clearTimeout(uhr); uhr = setTimeout(function () { k.textContent = alt; k.classList.remove('fertig'); }, 1800); };
    var vonHand = function () {                       // ohne sichere Verbindung (Vorschau im WLAN) gibt es navigator.clipboard nicht
      var f = document.createElement('textarea'); f.value = was; f.setAttribute('readonly', ''); f.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
      document.body.appendChild(f); f.select(); f.setSelectionRange(0, was.length); try { if (document.execCommand('copy')) fertig(); } catch (_) {} document.body.removeChild(f); k.focus({ preventScroll: true });
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(was).then(fertig, vonHand); else vonHand();
  });

  /* Die E-Mail-Adresse des Kontos. Im Betrieb nennt sie der Server und „Speichern“ ändert sie dort; im Entwurf kommt sie aus der Bezahlansicht. */
  var mail = $('nrMail'), zeile = $('nrZeile'), form = $('nrForm'), feld = $('nrEingabe');
  if (!mail || !form) return;
  try { var mit = sessionStorage.getItem('hermes-mail'); if (mit) mail.textContent = mit; } catch (_) {}
  $('nrAendern').addEventListener('click', function () {
    feld.value = mail.textContent; zeile.hidden = true; form.hidden = false; feld.focus(); feld.select();
  });
  feld.addEventListener('input', function () { form.classList.remove('fehlt'); });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var neu = feld.value.trim();
    if (!neu || !feld.validity.valid) { form.classList.add('fehlt'); feld.focus(); return; }
    mail.textContent = neu; try { sessionStorage.setItem('hermes-mail', neu); } catch (_) {}
    form.hidden = true; zeile.hidden = false; $('nrAendern').focus();
  });
})();
