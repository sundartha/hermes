/* Einstieg der Desktop-Startseite: Name des anrufenden Assistenten in der Überschrift und die Größe des Handys. Lädt vor handy.js. */

/* Einstieg: Alle paar Sekunden ruft ein anderer Assistent an. Logo und Name in der Überschrift und das Handy wechseln gemeinsam, „Dein“ bleibt stehen; die Knöpfe bleiben stehen. */
(function () {
  var NAME = { claude: 'Claude', openai: 'ChatGPT', gemini: 'Gemini', muse: 'Muse' };
  var BUNT = { claude: 'assets/logo-claude-farbe.svg', openai: 'assets/logo-openai.svg', gemini: 'assets/logo-gemini-farbe.svg', muse: 'assets/logo-muse.svg' };
  var $ = function (id) { return document.getElementById(id); }, erst = true;
  function setz(ki) {
    $('ki').dataset.ki = ki; $('kiName').textContent = NAME[ki]; $('kiLogo').src = BUNT[ki];
    [].forEach.call(document.querySelectorAll('.e-buehne .hy [data-ki]'), function (el) { el.classList.toggle('an', el.dataset.ki === ki); });
  }
  window.addEventListener('saal-ki', function (e) {
    var ki = e.detail[0], el = $('ki');   // nur Logo und Name wechseln, „Dein“ bleibt stehen
    if (erst || !el.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { erst = false; setz(ki); return; }
    el.animate([{ opacity: 1, transform: 'none', filter: 'blur(0)' }, { opacity: 0, transform: 'translateY(-.16em)', filter: 'blur(8px)' }], { duration: 340, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' }).finished.then(function () {
      setz(ki);
      el.animate([{ opacity: 0, transform: 'translateY(.2em)', filter: 'blur(8px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: 720, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' });
    });
  });
})();

/* Der Einstieg passt immer ganz in ein Fenster: das Handy wird mit der Einheit --u mitskaliert. */
(function () {
  function mass() { var u = Math.min(innerHeight, 0.62 * innerWidth) / 100; document.documentElement.style.setProperty('--hz', Math.max(0.45, Math.min(1, 50 * u / 586)).toFixed(3)); }
  addEventListener('resize', mass); mass();
})();
