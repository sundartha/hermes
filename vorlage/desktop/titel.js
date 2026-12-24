/* Auftakt von Abschnitt 2. Der Titel steigt einmal zeilenweise hinter einer Kante hervor, wenn er ins Bild kommt.
   Breite Fenster: Der Abschnitt steht still, während man scrollt. Der Titel wird dabei klein und rückt als Überschrift
   an den oberen Rand, darunter erscheint die Szene. Alles hängt am Scrollstand, vor und zurück. */
(function () {
  var sec = document.getElementById('tag'), k = document.getElementById('tg-auftakt'), t = k && k.querySelector('h2'), g = document.getElementById('tg-grid');
  if (!t || !g) return;
  if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { if (e[0].isIntersecting) k.classList.add('da'); }, { threshold: 0.45 }).observe(k); else k.classList.add('da');
  var breit = matchMedia('(min-width: 1001px)');
  var kl = function (x) { return Math.max(0, Math.min(1, x)); }, st = function (x) { x = kl(x); return x * x * x * (x * (x * 6 - 15) + 10); }, alt = '';
  function setz() {
    if (!breit.matches) { if (alt) { alt = ''; t.style.cssText = ''; g.style.cssText = ''; g.removeAttribute('data-weg'); } return; }
    var r = sec.getBoundingClientRect(), h = innerHeight, q = kl(-r.top / (0.6 * h));          // 0 = Titel steht groß, 1 = Szene steht
    var e = st(q / 0.8), da = st((q - 0.45) / 0.55);
    var rand = (h - g.offsetHeight) / 2, oben = rand / 2 + 4, ziel = Math.min(0.3, Math.max(0.12, (rand - 34) / t.offsetHeight));   // der kleine Titel passt in den Rand über der Szene
    var gl = g.getBoundingClientRect().left, nachLinks = (gl + t.offsetWidth * ziel / 2 - innerWidth / 2) * e;   // klein steht er linksbündig über der Szene
    var s = [(1 + (ziel - 1) * e).toFixed(4), (-(h / 2 - oben) * e).toFixed(1), da.toFixed(3), ((1 - da) * 28).toFixed(1), nachLinks.toFixed(1)].join();
    if (s === alt) return; alt = s; s = s.split(',');
    t.style.transform = 'translate(' + s[4] + 'px,' + s[1] + 'px) scale(' + s[0] + ')';
    g.style.opacity = s[2]; g.style.transform = +s[2] < 1 ? 'translateY(' + s[3] + 'px)' : 'none'; g.style.visibility = +s[2] ? '' : 'hidden';
    if (da < 0.5) g.setAttribute('data-weg', ''); else g.removeAttribute('data-weg');         // solange die Szene nicht da ist, landet der Flügel dort nicht
  }
  addEventListener('scroll', setz, { passive: true }); addEventListener('resize', setz); setz();
})();
