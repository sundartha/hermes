/* Der Hermes-Flügel auf der Handy-Seite. Flügelschlag, Flugweg und Landung stammen aus fluegel.js der Desktop-Seite (Fassung 18),
   hier mit vier Landeplätzen: dem Namen des Assistenten in der Überschrift und dem Titel der Geschichte; nach der Geschichte dem Wort „Hermes.“
   im Schlusssatz und zuletzt Hermes' Knöchel im Abschnitt danach. Dort bleibt er: Hermes hat keinen eigenen Flügel.

   Er sitzt zuerst als Flügel im Logo oben links, hebt ab, sobald das Handy klingelt, und landet auf dem letzten Buchstaben des Namens.
   Wechselt der Assistent, hebt er kurz ab und setzt auf dem neuen Namen wieder auf. Beim Scrollen fliegt er MIT: Wo er ist, hängt allein
   davon ab, wie weit die Seite gescrollt ist. Bleibt man unterwegs stehen, schwebt er auf der Stelle.

   Die Zeichenfläche liegt in der Seite (nicht am Bildschirm festgeklebt), weil Safari sonst die Flächen hinter Uhr und Adressleiste einfärbt.
   Alle Orte sind Maße von <main>; so stimmt es auch im verkleinerten Rahmen am Rechner. */
