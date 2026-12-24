/* Der Hermes-Flügel begleitet die Seite, Fassung 18.
   Er fliegt MIT dem Scrollen: Wo er gerade ist, hängt allein davon ab, wie weit die Seite gescrollt ist. Zwischen zwei
   Landeplätzen gleitet er durchs Fenster und setzt auf, sobald der nächste Platz ins Bild kommt; rückwärts genauso.
   Sein Weg: aus dem Logo auf den Namen des Assistenten, durch die Geschichte (dort führt ihn fahrt.js) und zuletzt an Hermes' Knöchel
   im Abschnitt Schutz. Dort bleibt er: Der Flügel gehört zu Hermes.
   Auf einem Platz sitzt er fest an dessen Kante. Bleibt man unterwegs stehen, schwebt er auf der Stelle.
   Der Flügelschlag folgt dem Bewegungsmodell aus dem Hermes-Animationslabor (ein Bild auf einem Gitter, an der Wurzel
   fest, außen am stärksten gebogen, Spitzen verzögert), hier ohne Bibliothek auf einer kleinen Zeichenfläche. */
(function () {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !matchMedia('(min-width: 1001px)').matches) return;
  var bild0 = new Image();
  bild0.onload = los; bild0.src = 'assets/reel-fluegel.png';

  function los() {
    var IW = bild0.naturalWidth, IH = bild0.naturalHeight, RAND = 170;
    var FUSS = { x: 0.5 * IW, y: 0.96 * IH };            // Punkt, mit dem der Flügel aufsetzt
    var c = document.createElement('canvas'); c.id = 'flug'; c.width = IW + 2 * RAND; c.height = IH + 2 * RAND;
    c.setAttribute('aria-hidden', 'true');
    c.style.width = c.width + 'px'; c.style.height = c.height + 'px';
    c.style.transformOrigin = (RAND + FUSS.x) + 'px ' + (RAND + FUSS.y) + 'px';
    var g = c.getContext('2d');
    var roh = document.createElement('canvas'); roh.width = c.width; roh.height = c.height;
    var gr = roh.getContext('2d');
    document.body.appendChild(c); document.documentElement.classList.add('flug-an');

    /* ── Gitter und Gewichte (wie im Labor: deform.ts) ── */
    var GX = 8, GY = 12, SP = GX + 1, N = SP * (GY + 1);
    var orig = new Float32Array(N * 2), live = new Float32Array(N * 2), gew = new Float32Array(N), gewSp = new Float32Array(N);
    var WX = 0.23 * IW, WY = 0.88 * IH, maxD = 0, i, j;
    for (j = 0; j <= GY; j++) for (i = 0; i <= GX; i++) {
      var k = j * SP + i; orig[k * 2] = i / GX * IW; orig[k * 2 + 1] = j / GY * IH;
      maxD = Math.max(maxD, Math.hypot(orig[k * 2] - WX, orig[k * 2 + 1] - WY));
    }
    var stufe = function (a, b, x) { var t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (k = 0; k < N; k++) {
      var r0 = Math.min(1, Math.hypot(orig[k * 2] - WX, orig[k * 2 + 1] - WY) / (maxD * 0.85));
      gew[k] = Math.pow(r0, 1.7); gewSp[k] = stufe(0.45, 1, r0);
    }
    var drei = [];
    for (j = 0; j < GY; j++) for (i = 0; i < GX; i++) { var e0 = j * SP + i; drei.push([e0, e0 + 1, e0 + SP + 1], [e0, e0 + SP + 1, e0 + SP]); }

    var Z = { flap: 0, bend: 0, comp: 0, tip: 0, wurzel: 0 };
    function verforme() {
      var basis = Z.wurzel * 0.22;
      for (var k = 0; k < N; k++) {
        var w = gew[k], a = basis + Z.flap * 0.26 * w + Z.bend * 0.24 * w * w + Z.tip * 0.22 * gewSp[k];
        var cf = Math.max(0.55, 1 - Z.comp * 0.28 * w), dx = (orig[k * 2] - WX) * cf, dy = (orig[k * 2 + 1] - WY) * cf, co = Math.cos(a), si = Math.sin(a);
        live[k * 2] = WX + dx * co - dy * si; live[k * 2 + 1] = WY + dx * si + dy * co;
      }
    }
    function zeichne(sx, sy, sBlur, sAlpha) {
      gr.setTransform(1, 0, 0, 1, 0, 0); gr.clearRect(0, 0, roh.width, roh.height);
      for (var t = 0; t < drei.length; t++) {
        var d = drei[t], x0 = orig[d[0] * 2], y0 = orig[d[0] * 2 + 1], x1 = orig[d[1] * 2], y1 = orig[d[1] * 2 + 1], x2 = orig[d[2] * 2], y2 = orig[d[2] * 2 + 1];
        var u0 = live[d[0] * 2], v0 = live[d[0] * 2 + 1], u1 = live[d[1] * 2], v1 = live[d[1] * 2 + 1], u2 = live[d[2] * 2], v2 = live[d[2] * 2 + 1];
        var den = x0 * (y1 - y2) + x1 * (y2 - y0) + x2 * (y0 - y1);
        var a = (u0 * (y1 - y2) + u1 * (y2 - y0) + u2 * (y0 - y1)) / den, cc = (u0 * (x2 - x1) + u1 * (x0 - x2) + u2 * (x1 - x0)) / den, e = (u0 * (x1 * y2 - x2 * y1) + u1 * (x2 * y0 - x0 * y2) + u2 * (x0 * y1 - x1 * y0)) / den;
        var b = (v0 * (y1 - y2) + v1 * (y2 - y0) + v2 * (y0 - y1)) / den, dd = (v0 * (x2 - x1) + v1 * (x0 - x2) + v2 * (x1 - x0)) / den, f = (v0 * (x1 * y2 - x2 * y1) + v1 * (x2 * y0 - x0 * y2) + v2 * (x0 * y1 - x1 * y0)) / den;
        var mx = (u0 + u1 + u2) / 3, my = (v0 + v1 + v2) / 3;                // Dreieck einen Hauch größer, damit keine Naht bleibt
        var naht = function (u, v) { var l = Math.hypot(u - mx, v - my) || 1, q = 1 + 1.6 / l; gr.lineTo(RAND + mx + (u - mx) * q, RAND + my + (v - my) * q); };
        gr.save(); gr.setTransform(1, 0, 0, 1, 0, 0); gr.beginPath(); naht(u0, v0); naht(u1, v1); naht(u2, v2); gr.closePath(); gr.clip();
        gr.setTransform(a, b, cc, dd, e + RAND, f + RAND);
        var l0 = Math.max(0, Math.min(x0, x1, x2) - 3), o0 = Math.max(0, Math.min(y0, y1, y2) - 3), l1 = Math.min(IW, Math.max(x0, x1, x2) + 3), o1 = Math.min(IH, Math.max(y0, y1, y2) + 3);
        gr.drawImage(bild0, l0, o0, l1 - l0, o1 - o0, l0, o0, l1 - l0, o1 - o0);
        gr.restore();
      }
      g.clearRect(0, 0, c.width, c.height);
      g.shadowColor = 'rgba(0,0,0,' + sAlpha.toFixed(3) + ')'; g.shadowOffsetX = sx; g.shadowOffsetY = sy; g.shadowBlur = sBlur;
      g.drawImage(roh, 0, 0);
    }

    /* ── Flügelschlag: ein Zyklus des Labor-Presets „Classic“ als Stützpunkte (Zeit, Schlag, Biegung, Stauchung, Spitzen, Auftrieb) ── */
    var TAKT = [[0, 0, 0, 0, 0, 0], [0.12, -0.34, 0.12, 0, 0, -0.08], [0.24, 1, 0.64, 0.5, 0.2, 0.3], [0.36, 0.45, 0.42, 0.3, 0.55, 0.62],
      [0.48, -0.1, 0.2, 0.08, -0.1, 0.7], [0.56, 0.2, 0.27, 0.15, -0.26, 0.55], [0.64, 0.5, 0.34, 0.22, 0.22, 0.4], [1, 0, 0, 0, 0, 0]];
    function takt(ph, n) {
      for (var i = 1; i < TAKT.length; i++) if (ph <= TAKT[i][0]) {
        var a = TAKT[i - 1], b = TAKT[i], t = (ph - a[0]) / (b[0] - a[0]); t = t * t * (3 - 2 * t);
        return a[n] + (b[n] - a[n]) * t;
      }
      return 0;
    }

    /* ── Landeplätze: Element, Fußpunkt im Element (0 bis 1), Flügelbreite, Neigung ── */
    var q = function (s) { return document.querySelector(s); };
    var u = function () { return Math.min(innerHeight, 0.62 * innerWidth) / 100; };
    var VERH = IH / IW;
    var PLAETZE = [
      ['#kiName', 0.985, function () { var k = (document.getElementById('ki') || {}).dataset; k = k && k.ki; return k === 'openai' ? 0.2 : k === 'gemini' ? 0.2 : 0.37; }, function () { return 6.4 * u(); }, 12],   // sitzt auf dem letzten Buchstaben des Assistenten-Namens, ohne ihn zu verdecken
      /* Hermes' Knöchel: ein Punkt mit 6 Einheiten Durchmesser in der Zeichnung (index.html). Der Flügel ist dort 80 Einheiten breit
         und sitzt genau wie der feste Flügel, der ohne Flug an dieser Stelle steht. */
      ['[data-sitz="hermes"]', 3.23, 3.34, function (r) { return r.width / 6 * 80; }, 22]
    ];
    var elemente = [];
    function sammle() {
      elemente = [];
      PLAETZE.forEach(function (p) { [].forEach.call(document.querySelectorAll(p[0]), function (el) { elemente.push({ el: el, p: p }); }); });
    }
    sammle(); setInterval(sammle, 2500);
    function plaetze() {
      var l = [];
      for (var i = 0; i < elemente.length; i++) {
        var r = elemente[i].el.getBoundingClientRect(), p = elemente[i].p; if (!r.width || elemente[i].el.closest('[data-weg]')) continue;
        var w = typeof p[3] === 'function' ? p[3](r) : (p[3] || r.width);
        l.push({ el: elemente[i].el, x: r.left + r.width * p[1], y: r.top + r.height * (typeof p[2] === 'function' ? p[2]() : p[2]), w: w, rot: p[4] });
      }
      return l;   // Reihenfolge wie auf der Seite; nicht nach Höhe sortieren, weil Titel und Film an derselben Stelle stehen
    }
    /* Er startet als der Flügel im Logo oben links: Dort sitzt er zuerst genau auf dem (ausgeblendeten) Logo-Flügel, hebt ab und fliegt
       auf den Namen des Assistenten. Das Logo rückt danach bündig nach links – es ist immer nur ein Flügel im Bild. */
    var logoFl = q('#e-innen .marke img'), startL = null;
    function anflug(Z) {
      if (logoFl && (!startL || auftakt <= 0)) { var lr = logoFl.getBoundingClientRect(); if (lr.width) startL = { x: lr.left + lr.width * 0.5 + scrollX, y: lr.bottom + scrollY, w: lr.width, rot: -8 }; }
      return startL ? { x: startL.x - scrollX, y: startL.y - scrollY, w: startL.w, rot: startL.rot } : { x: Z.x + 0.2 * innerWidth, y: -40, w: Z.w * 0.7, rot: 26 };
    }

    var mix = function (a, b, p) { return a + (b - a) * p; };
    var weich = function (p) { return p * p * (3 - 2 * p); };
    var start = performance.now(), zuletzt = start, TS = null, auftakt = 0, phase = 0, gelandet = -1e9, warLuft = false;
    var px = 0, py = 0, vS = 0, vxS = 0, bildNr = 0, altKey = '';

    var kx = null, ky = 0, hopT = -1e9;                 // Platz auf dem Namen: weich nachgeführt, weil der Name die Breite wechselt
    addEventListener('saal-ki', function () { hopT = performance.now(); });

    var tagSec = document.getElementById('tag');

    function bild(now) {
      requestAnimationFrame(bild);
      if (document.hidden) { zuletzt = now; return; }
      var dt = Math.min(0.05, (now - zuletzt) / 1000); zuletzt = now; bildNr++;
      var h = innerHeight, s = scrollY, ps = plaetze(), n = ps.length; if (!n) return;

      if (ps[0].el.id === 'kiName') {
        var K = ps[0], fk = 1 - Math.exp(-dt * 6);
        if (kx === null) { kx = K.x; ky = K.y + s; }
        kx += (K.x - kx) * fk; ky += (K.y + s - ky) * fk; K.x = kx; K.y = ky - s;
      }

      /* 1. Wo auf dem Weg ist der Flügel? T = Nummer des Platzes, dazwischen der Flug. Hängt nur vom Scrollstand ab. */
      var T = 0, ende = -1e9, ANKUNFT = Math.min(0.74 * h, h - 70), MIN = 0.3 * h;
      for (var i = 0; i < n - 1; i++) {
        var ab = ps[i].y + s - (ps[i].w * VERH + 34), an = ps[i + 1].y + s - ANKUNFT;   // ab: Platz verlässt oben das Bild; an: nächster kommt unten herein
        if (an - ab < MIN) { var m = (an + ab) / 2; ab = m - MIN / 2; an = m + MIN / 2; }
        ab = Math.max(ab, ende + 40); an = Math.max(an, ab + MIN * 0.6); ende = an;
        if (s >= an) { T = i + 1; continue; }
        if (s > ab) T = i + (s - ab) / (an - ab);
        break;
      }
      if (TS === null) TS = T;
      TS += (T - TS) * (1 - Math.exp(-dt * 5.5)); if (Math.abs(T - TS) < 0.0006) TS = T;   // weich hinterher, damit einzelne Scroll-Rucke nicht durchschlagen

      /* 2. Ort, Größe, Neigung aus T */
      var a = Math.min(n - 1, Math.floor(TS)), b = Math.min(n - 1, a + 1), p = TS - a, e = weich(p), bogenP = Math.sin(Math.PI * p);
      var luft = Math.min(1, 2.4 * bogenP), A = ps[a], B = ps[b];
      var grenze = function (P) { var oben = P.w * VERH + 14, k = Math.min(1, luft * 3); return mix(P.y, Math.max(oben, Math.min(h - 24, P.y)), k); };
      var ay = grenze(A), by = grenze(B), d = Math.hypot(B.x - A.x, by - ay);
      var x = mix(A.x, B.x, e), y = mix(ay, by, e) - bogenP * Math.max(18, Math.min(110, d * 0.16)), br = mix(A.w, B.w, e), rot = mix(A.rot, B.rot, e);

      /* Wechselt der Assistent, hebt der Flügel kurz ab und setzt auf dem neuen Namen wieder auf */
      var hq = (now - hopT) / 1050;
      if (hq < 1 && TS < 0.04 && auftakt >= 1) { var hb = Math.sin(Math.PI * hq); y -= hb * 0.42 * br; luft = Math.max(luft, 0.75 * hb); }

      /* Auftakt: von oben rechts herein auf den Namen des Assistenten */
      if (auftakt < 1) {
        if (auftakt > 0 || s > 6 || now - start > 900) { auftakt = Math.min(1, auftakt + dt / 1.7); document.documentElement.classList.add('flug-los'); }
        var L = anflug(ps[0]);
        if (auftakt <= 0) { x = L.x; y = L.y; br = L.w; rot = L.rot; } else { var qe = weich(auftakt), qb = Math.sin(Math.PI * auftakt); x = mix(L.x, x, qe); y = mix(L.y, y, qe) - qb * 70; br = mix(L.w, br, qe); rot = mix(L.rot, rot, qe); luft = Math.max(luft, Math.min(1, 2.4 * qb)); }
      }

      /* Im Abschnitt «Ein Tag» führt die Geschichte den Flügel: fahrt.js nennt Ort, Größe, Neigung und ob er fliegt oder sitzt */
      var ov = window.HermesFahrt ? window.HermesFahrt(now) : null;
      if (ov && ov.g > 0) { var og = weich(ov.g); x = mix(x, ov.x, og); y = mix(y, ov.y, og); br = mix(br, ov.w, og); rot = mix(rot, ov.rot, og); luft = Math.max(mix(luft, ov.luft, og), Math.min(1, 2.4 * Math.sin(Math.PI * ov.g))); }

      /* 3. Tempo → Schlagtakt und Schräglage */
      var vx = (x - px) / (dt || 0.016), vy = (y - py) / (dt || 0.016); px = x; py = y;
      var f = 1 - Math.exp(-dt * 8); vS += (Math.min(1600, Math.hypot(vx, vy)) - vS) * f; vxS += (Math.max(-1200, Math.min(1200, vx)) - vxS) * f;
      var inLuft = luft > 0.02;
      if (inLuft) phase = (phase + dt * (1.05 + Math.min(1, vS / 700) * 1.0)) % 1;
      else if (phase > 0) { phase += dt * 1.7; if (phase >= 1) phase = 0; }                 // den begonnenen Schlag zu Ende führen
      if (warLuft && !inLuft) gelandet = now; warLuft = inLuft;
      var seit = now - gelandet, wipp = seit < 1100 ? Math.exp(-seit / 200) * Math.cos(seit / 64) : 0;
      var ruhe = (!inLuft && phase === 0) ? 0.5 - 0.5 * Math.cos((now - start) / 1000 * 2 * Math.PI / 3.6) : 0;   // sitzt: atmet ganz leicht
      var st = Math.max(luft, phase > 0 ? 0.6 : 0);
      Z.flap = takt(phase, 1) * st + 0.07 * ruhe + 0.34 * wipp; Z.bend = takt(phase, 2) * st + 0.06 * ruhe + 0.12 * wipp;
      Z.comp = takt(phase, 3) * st; Z.tip = takt(phase, 4) * st - 0.2 * wipp; Z.wurzel = 0;
      var hub = takt(phase, 5) * st;
      rot += luft * Math.max(-17, Math.min(17, vxS * 0.035)) + 9 * wipp;
      var schwebe = luft * Math.sin((now - start) / 520) * 3.5;
      var gross = 1 + 0.2 * luft, kk = br / IW * gross;
      c.style.transform = 'translate(' + (x - RAND - FUSS.x).toFixed(1) + 'px,' + (y - RAND - FUSS.y - hub * br * 0.11 + schwebe).toFixed(1) + 'px) rotate(' + rot.toFixed(2) + 'deg) scale(' + kk.toFixed(4) + ')';

      if (ov && ov.g > 0) ov.nach(x, y - hub * br * 0.11 + schwebe, rot, br * gross);

      /* 4. Zeichnen: im Flug jedes Bild, im Sitzen nur gelegentlich */
      var ruhig = !inLuft && phase === 0 && seit > 1100;
      if (ruhig && bildNr % 4) return;
      var mass = Math.max(0.5, Math.min(3.2, br / 64)), sxB = (5 + 12 * luft) * mass, syB = (6 + 22 * luft) * mass, w = -rot * Math.PI / 180;
      var sx = (sxB * Math.cos(w) - syB * Math.sin(w)) / kk, sy = (sxB * Math.sin(w) + syB * Math.cos(w)) / kk;
      var key = ruhig ? [Z.flap.toFixed(3), sx.toFixed(0), sy.toFixed(0)].join() : '';
      if (ruhig && key === altKey) return; altKey = key;
      verforme(); zeichne(sx, sy, 4 * luft / kk, 0.24 - 0.09 * luft);
    }
    requestAnimationFrame(bild);
  }
})();
