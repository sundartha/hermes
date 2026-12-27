function HermesSzene(root, opt) {
  var Q = function (s) { return root.querySelector('[data-t="' + s + '"]'); };
  var row = Q('reihe'), cv = Q('fluegel'), bild = Q('bild'), bu = Q('bueste'), li = Q('linie'), h1 = Q('titel'), fach = Q('fach'), fl = Q('fussl'), fr = Q('fussr'), kn = Q('knopf');
  var NAME = opt.name, NR = opt.nr, FAIL = !!opt.fail, SCHMAL = !!opt.schmal;
  var ruhig = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var mix = function (a, b, p) { return a + (b - a) * p; };
  var weich = function (p) { return p * p * (3 - 2 * p); };
  var klemm = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  var W = row.clientWidth || 392, AWAY = W - 132, HOME = 0, L0 = 62;

  /* Fluegel: ein Bild auf einem Gitter, an der Wurzel fest, aussen am staerksten gebogen, Spitzen verzoegert.
     Bewegungsmodell und Schlagtakt aus fluegel.js der Website (Hermes-Animationslabor). */
  var IW = 224, IH = 224, R = 70, K = 72 / 224, WX = 0.26 * IW, WY = 0.86 * IH;
  cv.width = IW + 2 * R; cv.height = IH + 2 * R;
  cv.style.width = (cv.width * K) + 'px'; cv.style.height = (cv.height * K) + 'px';
  cv.style.transformOrigin = ((R + WX) * K) + 'px ' + ((R + WY) * K) + 'px';
  var g = cv.getContext('2d'), roh = document.createElement('canvas'); roh.width = cv.width; roh.height = cv.height;
  var gr = roh.getContext('2d');
  var GX = 8, GY = 10, SP = GX + 1, N = SP * (GY + 1), i, j, k;
  var orig = new Float32Array(N * 2), live = new Float32Array(N * 2), gew = new Float32Array(N), gewSp = new Float32Array(N), maxD = 0;
  for (j = 0; j <= GY; j++) { for (i = 0; i <= GX; i++) {
    k = j * SP + i; orig[k * 2] = i / GX * IW; orig[k * 2 + 1] = j / GY * IH;
    maxD = Math.max(maxD, Math.hypot(orig[k * 2] - WX, orig[k * 2 + 1] - WY));
  } }
  var stufe = function (a, b, x) { var t = klemm((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  for (k = 0; k < N; k++) {
    var r0 = Math.min(1, Math.hypot(orig[k * 2] - WX, orig[k * 2 + 1] - WY) / (maxD * 0.85));
    gew[k] = Math.pow(r0, 1.7); gewSp[k] = stufe(0.45, 1, r0);
  }
  var drei = [];
  for (j = 0; j < GY; j++) { for (i = 0; i < GX; i++) { var e0 = j * SP + i; drei.push([e0, e0 + 1, e0 + SP + 1], [e0, e0 + SP + 1, e0 + SP]); } }
  var Z = { flap: 0, bend: 0, comp: 0, tip: 0 };
  function verforme() {
    for (var k = 0; k < N; k++) {
      var w = gew[k], a = Z.flap * 0.26 * w + Z.bend * 0.24 * w * w + Z.tip * 0.22 * gewSp[k];
      var cf = Math.max(0.55, 1 - Z.comp * 0.28 * w), dx = (orig[k * 2] - WX) * cf, dy = (orig[k * 2 + 1] - WY) * cf, co = Math.cos(a), si = Math.sin(a);
      live[k * 2] = WX + dx * co - dy * si; live[k * 2 + 1] = WY + dx * si + dy * co;
    }
  }
  function zeichne() {
    gr.setTransform(1, 0, 0, 1, 0, 0); gr.clearRect(0, 0, roh.width, roh.height);
    for (var t = 0; t < drei.length; t++) {
      var d = drei[t], x0 = orig[d[0] * 2], y0 = orig[d[0] * 2 + 1], x1 = orig[d[1] * 2], y1 = orig[d[1] * 2 + 1], x2 = orig[d[2] * 2], y2 = orig[d[2] * 2 + 1];
      var u0 = live[d[0] * 2], v0 = live[d[0] * 2 + 1], u1 = live[d[1] * 2], v1 = live[d[1] * 2 + 1], u2 = live[d[2] * 2], v2 = live[d[2] * 2 + 1];
      var den = x0 * (y1 - y2) + x1 * (y2 - y0) + x2 * (y0 - y1);
      var a = (u0 * (y1 - y2) + u1 * (y2 - y0) + u2 * (y0 - y1)) / den, cc = (u0 * (x2 - x1) + u1 * (x0 - x2) + u2 * (x1 - x0)) / den, e = (u0 * (x1 * y2 - x2 * y1) + u1 * (x2 * y0 - x0 * y2) + u2 * (x0 * y1 - x1 * y0)) / den;
      var b = (v0 * (y1 - y2) + v1 * (y2 - y0) + v2 * (y0 - y1)) / den, dd = (v0 * (x2 - x1) + v1 * (x0 - x2) + v2 * (x1 - x0)) / den, f = (v0 * (x1 * y2 - x2 * y1) + v1 * (x2 * y0 - x0 * y2) + v2 * (x0 * y1 - x1 * y0)) / den;
      var mx = (u0 + u1 + u2) / 3, my = (v0 + v1 + v2) / 3;
      gr.save(); gr.setTransform(1, 0, 0, 1, 0, 0); gr.beginPath();
      var ecken = [[u0, v0], [u1, v1], [u2, v2]];
      for (var n = 0; n < 3; n++) { var l = Math.hypot(ecken[n][0] - mx, ecken[n][1] - my) || 1, q = 1 + 1.6 / l; gr.lineTo(R + mx + (ecken[n][0] - mx) * q, R + my + (ecken[n][1] - my) * q); }
      gr.closePath(); gr.clip();
      gr.setTransform(a, b, cc, dd, e + R, f + R);
      var l0 = Math.max(0, Math.min(x0, x1, x2) - 3), o0 = Math.max(0, Math.min(y0, y1, y2) - 3), l1 = Math.min(IW, Math.max(x0, x1, x2) + 3), o1 = Math.min(IH, Math.max(y0, y1, y2) + 3);
      gr.drawImage(bild, l0, o0, l1 - l0, o1 - o0, l0, o0, l1 - l0, o1 - o0);
      gr.restore();
    }
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(roh, 0, 0);
  }
  var TAKT = [[0, 0, 0, 0, 0, 0], [0.12, -0.34, 0.12, 0, 0, -0.08], [0.24, 1, 0.64, 0.5, 0.2, 0.3], [0.36, 0.45, 0.42, 0.3, 0.55, 0.62],
    [0.48, -0.1, 0.2, 0.08, -0.1, 0.7], [0.56, 0.2, 0.27, 0.15, -0.26, 0.55], [0.64, 0.5, 0.34, 0.22, 0.22, 0.4], [1, 0, 0, 0, 0, 0]];
  function takt(ph, n) {
    for (var i = 1; i < TAKT.length; i++) { if (ph <= TAKT[i][0]) {
      var a = TAKT[i - 1], b = TAKT[i], t = (ph - a[0]) / (b[0] - a[0]); t = t * t * (3 - 2 * t);
      return a[n] + (b[n] - a[n]) * t;
    } }
    return 0;
  }

  /* Texte */
  var AUS = 'opacity .15s ease-in, transform .15s ease-in', EIN = 'opacity .34s cubic-bezier(.22,1,.36,1), transform .34s cubic-bezier(.22,1,.36,1)';
  function tausch(el, fuellen) {
    if (ruhig) { fuellen(el); return; }
    el.style.transition = AUS; el.style.opacity = 0; el.style.transform = 'translateY(-4px)';
    setTimeout(function () {
      fuellen(el); el.style.transition = 'none'; el.style.transform = 'translateY(6px)'; void el.offsetWidth;
      el.style.transition = EIN; el.style.opacity = 1; el.style.transform = 'none';
    }, 160);
  }
  function text(el, s) { tausch(el, function (e) { e.textContent = s; }); }
  function elem(tag, kl, s) { var e = document.createElement(tag); if (kl) e.className = kl; if (s) e.textContent = s; return e; }
  function fachText(wer, s, zitat) {
    return function (e) {
      e.textContent = '';
      if (wer) e.appendChild(elem('span', 'wer', wer));
      if (s) e.appendChild(document.createTextNode(s));
      if (zitat) e.appendChild(elem('span', 'zitat', zitat));
    };
  }
  var AUFTRAG = fachText('Auftrag', opt.auftrag), ERGEBNIS = fachText('', opt.ergebnis, opt.zitat);
  function SCHRITTE(e) {
    e.textContent = ''; e.appendChild(elem('span', 'wer', 'Nächste Schritte'));
    opt.schritte.forEach(function (s) {
      var z = elem('div', 'schritt'); z.appendChild(elem('b', '', s[0])); z.appendChild(elem('span', '', s[1])); z.appendChild(elem('span', '', s[2])); e.appendChild(z);
    });
  }

  /* Zustand */
  var T = 0, zuletzt = 0, raf = 0, cues = [], ci = 0, neuT = 1e9, zeitAb = -1, zeitAlt = '', offen = false, fertig = false;
  var fg = { x: HOME, y: 0, luft: 0, phase: 0, land: -9, fly: null, hop: null, rede: 0, redeS: 0, haengen: 0, haengenS: 0, px: 0, vxS: 0, vS: 0 };
  var bue = { a: 7, w: 0, a0: 7, op: 0.5, op0: 0.5 };
  var lEnd = L0, lArt = 'halten', wortNr = 0, wortT = [];

  function flieg(ziel, D, H, danach) { fg.fly = { s: T, D: D, ax: fg.x, bx: ziel, H: H, dir: ziel > fg.x ? 1 : -1, danach: danach }; }
  function klopf() { fg.hop = { s: T, hit: false }; }
  function sag(wer, satz, hermes) {
    tausch(fach, function (e) { e.textContent = ''; e.appendChild(elem('span', 'wer', wer)); e.appendChild(elem('span', 'satz')); });
    var woerter = satz.split(' '), t = T + 0.32;
    bue.a0 = hermes ? 0 : 2.5;
    for (var i = 0; i < woerter.length; i++) {
      wortT.push({ t: t, w: woerter[i], hermes: hermes, letzt: i === woerter.length - 1 });
      t += 0.07 + 0.038 * woerter[i].length + (/[,.?!]$/.test(woerter[i]) ? 0.24 : 0);
    }
    return t - T;
  }
  function dauer(satz) { var t = 0.32, w = satz.split(' '); for (var i = 0; i < w.length; i++) t += 0.07 + 0.038 * w[i].length + (/[,.?!]$/.test(w[i]) ? 0.24 : 0); return t; }
  function knopfZeigen(label, an) {
    tausch(kn, function (e) { e.textContent = label; e.style.display = label ? '' : 'none'; e.className = an ? 'quiet voll' : 'quiet lens'; });
  }
  function umschalten() {
    if (!fertig || FAIL) return;
    offen = !offen; tausch(fach, offen ? SCHRITTE : ERGEBNIS); kn.className = offen ? 'quiet voll' : 'quiet lens'; neuT = T + 10;
  }

  function plan() {
    cues = []; ci = 0; T = 0; neuT = 1e9; zeitAb = -1; offen = false; fertig = false; wortT = [];
    fg.fly = null; fg.hop = null; fg.x = HOME; fg.rede = 0; fg.haengen = 0; bue.a0 = 7; bue.op0 = 0.5; lArt = 'halten';
    li.style.transition = 'opacity .3s ease'; li.style.opacity = 0;
    setTimeout(function () { lEnd = L0; li.style.width = '0px'; li.style.opacity = 1; }, 320);
    text(h1, 'Hermes ruft ' + NAME + ' an.'); tausch(fach, AUFTRAG); text(fl, NR);
    fr.style.display = 'none'; knopfZeigen('Anruf abbrechen', false);
    var t = 1.0, add = function (zeit, f) { cues.push({ t: zeit, f: f }); };
    add(t, function () { lArt = 'folgen'; flieg(AWAY, 1.1, 0); }); t += 0.18 + 1.25 + 0.55;
    var n = FAIL ? 4 : 2;
    for (var i = 0; i < n; i++) { add(t, klopf); t += 1.7; }
    if (!FAIL) {
      t -= 0.75;
      add(t, function () { bue.a0 = 0; bue.op0 = 1; bue.w -= 70; lArt = 'halten'; text(h1, 'Hermes spricht mit ' + NAME + '.'); zeitAb = T; });
      t += 0.8;
      opt.gespraech.forEach(function (z) {
        add(t, function () { fg.rede = z[2] ? 1 : 0; sag(z[0], z[1], z[2]); });
        t += dauer(z[1]) + 0.95;
      });
      add(t, function () { fg.rede = 0; bue.a0 = 0; bue.w += 46; });
      t += 0.45;
      add(t, function () {
        var ende = zeitAlt; zeitAb = -1; text(h1, 'Hermes war bei ' + NAME + '.');
        flieg(HOME, 1.1, 0, function () {
          fertig = true; tausch(fach, ERGEBNIS); text(fl, SCHMAL ? ende : NR + ' · ' + ende); knopfZeigen(opt.schritte.length + ' nächste Schritte', false); neuT = T + 9;
        });
      });
    } else {
      add(t, function () { fg.haengen = -7; });
      t += 0.7;
      add(t, function () {
        lArt = 'einholen'; text(h1, 'Niemand hat abgenommen.');
        flieg(HOME, 1.6, 0, function () { fg.haengen = -9; knopfZeigen('', false); fr.style.display = ''; neuT = T + 7; });
      });
    }
  }

  function bildF(jetzt) {
    raf = requestAnimationFrame(bildF);
    var dt = Math.min(0.05, (jetzt - zuletzt) / 1000 || 0.016); zuletzt = jetzt; T += dt;
    while (ci < cues.length && cues[ci].t <= T) { cues[ci].f(); ci++; }
    if (T >= neuT) { plan(); return; }

    /* Woerter im Sprechtakt; jedes Wort gibt dem Sprecher einen kleinen Stoss */
    while (wortNr < wortT.length && wortT[wortNr].t <= T) {
      var wt = wortT[wortNr++], ziel = fach.querySelector('.satz');
      if (ziel) { if (ziel.childNodes.length) ziel.appendChild(document.createTextNode(' ')); ziel.appendChild(elem('span', 'w0', wt.w)); }
      if (!wt.hermes) bue.w += 16 + 5 * Math.min(8, wt.w.length);
      if (wt.letzt) { fg.rede = 0; bue.a0 = 0; }
    }
    if (wortNr >= wortT.length && wortT.length) { wortT = []; wortNr = 0; }

    /* Fluegel */
    var x = fg.x, y = 0, rot = 0, st = 0, hocke = 0, F = fg.fly;
    if (F) {
      var u = (T - F.s) / 0.18;
      if (u < 1) { hocke = Math.sin(u * Math.PI / 2); y = 3 * hocke; rot = -8 * hocke * F.dir; }
      else {
        var p = Math.min(1, (T - F.s - 0.18) / F.D), b = Math.sin(Math.PI * p);
        x = mix(F.ax, F.bx, weich(p)); y = -b * F.H; fg.luft = Math.min(1, 2.4 * b) * 0.6;
        if (p >= 1) { fg.fly = null; fg.luft = 0; fg.land = T; fg.x = x = F.bx; y = 0; if (F.danach) F.danach(); }
      }
    }
    var Hp = fg.hop;
    if (Hp) {
      var hu = (T - Hp.s) / 0.52;
      if (hu >= 1) { fg.hop = null; fg.phase = 0; fg.land = T - 0.25; }
      else {
        var hb = Math.sin(Math.PI * hu); x += 7 * hb; y -= 2 * hb; fg.phase = hu; st = 0.8;
        if (hu > 0.36 && !Hp.hit) { Hp.hit = true; bue.w -= 115; }
      }
    }
    var vx = (x - fg.px) / dt; fg.px = x;
    var f = 1 - Math.exp(-dt * 8); fg.vxS += (klemm(vx, -500, 500) - fg.vxS) * f; fg.vS += (Math.min(500, Math.abs(vx)) - fg.vS) * f;
    fg.redeS += (fg.rede - fg.redeS) * (1 - Math.exp(-dt * 6)); fg.haengenS += (fg.haengen - fg.haengenS) * (1 - Math.exp(-dt * 5));
    var inLuft = fg.luft > 0.02;
    if (inLuft) fg.phase = (fg.phase + dt * (1.9 + Math.min(1, fg.vS / 260) * 1.3)) % 1;
    else if (!Hp && fg.redeS > 0.08) fg.phase = (fg.phase + dt * 2.3) % 1;
    else if (!Hp && fg.phase > 0) { fg.phase += dt * 2.2; if (fg.phase >= 1) fg.phase = 0; }
    var seit = T - fg.land, wipp = seit < 1.1 ? Math.exp(-seit / 0.2) * Math.cos(seit / 0.064) : 0;
    var atem = (!inLuft && fg.phase === 0) ? 0.5 - 0.5 * Math.cos(T * 2 * Math.PI / 3.6) : 0;
    st = Math.max(st, fg.luft, 0.34 * fg.redeS, (!inLuft && !Hp && fg.redeS <= 0.08 && fg.phase > 0) ? 0.5 : 0);
    Z.flap = takt(fg.phase, 1) * st + 0.07 * atem + 0.34 * wipp - 0.32 * hocke;
    Z.bend = takt(fg.phase, 2) * st + 0.06 * atem + 0.12 * wipp + 0.1 * hocke;
    Z.comp = takt(fg.phase, 3) * st; Z.tip = takt(fg.phase, 4) * st - 0.2 * wipp;
    var hub = takt(fg.phase, 5) * st * 0.4;
    rot += fg.luft * klemm(fg.vxS * 0.03, -7, 7) + 8 * wipp + fg.haengenS;
    var schwebe = fg.luft * Math.sin(T / 0.52) * 1.2;
    cv.style.transform = 'translate(' + (x - 8 - R * K).toFixed(2) + 'px,' + (y - R * K - hub * 8 + schwebe).toFixed(2) + 'px) rotate(' + rot.toFixed(2) + 'deg)';
    verforme(); zeichne();

    /* Bueste: gedaempfte Feder */
    var acc = -150 * (bue.a - bue.a0) - 9 * bue.w; bue.w += acc * dt; bue.a += bue.w * dt;
    bue.op += (bue.op0 - bue.op) * (1 - Math.exp(-dt * 7));
    var schlaf = bue.op0 < 1 ? 1 + 0.012 * Math.sin(T * 2 * Math.PI / 4.2) : 1;
    bu.style.transform = 'rotate(' + bue.a.toFixed(2) + 'deg) scaleY(' + schlaf.toFixed(4) + ')'; bu.style.opacity = bue.op.toFixed(3);

    /* Linie */
    var mitte = x + 11;
    if (lArt === 'folgen') lEnd = Math.max(lEnd, Math.min(W - 121, mitte));
    else if (lArt === 'einholen') lEnd = Math.min(lEnd, Math.max(L0 + 0.38 * (W - 116), mitte));
    li.style.width = Math.max(0, lEnd - L0).toFixed(1) + 'px';

    /* Uhr */
    if (zeitAb >= 0) {
      var sek = Math.floor(T - zeitAb), z = Math.floor(sek / 60) + ':' + (sek % 60 < 10 ? '0' : '') + (sek % 60);
      if (z !== zeitAlt) { zeitAlt = z; fl.textContent = SCHMAL ? z : NR + ' · ' + z; }
    }
  }

  function los() {
    bild.style.visibility = 'hidden'; cv.style.display = 'block';
    if (ruhig) {
      verforme(); zeichne();
      cv.style.transform = 'translate(' + (-8 - R * K) + 'px,' + (-R * K) + 'px)';
      li.style.width = (W - 121 - L0) + 'px';
      if (FAIL) { h1.textContent = 'Niemand hat abgenommen.'; kn.style.display = 'none'; fr.style.display = ''; }
      else { h1.textContent = 'Hermes war bei ' + NAME + '.'; bu.style.opacity = 1; bu.style.transform = 'none'; ERGEBNIS(fach); kn.textContent = opt.schritte.length + ' nächste Schritte'; fertig = true; }
      return;
    }
    plan(); zuletzt = performance.now(); raf = requestAnimationFrame(bildF);
  }
  if (bild.complete && bild.naturalWidth) los(); else bild.addEventListener('load', los);
  return { stop: function () { cancelAnimationFrame(raf); }, neu: function () { if (!ruhig) plan(); }, umschalten: umschalten };
}
