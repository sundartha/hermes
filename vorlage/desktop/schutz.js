/* Abschnitt 3: Schutz – das Bild steht still. Beim ersten Erscheinen läuft einmal ab: Der Fremde fragt, die Hand greift langsam in Hermes'
   Tasche und kommt leer heraus, Hermes antwortet (Ablauf in schutz.css). Auf schmalen Fenstern stellt das Skript den hohen Ausschnitt ein.
   Ohne Skript oder mit „weniger Bewegung“ steht sofort der Endzustand da. */
(function () {
  var f = document.querySelector('.sw-szene'), b = f && f.querySelector('.sw-bild');
  if (!f || !b) return;
  var schmal = matchMedia('(max-width: 760px)');
  function ausschnitt() {
    f.classList.toggle('sw-hoch', schmal.matches);
    b.setAttribute('viewBox', schmal.matches ? '0 0 800 980' : '-450 250 1700 730');
  }
  ausschnitt();
  if (schmal.addEventListener) schmal.addEventListener('change', ausschnitt); else if (schmal.addListener) schmal.addListener(ausschnitt);

  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  f.classList.add('sw-wartet');
  var io = new IntersectionObserver(function (es) {
    if (es.some(function (e) { return e.isIntersecting; })) { f.classList.add('sw-da'); io.disconnect(); }
  }, { threshold: 0.6 });
  io.observe(f);
})();