(function () {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || /[?&]still\b/.test(location.search)) return;
  var W = document.querySelector('main'), rahmen = document.querySelector('.rahmen'), logoFl = document.querySelector('.kopf .marke img');
  if (!W || !logoFl) return;
  var imRahmen = matchMedia('(min-width:560px)');
  var bild0 = new Image();
  bild0.onload = los; bild0.src = window.HermesBild('fluegel');   // bilder.js: dasselbe Bild wie am Schluss der Seite

  function los() {
    /* Der Flügel ist auf dem Handy höchstens 60 px breit: Die halbe Auflösung des Bildes genügt und spart Rechenzeit */
    var quelle = document.createElement('canvas');
    quelle.width = Math.round(bild0.naturalWidth / 2); quelle.height = Math.round(bild0.naturalHeight / 2);
    quelle.getContext('2d').drawImage(bild0, 0, 0, quelle.width, quelle.height);
    var IW = quelle.width, IH = quelle.height, RAND = 85, Q = 2;      // Q: Die Zeichenfläche liegt in halber Größe in der Seite, damit sie nie über deren Rand ragt
    var FUSS = { x: 0.5 * IW, y: 0.96 * IH };                         // Punkt, mit dem der Flügel aufsetzt
    var c = document.createElement('canvas'); c.id = 'flug'; c.className = 'tor'; c.width = IW + 2 * RAND; c.height = IH + 2 * RAND;
    c.setAttribute('aria-hidden', 'true');
    c.style.width = c.width / Q + 'px'; c.style.height = c.height / Q + 'px';
    c.style.transformOrigin = ((RAND + FUSS.x) / Q) + 'px ' + ((RAND + FUSS.y) / Q) + 'px';
    var g = c.getContext('2d');
    var roh = document.createElement('canvas'); roh.width = c.width; roh.height = c.height;
    var gr = roh.getContext('2d');
    W.appendChild(c); document.documentElement.classList.add('flug-an');

    /* ── Gitter und Gewichte (wie am Desktop): an der Wurzel fest, außen am stärksten gebogen, Spitzen verzögert ── */
    var GX = 8, GY = 12, SP = GX + 1, N = SP * (GY + 1);
    var orig = new Float32Array(N * 2), live = new Float32Array(N * 2), gew = new Float32Array(N), gewSp = new Float32Array(N);
    var WX = 0.23 * IW, WY = 0.88 * IH, maxD = 0, i, j, k;
    for (j = 0; j <= GY; j++) for (i = 0; i <= GX; i++) {
      k = j * SP + i; orig[k * 2] = i / GX * IW; orig[k * 2 + 1] = j / GY * IH;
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
        var naht = function (u, v) { var l = Math.hypot(u - mx, v - my) || 1, q = 1 + 1.2 / l; gr.lineTo(RAND + mx + (u - mx) * q, RAND + my + (v - my) * q); };
        gr.save(); gr.setTransform(1, 0, 0, 1, 0, 0); gr.beginPath(); naht(u0, v0); naht(u1, v1); naht(u2, v2); gr.closePath(); gr.clip();
        gr.setTransform(a, b, cc, dd, e + RAND, f + RAND);
        var l0 = Math.max(0, Math.min(x0, x1, x2) - 2), o0 = Math.max(0, Math.min(y0, y1, y2) - 2), l1 = Math.min(IW, Math.max(x0, x1, x2) + 2), o1 = Math.min(IH, Math.max(y0, y1, y2) + 2);
        gr.drawImage(quelle, l0, o0, l1 - l0, o1 - o0, l0, o0, l1 - l0, o1 - o0);
        gr.restore();
      }
      g.clearRect(0, 0, c.width, c.height);
      g.shadowColor = 'rgba(0,0,0,' + sAlpha.toFixed(3) + ')'; g.shadowOffsetX = sx; g.shadowOffsetY = sy; g.shadowBlur = sBlur;
      g.drawImage(roh, 0, 0);
    }

    /* ── Flügelschlag: ein Zyklus als Stützpunkte (Zeit, Schlag, Biegung, Stauchung, Spitzen, Auftrieb) ── */
    var TAKT = [[0, 0, 0, 0, 0, 0], [0.12, -0.34, 0.12, 0, 0, -0.08], [0.24, 1, 0.64, 0.5, 0.2, 0.3], [0.36, 0.45, 0.42, 0.3, 0.55, 0.62],
      [0.48, -0.1, 0.2, 0.08, -0.1, 0.7], [0.56, 0.2, 0.27, 0.15, -0.26, 0.55], [0.64, 0.5, 0.34, 0.22, 0.22, 0.4], [1, 0, 0, 0, 0, 0]];
    function takt(ph, n) {
      for (var i = 1; i < TAKT.length; i++) if (ph <= TAKT[i][0]) {
        var a = TAKT[i - 1], b = TAKT[i], t = (ph - a[0]) / (b[0] - a[0]); t = t * t * (3 - 2 * t);
        return a[n] + (b[n] - a[n]) * t;
      }
      return 0;
    }

    /* ── Maßstab und Sichtfenster in den Maßen von <main> ── */
    var VERH = IH / IW, G = null;
    function geo() {
      var wr = W.getBoundingClientRect(), kk = wr.width / (W.offsetWidth || 1) || 1;
      var vr = imRahmen.matches && rahmen ? rahmen.getBoundingClientRect() : null;
      G = { l: wr.left, t: wr.top, k: kk, s: ((vr ? vr.top : 0) - wr.top) / kk, h: (vr ? vr.height : innerHeight) / kk };
    }
    function ort(el, fx, fy, rechtsAb) {
      var r = el.getBoundingClientRect(); if (!r.width && !r.height) return null;
      return { x: (r.left + (r.width - (rechtsAb || 0) * G.k) * fx - G.l) / G.k, y: (r.top + r.height * fy - G.t) / G.k };
    }

    /* ── Landeplätze ── */
    var kiName = document.getElementById('kiName'), ki = document.getElementById('ki'), h1 = document.querySelector('h1'), sitz = document.querySelector('[data-sitz="tag"]');
    var sitzE = document.querySelector('[data-sitz="ende"]'), sitzH = document.querySelector('[data-sitz="hermes"]'), kopf = document.documentElement, zu = false;
    var h1Gr = 62, namePad = 0;
    function masse() { h1Gr = parseFloat(getComputedStyle(h1).fontSize) || 62; namePad = parseFloat(getComputedStyle(kiName).paddingRight) || 0; }
    masse(); addEventListener('resize', function () { masse(); deckeMass = null; }); if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { masse(); tinteAlt = ''; deckeMass = null; });
    /* Der Flügel steht OBEN auf dem letzten Buchstaben und verdeckt ihn nicht: Die Stelle kommt aus den Maßen der Schrift
       (Oberkante der Tinte des letzten Buchstabens, etwas rechts von seiner Mitte, weil die Schrift kursiv ist) */
    var mess = document.createElement('canvas').getContext('2d'), tinteAlt = '', tinteMass = null;
    function tinte() {
      var t = kiName.textContent, key = t + '|' + h1Gr;
      if (key !== tinteAlt) {
        tinteAlt = key; tinteMass = null;
        var cs = getComputedStyle(kiName);
        mess.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        var m = mess.measureText(t.charAt(t.length - 1));
        if (m.fontBoundingBoxAscent !== undefined && m.actualBoundingBoxAscent !== undefined) {
          var lh = parseFloat(cs.lineHeight) || h1Gr, ls = parseFloat(cs.letterSpacing) || 0;
          tinteMass = { links: m.width + ls + m.actualBoundingBoxLeft, breite: m.actualBoundingBoxLeft + m.actualBoundingBoxRight,
            oben: (lh - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent - m.actualBoundingBoxAscent };
        }
      }
      if (!tinteMass) return null;
      var r = kiName.getBoundingClientRect(); if (!r.width) return null;
      return { x: (r.right - G.l) / G.k - namePad - tinteMass.links + 0.66 * tinteMass.breite, y: (r.top - G.t) / G.k + tinteMass.oben - 3 };
    }
    /* Über dem Namen steht rechts „Anmelden“. Der Flügel darf diese Schrift nie berühren: Unterkante ihrer Tinte und ihr linker Rand, in den Maßen von <main> */
    var anm = document.querySelector('.kopf .k-text'), deckeMass = null;
    function decke() {
      if (!anm) return null;
      var r = anm.getBoundingClientRect(); if (!r.width) return null;
      if (deckeMass === null) {
        var cs = getComputedStyle(anm), po = parseFloat(cs.paddingTop) || 0, pu = parseFloat(cs.paddingBottom) || 0, hh = r.height / G.k - po - pu;
        mess.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        var m = mess.measureText('Anmelden');
        deckeMass = m.fontBoundingBoxAscent !== undefined ? po + (hh - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent : po + hh * 0.78;
      }
      return { l: (r.left - G.l) / G.k, u: (r.top - G.t) / G.k + deckeMass };
    }
    function plaetze() {
      var l = [], art = ki.dataset.ki;
      if (zu) {                                            // die Geschichte ist durch: vom Schlusssatz an Hermes' Bein
        var e = sitzE && ort(sitzE, 0.5, 0.5), f = sitzH && ort(sitzH, 0.5, 0.5), wf = 0.1 * W.offsetWidth;
        if (e) l.push({ x: e.x, y: e.y, w: Math.max(30, 0.085 * W.offsetWidth), rot: 10 });
        if (f) l.push({ x: f.x + 0.2 * wf, y: f.y + 0.21 * wf, w: wf, rot: 22, ank: 0.9 });   // die Flügelwurzel sitzt am Knöchel, der Flügel zeigt nach hinten oben
        if (l.length) return l;
      }
      var a = tinte() || ort(kiName, 0.985, art === 'openai' || art === 'gemini' ? 0.2 : 0.37, namePad);
      if (a) l.push({ name: true, x: a.x, y: a.y, w: 0.47 * h1Gr, rot: 12 });
      var b = sitz && ort(sitz, 0.5, 0.5);
      if (b) l.push({ x: b.x, y: b.y, w: Math.max(40, 0.115 * W.offsetWidth), rot: 12 });
      return l;
    }
    /* Start: genau auf dem (ausgeblendeten) Flügel im Logo. Das Logo rückt danach bündig nach links: Es ist immer nur ein Flügel im Bild */
    var startL = null;
    function anflug(Z0) {
      if (!startL || auftakt <= 0) { var a = ort(logoFl, 0.5, 1); if (a) startL = { x: a.x, y: a.y, w: logoFl.offsetWidth, rot: -8 }; }
      return startL || { x: Z0.x + 0.2 * W.offsetWidth, y: -40, w: Z0.w * 0.7, rot: 26 };
    }

    var mix = function (a, b, p) { return a + (b - a) * p; };
    var weich = function (p) { return p * p * (3 - 2 * p); };
    var start = 0, zuletzt = performance.now(), TS = null, auftakt = 0, phase = 0, gelandet = -1e9, warLuft = false;
    var px = 0, py = 0, vS = 0, vxS = 0, bildNr = 0, altKey = '';
    var kx = null, ky = 0, hopT = -1e9;                   // Platz auf dem Namen: weich nachgeführt, weil der Name die Breite wechselt
    addEventListener('saal-ki', function () { hopT = performance.now(); });
    var los1 = 0;                                          // start.js sagt, wann das Handy klingelt: dann hebt der Flügel ab
    addEventListener('hermes-klingelt', function () { los1 = performance.now(); });

    function bild(now) {
      requestAnimationFrame(bild);
      if (document.hidden) { zuletzt = now; return; }
      var dt = Math.min(0.05, (now - zuletzt) / 1000); zuletzt = now; bildNr++;
      geo();
      var zuJetzt = kopf.classList.contains('fahrt-zu'); if (zuJetzt !== zu) { zu = zuJetzt; TS = null; }   // in der Geschichte fliegt deren eigener Flügel; davor und danach dieser
      var h = G.h, s = G.s, ps = plaetze(), n = ps.length; if (!n) return;
      if (!start) start = now;

      if (ps[0].name) {
        var K = ps[0], fk = 1 - Math.exp(-dt * 6);
        if (kx === null) { kx = K.x; ky = K.y; }
        kx += (K.x - kx) * fk; ky += (K.y - ky) * fk; K.x = kx; K.y = ky;
      }

      /* 1. Wo auf dem Weg ist der Flügel? T = Nummer des Platzes, dazwischen der Flug. Hängt nur vom Scrollstand ab. */
      var T = 0, ende = -1e9, ANKUNFT = Math.min(0.62 * h, h - 70), MIN = 0.3 * h;
      for (var i = 0; i < n - 1; i++) {
        var ab = ps[i].y - (ps[i].w * VERH + 34), an = ps[i + 1].y - (ps[i + 1].ank ? Math.min(ps[i + 1].ank * h, h - 70) : ANKUNFT);      // ab: der Platz verlässt oben das Bild; an: der nächste kommt unten herein
        if (ps[i].name) ab = Math.max(ps[i].y + 30, an - MIN);                      // vom Namen aus fliegt er erst los, wenn die Überschrift oben draußen ist
        else if (an - ab < MIN) { var m = (an + ab) / 2; ab = m - MIN / 2; an = m + MIN / 2; }
        ab = Math.max(ab, ende + 40); an = Math.max(an, ab + MIN * 0.6); ende = an;
        if (s >= an) { T = i + 1; continue; }
        if (s > ab) T = i + (s - ab) / (an - ab);
        break;
      }
      if (TS === null) TS = T;
      TS += (T - TS) * (1 - Math.exp(-dt * (T === 0 ? 9 : 5.5))); if (Math.abs(T - TS) < 0.0006) TS = T;      // weich hinterher, damit einzelne Scroll-Rucke nicht durchschlagen

      /* 2. Ort, Größe, Neigung aus T (im Sichtfenster gerechnet, am Ende zurück in die Seite) */
      var a = Math.min(n - 1, Math.floor(TS)), b = Math.min(n - 1, a + 1), p = TS - a, e = weich(p), bogenP = Math.sin(Math.PI * p);
      var luft = Math.min(1, 2.4 * bogenP), A = ps[a], B = ps[b];
      var grenze = function (P) { var yv = P.y - s, oben = P.w * VERH + 14, kq = Math.min(1, luft * 3); return mix(yv, Math.max(oben, Math.min(h - 24, yv)), kq); };
      var ay = grenze(A), by = grenze(B), ax = A.x;
      /* Auf dem Handy liegt zwischen Überschrift und nächstem Titel dichter Inhalt (Knopf, Büste, Schild). Dort fliegt der Flügel nicht hindurch:
         Er verlässt das Bild oben mit der Überschrift und kommt von rechts auf der freien Fläche neben dem Titel wieder herein */
      if (A.name && TS > 0 && A.y - s < -8) { ax = W.offsetWidth + 34; ay = by - 0.9 * B.w; }      // nur solange die Überschrift oben draußen ist
      var d = Math.hypot(B.x - ax, by - ay);
      var x = mix(ax, B.x, e), y = mix(ay, by, e) - bogenP * Math.max(18, Math.min(110, d * 0.16)), br = mix(A.w, B.w, e), rot = mix(A.rot, B.rot, e);

      /* Wechselt der Assistent, hebt der Flügel kurz ab und setzt auf dem neuen Namen wieder auf */
      var hq = (now - hopT) / 1050;
      if (hq < 1 && TS < 0.04 && auftakt >= 1) { var hb = Math.sin(Math.PI * hq); y -= hb * 0.3 * br; luft = Math.max(luft, 0.75 * hb); }

      /* Auftakt: aus dem Logo auf den Namen des Assistenten */
      if (auftakt < 1) {
        if (auftakt > 0 || s > 6 || (los1 && now - los1 > 180) || now - start > 5000) { auftakt = Math.min(1, auftakt + dt / 1.1); document.documentElement.classList.add('flug-los'); }
        var L = anflug(ps[0]), Ly = L.y - s;
        var obenMin = function () { return br * (1 + 0.2 * luft) * VERH * 0.94 - 2; };
        if (auftakt <= 0) { x = L.x; y = Ly; br = L.w; rot = L.rot; }
        else { var qe = weich(auftakt), qb = Math.sin(Math.PI * auftakt); x = mix(L.x, x, qe); y = mix(Ly, y, qe) + qb * 6; br = mix(L.w, br, qe); rot = mix(L.rot, rot, qe); luft = Math.max(luft, Math.min(1, 2.4 * qb)); y = Math.max(y, obenMin()); }
      }

      /* Unter „Anmelden“ fliegt er flach: Die Flügelspitze bleibt unter der Schrift (aber nie tiefer als sein Platz auf dem Namen) */
      if (TS < 0.04 && ps[0].name) {
        var D = decke();
        if (D) {
          var nah = weich(Math.max(0, Math.min(1, (x + 0.8 * br - (D.l - 10)) / 14)));
          var yMin = Math.min(D.u - s + 4 + br * (1 + 0.2 * luft) * VERH * 0.94, ps[0].y - s);
          if (nah > 0 && y < yMin) y = mix(y, yMin, nah);
        }
      }

      /* 3. Tempo → Schlagtakt und Schräglage */
      var vx = (x - px) / (dt || 0.016), vy = (y - py) / (dt || 0.016); px = x; py = y;
      var f = 1 - Math.exp(-dt * 8); vS += (Math.min(1600, Math.hypot(vx, vy)) - vS) * f; vxS += (Math.max(-1200, Math.min(1200, vx)) - vxS) * f;
      var inLuft = luft > 0.02;
      if (inLuft) phase = (phase + dt * (1.05 + Math.min(1, vS / 700) * 1.0)) % 1;
      else if (phase > 0) { phase += dt * 1.7; if (phase >= 1) phase = 0; }                 // den begonnenen Schlag zu Ende führen
      if (warLuft && !inLuft) gelandet = now; warLuft = inLuft;
      var seit = now - gelandet, wipp = seit < 1100 ? Math.exp(-seit / 200) * Math.cos(seit / 64) : 0;      // Nachschwingen nach dem Aufsetzen
      var ruhe = (!inLuft && phase === 0) ? 0.5 - 0.5 * Math.cos((now - start) / 1000 * 2 * Math.PI / 3.6) : 0;   // sitzt: atmet ganz leicht
      var st = Math.max(luft, phase > 0 ? 0.6 : 0);
      Z.flap = takt(phase, 1) * st + 0.07 * ruhe + 0.34 * wipp; Z.bend = takt(phase, 2) * st + 0.06 * ruhe + 0.12 * wipp;
      Z.comp = takt(phase, 3) * st; Z.tip = takt(phase, 4) * st - 0.2 * wipp; Z.wurzel = 0;
      var hub = takt(phase, 5) * st;
      rot += luft * Math.max(-17, Math.min(17, vxS * 0.035)) + 9 * wipp;
      var schwebe = luft * Math.sin((now - start) / 520) * 3;
      var gross = 1 + 0.2 * luft, kk = br / IW * gross;
      c.style.transform = 'translate(' + (x - (RAND + FUSS.x) / Q).toFixed(1) + 'px,' + (y + s - (RAND + FUSS.y) / Q - hub * br * 0.11 + schwebe).toFixed(1) + 'px) rotate(' + rot.toFixed(2) + 'deg) scale(' + (kk * Q).toFixed(4) + ')';

      /* 4. Zeichnen: im Flug jedes Bild, im Sitzen nur gelegentlich. Der Schatten fällt wie überall nach rechts unten und wird im Flug länger */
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
