/* Hermes Reel – Bausteine (Markup-Funktionen). Alle liefern SVG-Text, außer Köpfe: {svg, anchors, pt}.
   Platzierung über {x, y, scale, flip}. Koordinaten = Bühne 540x960. Doku: SZENEN-API.md */
(function () {
'use strict';
var R = window.Reel, C = R.C, col = R.col;
var P = { prefix: 'x' }, uidN = 0;
var uid = function (n) { return P.prefix + '-' + n + (++uidN); };
var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
var f2 = function (n) { return +(+n).toFixed(2); };
var xy = function (p) { return Array.isArray(p) ? { x: p[0], y: p[1] } : p; };
var FONT = 'Space Grotesk, Arial, sans-serif';
var isLight = function (c) { return ['creme', 'sandgold', 'stein', 'marmor', '#F2ECE3', '#C8A673', '#E8E0D4'].indexOf(c) >= 0; };

/* Gruppe mit Namen (R-refs.n[name]) – für eigene Bewegung in update() */
function named(name, inner) { return name ? '<g data-n="' + name + '">' + inner + '</g>' : inner; }
/* Erscheint ab lokaler Zeit a (optional bis b) */
P.at = function (inner, a, b) { return '<g data-at="' + a + '"' + (b != null ? ' data-until="' + b + '"' : '') + ' visibility="hidden">' + inner + '</g>'; };

/* ---------- Streifen-Ebene: Inhalt in n senkrechte Streifen (42 px + 2 px Fuge) zerlegt ---------- */
function stripLayer(id, inner, st) {
  if (!st) return inner;
  var x0 = st.x0 != null ? st.x0 : 56, n = st.count || 8, s = '';
  for (var i = 0; i < n; i++) s += '<g data-st="' + i + '" visibility="hidden"><g clip-path="url(#' + id + '-sp' + i + ')">' + inner + '</g></g>';
  return '<g data-sb="' + (st.t0 || 0) + ',' + (st.dur || 0.9) + '">' + s + '</g>';
}
function stripClips(id, st) {
  if (!st) return '';
  var x0 = st.x0 != null ? st.x0 : 56, n = st.count || 8, s = '';
  for (var i = 0; i < n; i++) s += '<clipPath id="' + id + '-sp' + i + '"><rect x="' + (x0 + 44 * i) + '" y="-200" width="42" height="1700"/></clipPath>';
  return s;
}

/* ---------- Kopf ---------- */
/* Profil nach rechts. Stück für Stück: Stirn (unter Helm/Kappe/Balken) -> Nase -> Lippen/Kinn -> Kiefer/Hals -> Unterkante -> Hinterkopf.
   Nase: Wurzel (360,427) knapp unter dem Balken, Rücken bis zur runden Spitze (~404,494), Unterseite mit Nasenflügel bis (377,508). */
var FOREHEAD = 'M322,330 L344,392 L352,412 L358,424';
var NOSE_OUT = ' L410,482 Q426,499 414,509 L398,512 Q390,507 384,512 L380,516';     // Nasenrücken, Spitze, Unterseite (Flügel-Kerbe)
var FACE_LOW = ' L385,524 L394,532 L387,537 L370,540 L383,545 L389,553 Q388,560 377,561 L368,566 Q386,578 380,596 Q373,609 350,612 L320,619 Q306,656 312,700';
var NECK_CUT = ' L366,752 L132,716';
var BUST_CUT = ' Q318,724 350,738 Q394,758 398,802 L394,828 L96,828 Q80,786 102,750 Q114,728 132,716';   // Brustansatz + Rücken, unten gerade
var BACK = ' Q150,650 166,552 Q60,466 140,366 C160,262 290,256 322,330Z';
/* Bruch (nose:false): gezackte Kante von der Nasenwurzel bis unter die Nase; BRK_IN = innere Kante der dunklen Bruchfläche */
var NOSE_Z = [[358, 424], [350, 434], [356, 443], [347, 453], [355, 463], [346, 474], [354, 485], [348, 497], [362, 506], [380, 516]];
var BRK_IN = [[358, 424], [340, 442], [335, 468], [339, 494], [356, 512], [380, 516]];
var ZPATH = function (pts, dx) { return pts.map(function (p) { return f2(p[0] + (dx || 0)) + ',' + p[1]; }).join(' L'); };
var ZPTS = function (pts, dx) { return pts.map(function (p) { return f2(p[0] + (dx || 0)) + ',' + p[1]; }).join(' '); };
function headD(nose, bust) {
  return FOREHEAD + (nose ? NOSE_OUT : ' L' + ZPATH(NOSE_Z.slice(1))) + FACE_LOW + (bust ? BUST_CUT : NECK_CUT) + BACK;
}
var HEAD_D = headD(true, false), HEAD_BROKEN_D = headD(false, false);
/* Nasenflügel (Kerbe/Schatten auf der Nase) und Nasenloch */
var ALA_D = 'M406,509 Q385,514 382,498 Q383,485 398,485 Q389,492 391,501 Q394,508 406,509Z';
/* Ohr (Papierschnitt, nur ohne Hörer): C-Form, offen zur Wange */
var EAR_D = 'M244,446 Q226,434 213,448 Q203,470 214,494 Q222,512 240,510 L242,498 Q229,494 227,478 Q226,461 242,459Z';
var EAR_IN = 'M232,466 Q222,474 228,490 L234,488 Q230,478 236,470Z';
/* Büstenfuß unter der Büste (lokal): Platte, Hals, Sockelplatte */
var FOOT_D = 'M190,826 L304,826 L304,836 L282,836 L282,856 L312,856 L312,876 L182,876 L182,856 L212,856 L212,836 L190,836Z';
var FOOT = [247, 876];
var HELM_D = 'M344,338 C330,228 132,214 120,376 L128,396 Q236,356 344,358Z';
var BAND_D = 'M130,388 Q236,349 342,350';
var CAP_D = 'M322,330 C290,250 150,246 138,372 Q64,466 166,552 L206,520 Q176,452 226,398 Q290,380 322,330Z';
var REF = [262, 504];                  // Bezugspunkt des Kopfs (Mitte), wird auf (x,y) gelegt
var NECK = [249, 734];

function matrix(o) {                   // lokal -> Bühne
  var fs = o.flip ? -1 : 1, s = o.scale;
  return 'translate(' + f2(o.x) + ' ' + f2(o.y) + ') scale(' + f2(fs * s) + ' ' + f2(s) + ') translate(' + (-REF[0]) + ' ' + (-REF[1]) + ')';
}
function ptFn(o) {
  var fs = o.flip ? -1 : 1;
  return function (lx, ly) { return { x: f2(o.x + fs * o.scale * (lx - REF[0])), y: f2(o.y + o.scale * (ly - REF[1])) }; };
}
function toLocal(o, px, py) {
  var fs = o.flip ? -1 : 1;
  return { x: REF[0] + (px - o.x) / (fs * o.scale), y: REF[1] + (py - o.y) / o.scale };
}

/* Flügel (Box in lokalen Koordinaten x,y,w,h; flip = gespiegeltes Bild, Drehpunkt 70 %/90 % statt 30 %/90 %).
   Winkel a<->b: Standardwerte aus der Stilreferenz. fastCue: 'ring1:0.4' = bei diesem Cue schneller. */
P.wing = function (o) {
  var w = o.w, h = o.h, flip = !!o.flip, px = (flip ? 0.7 : 0.3) * w, py = 0.9 * h;
  var a = o.a != null ? o.a : (flip ? -6 : 14), b = o.b != null ? o.b : (flip ? -20 : 30), T = o.T || (flip ? 1.2 : 1.3);
  var img = '<image href="' + R.WING_URL + '" x="0" y="0" width="' + w + '" height="' + h + '" preserveAspectRatio="none"' +
    (flip ? ' transform="translate(' + w + ' 0) scale(-1 1)"' : '') + ' filter="url(#' + (o.sh || 'sh') + ')"/>';
  var r = o.niete === false ? 0 : (o.r || w * 0.0596);
  var niete = r ? '<circle cx="' + f2(px) + '" cy="' + f2(py) + '" r="' + f2(r) + '" fill="#C8A673"/><circle cx="' + f2(px) + '" cy="' + f2(py) + '" r="' + f2(r * 0.3) + '" fill="#15130F"/>' : '';
  return '<g transform="translate(' + f2(o.x) + ' ' + f2(o.y) + ')"><g data-wing="' + a + ',' + b + ',' + T + '" data-wph="' + (o.ph || 0) + '" data-pivot="' + f2(px) + ' ' + f2(py) + '"' +
    (o.fastCue ? ' data-wfast="' + o.fastCue + '"' : '') + '>' + img + '</g>' + niete + '</g>';
};

/* Augenbalken: um (0,0) zentriert, um rot° gedreht. unflip: Text gegen Spiegelung des Elternteils zurückspiegeln. */
function barSvg(o) {
  var w = o.w || 300, h = o.h || 46, size = o.size || 17, ls = size * 6 / 17, bg = o.color || 'nacht';
  var tc = o.textColor || (isLight(bg) ? 'nacht' : 'creme');
  return '<g transform="rotate(' + (o.rot != null ? o.rot : -6) + ')" filter="url(#' + (o.sh || 'sh') + ')"><rect x="' + (-w / 2) + '" y="' + (-h / 2) + '" width="' + w + '" height="' + h + '" fill="' + col(bg) + '"/>' +
    '<g transform="scale(' + (o.unflip ? -1 : 1) + ' 1)"><text' + (o.name ? ' data-n="' + o.name + '"' : '') + ' data-size="' + size + '" data-lsr="0.353" data-max="' + (w - 24) + '" x="' + f2(ls / 2) + '" y="' + f2(size * 0.353) + '" text-anchor="middle" font-family="' + FONT + '" font-size="' + size + '" font-weight="600" letter-spacing="' + f2(ls) + '" fill="' + col(tc) + '">' + esc(o.text || '') + '</text></g></g>';
}
/* freier Augenbalken in Bühnenkoordinaten: {x,y,w,h,color,text,textColor,rot,size,name,wob} */
P.bar = function (o) {
  return '<g data-wob="' + (o.wob || 0) + '"><g transform="translate(' + o.x + ' ' + o.y + ')">' + barSvg(o) + '</g></g>';
};

/* Wendel (vertikal, wie Vorlage c1/c2): n Windungen ab (x0,y0), dir +1 = Ausbuchtung nach rechts, -1 nach links; danach Auslauf zum Punkt (ex,ey) */
function vcoil(x0, y0, n, dir, ex, ey) {
  var a = 50 * dir, d = 'M' + x0 + ',' + y0, i;
  for (i = 0; i < n; i++) d += ' c0,30 ' + a + ',30 ' + a + ',9 c0,-21 ' + (-a) + ',-21 ' + (-a) + ',12';
  var ye = y0 + 21 * n;
  return d + ' C' + x0 + ',' + (ye + 47) + ' ' + f2(ex - (ex - x0) * 0.5) + ',' + (ey - 35) + ' ' + ex + ',' + ey;
}
function cablePaths(d, color, sig, sigColor, width) {
  var s = '<path d="' + d + '" fill="none" stroke="' + col(color) + '" stroke-width="' + (width || 3.5) + '" stroke-linecap="round" stroke-linejoin="round"/>';
  if (sig) s += '<path data-sig="' + sig.join(',') + '" visibility="hidden" pathLength="1000" d="' + d + '" fill="none" stroke="' + col(sigColor || 'nacht') + '" stroke-width="' + ((width || 3.5) + 1.5) + '" stroke-linecap="round" stroke-dasharray="90 1000"/>';
  return s;
}

/* Hörer am Kopf (Muschel am Ohr, Bügel zum Mund) in Kopf-Koordinaten. */
function headsetSvg(o, sh) {
  var h = o.headset, s = '';
  if (h.cable) {
    var cb = typeof h.cable === 'object' ? h.cable : {};
    var tail = cb.tailL || (cb.tail ? toLocal(o, cb.tail.x, cb.tail.y) : { x: 560, y: 752 });
    s += cablePaths(vcoil(300, 598, cb.loops || 6, 1, f2(tail.x), f2(tail.y)), cb.color || 'ziegel', cb.sig, cb.sigColor, 3.5);
  }
  s += '<g' + (h.ring ? ' data-ring="' + [].concat(h.ring).join(',') + '"' : '') + ' data-pivot="232 474" filter="url(#' + sh + ')">' +
    '<path d="M236,508 Q262,622 370,574" fill="none" stroke="#15130F" stroke-width="24" stroke-linecap="round"/>' +
    '<ellipse cx="232" cy="474" rx="30" ry="40" transform="rotate(-18 232 474)" fill="#15130F"/>' +
    '<ellipse cx="378" cy="556" rx="22" ry="30" transform="rotate(42 378 556)" fill="#15130F"/>' +
    '<path d="M248,522 Q272,606 358,572" fill="none" stroke="#F2ECE3" stroke-width="2" opacity=".45" stroke-linecap="round"/></g>';
  return s;
}

/* Marmorkopf.
   o: kind 'hermes'|'other', x,y (Mitte des Kopfs), scale, flip,
      helm (Farbe), band (bool), cap (Farbe Haarkappe, nur 'other'),
      bar {text,color,textColor,name,size,rot} | null, headset {ring:'cue'|[cues], cable:{color,tail:{x,y},loops,sig:[lineIds],sigColor}|true|null} | null,
      wing (bool, nur hermes, Vorgabe true), wingFast 'ring1:0.4', strips {t0,dur} | null, talk [lineIds] | null,
      propsAt (lokale s: Flügel/Balken/Hörer erscheinen erst dann), name (Gruppenname).
   Rückgabe {svg, anchors, pt(lx,ly)}; anchors in Bühnenkoordinaten. */
P.head = function (o) {
  o = Object.assign({ nose: true, kind: 'hermes', x: 270, y: 480, scale: 1, flip: false, helm: 'ziegel', band: true, cap: 'sandgold', bar: null, headset: null, wing: null, strips: null, talk: null, propsAt: null, bust: false, ear: null, breakAt: null }, o);
  if (o.wing == null) o.wing = o.kind === 'hermes';
  if (o.ear == null) o.ear = !o.headset;
  var broken = o.nose === false, hd = headD(!broken, o.bust);
  var id = uid('hd'), sh = o.flip ? 'shF' : 'sh', st = o.strips ? { t0: o.strips.t0 || 0, dur: o.strips.dur || 0.9, x0: 76, count: 8 } : null;
  var foot = o.bust ? '<g filter="url(#' + sh + ')"><g filter="url(#marble)"><path d="' + FOOT_D + '" fill="#E4DFD5"/></g></g>' : '';
  var marble = foot + '<g filter="url(#' + sh + ')"><g filter="url(#marble)">' + stripLayer(id, '<path d="' + hd + '" fill="#F1EEE7"/>', st) + '</g></g>';
  // Gesichtsdetails: Nasenflügel, Ohr, Bruchfläche (dunkler, ab breakAt), Schatten unter Kinn / an der Brust
  var face = '';
  if (!broken) face += '<path d="' + ALA_D + '" fill="#97907F" opacity=".75"/>';
  else {
    var brk = '<polygon points="' + ZPTS(NOSE_Z) + ' ' + ZPTS(BRK_IN.slice(1, -1).reverse()) + '" fill="#9C9589"/>' +
      '<polyline points="' + ZPTS(NOSE_Z) + '" fill="none" stroke="#7E776C" stroke-width="2.5" stroke-linejoin="miter"/>';
    face += o.breakAt != null ? P.at(brk, o.breakAt) : brk;
  }
  if (o.ear) face += '<g filter="url(#' + sh + ')"><g filter="url(#marble)"><path d="' + EAR_D + '" fill="#DAD4C9"/></g></g><path d="' + EAR_IN + '" fill="#A39C90" opacity=".6"/>';
  var chest = o.bust ? '<polygon points="320,619 350,612 362,700 398,790 398,828 300,828 312,700" fill="#000" opacity=".07"/><polygon points="96,828 394,828 394,820 98,818" fill="#000" opacity=".1"/>' : '';
  var dots = stripLayer(id, '<g clip-path="url(#' + id + '-hc)"><rect x="60" y="360" width="180" height="' + (o.bust ? 470 : 400) + '" fill="url(#dotsK)" opacity=".26"/><polygon points="350,612 320,619 308,668 236,612 262,580" fill="#000" opacity=".14"/>' + chest + face + '</g>', st);
  var top;
  if (o.kind === 'hermes') top = '<path d="' + HELM_D + '" fill="' + col(o.helm) + '"/>' + (o.band ? '<path d="' + BAND_D + '" fill="none" stroke="#C8A673" stroke-width="7"/>' : '');
  else top = '<path d="' + CAP_D + '" fill="' + col(o.cap) + '"/>';
  var helm = '<g filter="url(#' + sh + ')">' + stripLayer(id, top, st) + '</g>';
  var body = marble + dots + helm;
  var props = '';
  if (o.wing) props += P.wing({ x: 65, y: 33, w: 218, h: 330, flip: true, fastCue: o.wingFast, sh: sh });
  if (o.bar) props += '<g data-wob="' + (o.bar.wob || 0) + '" data-ws="' + o.scale + '"><g transform="translate(300 405)">' + barSvg(Object.assign({ unflip: o.flip, sh: sh, size: Math.max(17, f2(14 / o.scale)) }, o.bar)) + '</g></g>';
  if (o.headset) props += headsetSvg(o, sh);
  if (o.propsAt != null && props) props = P.at(props, o.propsAt);
  var piv = o.bust ? FOOT : NECK;     // Büste kippt beim Sprechen auf ihrem Fuß, Kopf allein um den Hals
  var talk = o.talk ? ' data-talk="' + o.talk.join(',') + '" data-pivot="' + piv[0] + ' ' + piv[1] + '"' : '';
  var svg = '<g' + (o.name ? ' data-n="' + o.name + '"' : '') + ' transform="' + matrix(o) + '"><defs><clipPath id="' + id + '-hc"><path d="' + hd + '"/></clipPath>' + stripClips(id, st) + '</defs><g' + talk + '>' + body + props + '</g></g>';
  var pt = ptFn(o);
  return {
    svg: svg, pt: pt,
    anchors: { center: pt(262, 504), bar: pt(300, 405), ear: pt(232, 474), mouth: pt(378, 556), neck: pt(NECK[0], NECK[1]), top: pt(230, 258), face: pt(414, 500), wingRoot: pt(218, 330), cable: pt(300, 598),
      foot: pt(FOOT[0], FOOT[1]), footL: pt(182, 876), footR: pt(312, 876), chin: pt(380, 596) }
  };
};
/* Marmorkopf Gegenüber (ohne Helm, Haarkappe wählbar): P.other({cap:'sandgold', ...}) */
P.other = function (o) { return P.head(Object.assign({}, o, { kind: 'other' })); };

/* ---------- Abgebrochenes Nasenstück (zu Kopf mit nose:false) ----------
   o: dieselben x, y, scale, flip wie der Kopf; name (Vorgabe 'nose'); attached:true = ohne Schatten (sitzt nahtlos am Kopf).
   Rückgabe {svg, center (Bühnenkoordinaten, Drehpunkt), shadow ('url(#sh)'|'url(#shF)'), pt}.
   Elemente: data-n=name (Stück, per R.move verschieben/drehen; Schatten bleibt dabei in Bühnenrichtung) und data-n=name+'Sh'
   (Schatten-Gruppe: R.set(el,'filter','none'|ret.shadow) – z. B. erst ab dem Bruch). */
P.nose = function (o) {
  o = Object.assign({ x: 270, y: 480, scale: 1, flip: false, name: 'nose', attached: false, breakAt: null }, o);
  var sh = o.flip ? 'shF' : 'sh';
  // Umriss: Nasenwurzel -> Rücken -> Spitze -> Unterseite -> zurück entlang der Bruchkante (0,7 px in den Kopf hinein: keine Haarlinie)
  var d = 'M' + ZPATH([NOSE_Z[0]], -0.7) + NOSE_OUT + ' L' + ZPATH(NOSE_Z.slice(1, -1).reverse(), -0.7) + 'Z';
  // Bruchfläche am Stück: schmaler dunkler Streifen entlang der Kante (erst ab breakAt, damit sie am heilen Gesicht nicht zu sehen ist)
  var brk = '<polygon points="' + ZPTS(NOSE_Z, -0.7) + ' ' + ZPTS(NOSE_Z.slice(1, -1).reverse(), 4) + '" fill="#B3AC9F"/>';
  if (o.breakAt != null) brk = P.at(brk, o.breakAt);
  var pt = ptFn(o);
  return {
    svg: '<g data-n="' + o.name + 'Sh" filter="' + (o.attached ? 'none' : 'url(#' + sh + ')') + '"><g data-n="' + o.name + '"><g transform="' + matrix(o) + '"><g filter="url(#marble)"><path d="' + d + '" fill="#F1EEE7"/></g>' +
      '<path d="' + ALA_D + '" fill="#97907F" opacity=".75"/>' + brk + '</g></g></g>',
    center: pt(382, 470), shadow: 'url(#' + sh + ')', pt: pt
  };
};

/* ---------- Wendelkabel zwischen zwei Punkten (wie Vorlage c3) ----------
   o: from, to ({x,y}|[x,y]), color, width, sig [lineIds] (dunkles Stück läuft von `from` nach `to`), sigColor */
P.cable = function (o) {
  var a = xy(o.from), b = xy(o.to), dx = b.x - a.x, dy = b.y - a.y, len = Math.sqrt(dx * dx + dy * dy), ang = Math.atan2(dy, dx) * 180 / Math.PI;
  var n = Math.max(1, Math.round((len - 30) / 24)), lead = Math.max(2, (len - 24 * n) / 2), d = 'M0,0 h' + f2(lead);
  for (var i = 0; i < n; i++) d += ' c34,0 34,-56 10,-56 c-24,0 -24,56 14,56';
  d += ' h' + f2(lead);
  return '<g transform="translate(' + f2(a.x) + ' ' + f2(a.y) + ') rotate(' + f2(ang) + ')">' + cablePaths(d, o.color || 'creme', o.sig, o.sigColor, o.width || 3.5) + '</g>';
};

/* ---------- Klassischer Hörer ----------
   o: x,y (Mitte des Hörers), scale, rot, ring ('ring3'|[cues]), cable {color,tail:{x,y},loops,dir} | null,
      wings (true | {at:lokale s}) – zwei Flügel wie Vorlage c2, wingFast ('ring1:0.4'), name (Gruppe um Hörer+Flügel, z.B. zum Abheben) */
P.phone = function (o) {
  o = Object.assign({ x: 270, y: 466, scale: 1, rot: 0, ring: null, cable: { color: 'nacht' }, wings: false }, o);
  var m = 'translate(' + f2(o.x) + ' ' + f2(o.y) + ') scale(' + o.scale + ') translate(-270 -430)';
  var cable = '';
  if (o.cable) {
    var cb = o.cable, tail = cb.tail ? { x: (cb.tail.x - o.x) / o.scale + 270, y: (cb.tail.y - o.y) / o.scale + 430 } : { x: -20, y: 724 };
    cable = '<g transform="' + m + '">' + cablePaths(vcoil(160, 432, cb.loops || 10, -1, f2(tail.x), f2(tail.y)), cb.color || 'nacht', cb.sig, cb.sigColor, 3.5) + '</g>';
  }
  var wings = '';
  if (o.wings) {
    var fc = o.wingFast, w = '<g transform="' + m + '">' +
      P.wing({ x: 268.5, y: 187, w: 165, h: 250, flip: false, a: 14, b: 30, T: 1.3, fastCue: fc }) +
      P.wing({ x: 106.5, y: 187, w: 165, h: 250, flip: true, a: -14, b: -30, T: 1.3, ph: 0, fastCue: fc }) + '</g>';
    wings = (o.wings && o.wings.at != null) ? P.at(w, o.wings.at) : w;
  }
  var dots = '', k;
  [[196, 438], [344, 438]].forEach(function (c) { [[0, 0], [11, 0], [-11, 0], [0, 11], [0, -11]].forEach(function (d) { dots += '<circle cx="' + (c[0] + d[0]) + '" cy="' + (c[1] + d[1]) + '" r="2.6" fill="#F2ECE3" opacity=".85"/>'; }); });
  var body = '<g transform="' + m + '"><g transform="rotate(' + o.rot + ' 270 430)"><g' + (o.ring ? ' data-ring="' + [].concat(o.ring).join(',') + '"' : '') + ' data-pivot="270 420" filter="url(#sh)">' +
    '<path d="M204,424 Q270,380 336,424" fill="none" stroke="#15130F" stroke-width="24" stroke-linecap="round"/>' +
    '<circle cx="196" cy="438" r="34" fill="#15130F"/><circle cx="344" cy="438" r="34" fill="#15130F"/>' + dots +
    '<path d="M214,410 Q270,374 326,410" fill="none" stroke="#F2ECE3" stroke-width="2" opacity=".4" stroke-linecap="round"/></g></g></g>';
  return cable + named(o.name, wings + body);
};

/* ---------- Säule ----------
   o: x (Mitte), y (Oberkante des Kapitells), h (Länge des Schafts, Vorgabe 460; darf aus dem Bild laufen), scale, strips {t0,dur} */
P.column = function (o) {
  o = Object.assign({ x: 270, y: 470, h: 460, scale: 1, strips: null }, o);
  var id = uid('cl'), h = o.h, st = o.strips ? { t0: o.strips.t0 || 0, dur: o.strips.dur || 0.5, x0: 168, count: 5 } : null;
  var shape = '<rect x="200" y="520" width="140" height="' + h + '"/><polygon points="200,520 340,520 364,496 176,496"/><rect x="168" y="470" width="204" height="26"/>';
  var lines = '';
  for (var i = 0; i < 6; i++) lines += '<line x1="' + (220 + 20 * i) + '" y1="526" x2="' + (220 + 20 * i) + '" y2="' + (520 + h - 40) + '" stroke="#B7B1A6" stroke-width="3" opacity=".8"/>';
  var over = lines + '<rect x="308" y="520" width="32" height="' + h + '" fill="#000" opacity=".1"/><rect x="168" y="492" width="204" height="4" fill="#000" opacity=".12"/>';
  var s = '<g transform="translate(' + f2(o.x) + ' ' + f2(o.y) + ') scale(' + o.scale + ') translate(-270 -470)"><defs>' + stripClips(id, st) + '</defs>' +
    '<g filter="url(#sh)"><g filter="url(#marble)" fill="#F1EEE7">' + stripLayer(id, shape, st) + '</g></g>' + stripLayer(id, over, st) + '</g>';
  return s;
};

/* ---------- Große Scheibe mit Raster ---------- */
P.disc = function (o) {
  var c = o.color || 'sandgold', pat = { sandgold: ['dotsG', 0.45], ziegel: ['dotsR', 0.5], nacht: ['dotsN', 0.5] }[c] || ['dotsG', 0.45];
  var s = '<circle cx="' + o.cx + '" cy="' + o.cy + '" r="' + o.r + '" fill="' + col(c) + '"/>';
  if (o.raster !== false) s += '<circle cx="' + o.cx + '" cy="' + o.cy + '" r="' + o.r + '" fill="url(#' + pat[0] + ')" opacity="' + pat[1] + '"/>';
  return o.sun === false ? s : '<g data-sun="' + (o.ph || 0) + '">' + s + '</g>';
};

/* ---------- Papierfläche mit Schatten (wackelt) ----------
   o: x,y,w,h | points "x,y x,y ..." | cx,cy,r ; color ; wob (0/1) */
P.paper = function (o) {
  var shape = o.points ? '<polygon points="' + o.points + '" fill="' + col(o.color) + '"/>' :
    o.r ? '<circle cx="' + o.cx + '" cy="' + o.cy + '" r="' + o.r + '" fill="' + col(o.color) + '"/>' :
    '<rect x="' + o.x + '" y="' + o.y + '" width="' + o.w + '" height="' + o.h + '" fill="' + col(o.color) + '"/>';
  return '<g data-wob="' + (o.wob || 0) + '"><g filter="url(#sh)">' + shape + '</g></g>';
};

/* ---------- Kleiner Papierstreifen mit Text (um 6° gedreht) ----------
   o: x,y (Mitte), text, color (Vorgabe nacht), textColor, rot (6), size (15), wob, name (Text-Element zum Wechseln) */
P.tag = function (o) {
  var size = o.size || 15, ls = size * 0.12, w = o.w || Math.round(String(o.text || '').length * (size * 0.62 + ls) + 28), h = Math.round(size * 1.9), bg = o.color || 'nacht';
  var tc = o.textColor || (isLight(bg) ? 'nacht' : 'creme');
  return '<g data-wob="' + (o.wob || 0) + '"><g transform="translate(' + o.x + ' ' + o.y + ') rotate(' + (o.rot != null ? o.rot : 6) + ')" filter="url(#sh)"><rect x="' + (-w / 2) + '" y="' + (-h / 2) + '" width="' + w + '" height="' + h + '" fill="' + col(bg) + '"/>' +
    '<text' + (o.name ? ' data-n="' + o.name + '"' : '') + ' data-size="' + size + '" data-lsr="0.12" data-max="' + (w - 16) + '" x="' + f2(ls / 2) + '" y="' + f2(size * 0.353) + '" text-anchor="middle" font-family="' + FONT + '" font-size="' + size + '" font-weight="600" letter-spacing="' + f2(ls) + '" fill="' + col(tc) + '">' + esc(o.text || '') + '</text></g></g>';
};

/* ---------- Museum ---------- */
function txt(x, y, s, size, color, anchor, ls) {
  return '<text x="' + f2(x) + '" y="' + f2(y) + '"' + (anchor ? ' text-anchor="' + anchor + '"' : '') + ' font-family="' + FONT + '" font-size="' + size + '" font-weight="600" letter-spacing="' + f2(ls != null ? ls : size * 0.12) + '" fill="' + col(color) + '">' + esc(s) + '</text>';
}
/* Sockel (Museums-Podest, hochkant): x = Mitte, y = Oberkante, w = Breite, h = Höhe (Vorgabe bis unter den Bildrand), color (nacht),
   label: ['BUST OF A MAN', '300 B.C.'] | 'Text' | null – Schildchen vorn unter der Deckplatte, labelColor (sandgold), labelSize (12), labelY (Abstand von oben) */
P.pedestal = function (o) {
  o = Object.assign({ x: 270, y: 700, w: 200, color: 'nacht', label: null, labelColor: 'sandgold', labelSize: 12 }, o);
  var h = o.h || (990 - o.y), x0 = o.x - o.w / 2, capH = 16, capO = 9;
  var s = '<g filter="url(#sh)"><rect x="' + f2(x0) + '" y="' + f2(o.y + capH) + '" width="' + o.w + '" height="' + f2(h - capH) + '" fill="' + col(o.color) + '"/></g>' +
    '<g filter="url(#sh)"><rect x="' + f2(x0 - capO) + '" y="' + f2(o.y) + '" width="' + (o.w + 2 * capO) + '" height="' + capH + '" fill="' + col(o.color) + '"/></g>' +
    '<rect x="' + f2(x0 - capO) + '" y="' + f2(o.y + capH - 3) + '" width="' + (o.w + 2 * capO) + '" height="3" fill="#000" opacity=".35"/>';
  if (o.label) {
    var lines = [].concat(o.label), sz = o.labelSize, lh = sz * 1.35, maxLen = Math.max.apply(null, lines.map(function (l) { return l.length; }));
    var lw = Math.min(o.w - 16, Math.round(maxLen * sz * 0.74 + 22)), lhgt = Math.round(lines.length * lh + sz * 0.9), ly = o.y + capH + (o.labelY != null ? o.labelY : 14);
    var tc = isLight(o.labelColor) ? 'nacht' : 'creme', t = '';
    lines.forEach(function (l, i) { t += txt(o.x, ly + sz * 0.45 + lh * (i + 0.5) + sz * 0.33, l, i ? sz * 0.9 : sz, tc, 'middle'); });
    s += '<g filter="url(#sh)"><rect x="' + f2(o.x - lw / 2) + '" y="' + f2(ly) + '" width="' + lw + '" height="' + lhgt + '" fill="' + col(o.labelColor) + '"/></g>' + t;
  }
  return named(o.name, s);
};
/* Absperrkordel: zwei Pfosten (x1, x2) mit Kugel oben (y = Oberkante Pfosten, laufen nach unten aus dem Bild), Kordel hängt um sag px durch.
   o: x1, x2, y, sag (34), color (ziegel), post (sandgold), wob */
P.rope = function (o) {
  o = Object.assign({ sag: 34, color: 'ziegel', post: 'sandgold', wob: 0 }, o);
  var y = o.y, a = y + 8, mid = (o.x1 + o.x2) / 2;
  var post = function (x) { return '<g filter="url(#sh)"><rect x="' + f2(x - 4.5) + '" y="' + f2(y + 4) + '" width="9" height="' + f2(990 - y) + '" fill="' + col(o.post) + '"/><circle cx="' + f2(x) + '" cy="' + f2(y) + '" r="9" fill="' + col(o.post) + '"/></g>'; };
  var cord = '<g filter="url(#sh)"><path d="M' + f2(o.x1) + ',' + f2(a) + ' Q' + f2(mid) + ',' + f2(a + 2 * o.sag) + ' ' + f2(o.x2) + ',' + f2(a) + '" fill="none" stroke="' + col(o.color) + '" stroke-width="8" stroke-linecap="round"/></g>';
  var hooks = '<circle cx="' + f2(o.x1 + 7) + '" cy="' + f2(a + 2) + '" r="5" fill="none" stroke="' + col(o.post) + '" stroke-width="3"/><circle cx="' + f2(o.x2 - 7) + '" cy="' + f2(a + 2) + '" r="5" fill="none" stroke="' + col(o.post) + '" stroke-width="3"/>';
  return '<g data-wob="' + o.wob + '">' + post(o.x1) + post(o.x2) + cord + hooks + '</g>';
};
/* Wandschild aus Papier (linksbündig, Ecke oben links x,y): lines ['ROOM 2', 'ANCIENT GREECE'], color (schiefer), textColor, size (erste Zeile; weitere 0,62×), w, rot (0), wob */
P.sign = function (o) {
  o = Object.assign({ color: 'schiefer', size: 22, rot: 0, wob: 1 }, o);
  var lines = [].concat(o.lines || o.text), tc = o.textColor || (isLight(o.color) ? 'nacht' : 'creme'), pad = 12, t = '', y = pad, wmax = 0;
  lines.forEach(function (l, i) {
    var sz = i ? Math.round(o.size * 0.62) : o.size; y += sz * 0.95;
    t += txt(pad, y, l, sz, tc, null); y += sz * 0.45; wmax = Math.max(wmax, l.length * sz * 0.74);
  });
  var w = o.w || Math.round(wmax + 2 * pad), h = Math.round(y + pad * 0.6);
  return '<g data-wob="' + o.wob + '"><g transform="translate(' + f2(o.x) + ' ' + f2(o.y) + ') rotate(' + o.rot + ')"><g filter="url(#sh)"><rect width="' + w + '" height="' + h + '" fill="' + col(o.color) + '"/></g>' + t + '</g></g>';
};

/* =====================================================================================
   SERIE „Nach Feierabend“: feste Figuren (Büsten) + Museum (Fassade, Saal). Doku: SZENEN-API.md
   ===================================================================================== */
var NUM2 = /(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g;
function rotD(d, ang, px, py) {        // alle Koordinatenpaare eines Pfads um (px,py) drehen
  if (!ang) return d;
  var r = ang * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return d.replace(NUM2, function (m, x, y) { x -= px; y -= py; return f2(px + x * c - y * s) + ',' + f2(py + x * s + y * c); });
}
function bboxD(d) {
  var a = [Infinity, Infinity, -Infinity, -Infinity];
  d.replace(NUM2, function (m, x, y) { x = +x; y = +y; a[0] = Math.min(a[0], x); a[1] = Math.min(a[1], y); a[2] = Math.max(a[2], x); a[3] = Math.max(a[3], y); return m; });
  return a;
}
/* gewellte Kante (Locken/Laub): Punkte verbinden, jeder Abschnitt wölbt sich um k × Länge zur Seite */
function bumpy(pts, k) {
  var d = 'M' + pts[0].join(',');
  for (var i = 1; i < pts.length; i++) {
    var a = pts[i - 1], b = pts[i], kk = Array.isArray(k) ? k[i - 1] : k;
    d += ' Q' + f2((a[0] + b[0]) / 2 + (b[1] - a[1]) * kk) + ',' + f2((a[1] + b[1]) / 2 - (b[0] - a[0]) * kk) + ' ' + b.join(',');
  }
  return d;
}
function hairD(outer, inner, k) { return bumpy(outer, k) + (inner && inner.length ? ' L' + inner.map(function (p) { return p.join(','); }).join(' L') : '') + 'Z'; }
function leaf(x, y, len, w, ang, fill, vein) {   // spitzes Blatt, Stiel bei (x,y), zeigt in Richtung ang
  return '<g transform="translate(' + f2(x) + ' ' + f2(y) + ') rotate(' + f2(ang) + ')"><path d="M0,0 Q' + f2(len * 0.45) + ',' + f2(-w) + ' ' + len + ',0 Q' + f2(len * 0.45) + ',' + f2(w) + ' 0,0Z" fill="' + fill + '"/>' +
    (vein ? '<path d="M2,0 L' + f2(len * 0.8) + ',0" stroke="' + vein + '" stroke-width="1.6"/>' : '') + '</g>';
}
function curls(list, color, wdt) {      // kleine Lockenbögen als Striche
  return list.map(function (c) { return '<path d="M' + c[0] + ',' + c[1] + ' q' + c[2] + ',' + (-c[3]) + ' ' + (2 * c[2]) + ',0 q' + (-c[2] * 0.2) + ',' + (c[3] * 0.8) + ' ' + (-c[2] * 0.9) + ',' + (c[3] * 0.5) + '" fill="none" stroke="' + color + '" stroke-width="' + (wdt || 3) + '" stroke-linecap="round"/>'; }).join('');
}
var GOLD_D = '#8E6F45', MARBLE_D = '#DAD4C9';
var BASE_FH = 'M322,330 L344,392 L352,412 L358,424';
var BASE_LOW = ' L385,524 L394,532 L387,537 L370,540 L383,545 L389,553 Q388,560 377,561 L368,566 Q386,578 380,596 Q373,609 350,612 L320,619 Q306,656 312,700';
var BASE_BACK = ' Q150,650 166,552 Q60,466 140,366 C160,262 290,256 322,330Z';
var TILT_PV = [250, 690];

/* Figuren. Jede: fh (Stirn bis Nasenwurzel), nose (Nase bis Unterseite), low (Lippen/Kinn/Hals), back (Hinterkopf),
   zig (Bruchkante Nasenwurzel->Unterseite), brk (innere Kante der Bruchfläche), ala (Nasenflügel), tilt (° Kopfneigung, - = Kinn hoch),
   size (Größenfaktor), ped (Sockelhöhen-Faktor), ear ('under' Haare drüber | 'over' | false), hair(): Papierflächen in Kopf-Koordinaten */
var CH = {
  caesar: {
    label: 'CAESAR', size: 1, ped: 1.12, tilt: -7, ear: 'under',
    fh: 'M328,322 L347,388 L354,410 L356,424',
    nose: ' L374,437 L393,448 Q401,455 406,466 L432,500 Q440,514 424,518 L404,518 Q394,513 388,519 L384,522',
    low: ' L387,530 L394,537 L386,542 L373,544 L383,550 L387,558 Q385,564 375,565 L367,570 Q394,580 392,602 Q385,618 354,620 L320,624 Q306,656 312,700',
    back: ' Q150,650 166,552 Q62,466 140,364 C160,258 296,250 328,322Z',
    zig: [[356, 424], [345, 436], [357, 447], [343, 459], [356, 471], [342, 483], [355, 495], [345, 507], [365, 516], [384, 522]],
    brk: [[356, 424], [328, 444], [322, 472], [328, 502], [356, 519], [384, 522]],
    ala: 'M421,515 Q398,521 393,504 Q394,490 411,489 Q401,496 403,506 Q406,513 421,515Z',
    hair: function () {
      // kurzes, nach vorn gekämmtes Haar (dunklerer Marmor) + Lorbeerkranz (Sandgold) mit Bändern im Nacken
      var cap = '<g filter="url(#marble)"><path d="M336,352 Q334,334 328,322 C296,248 160,254 138,364 Q116,414 134,458 L156,452 Q166,404 212,384 Q276,364 336,352Z" fill="' + MARBLE_D + '"/></g>' +
        '<path d="M318,356 L344,380 L328,350 M296,362 L318,386 L306,356 M272,368 L290,390 L284,364" fill="' + MARBLE_D + '" stroke="' + MARBLE_D + '" stroke-width="5" stroke-linejoin="round"/>' +
        '<path d="M300,300 Q250,282 196,300 M290,326 Q236,312 178,336 M160,300 Q140,340 150,400" fill="none" stroke="#ABA497" stroke-width="3" stroke-linecap="round"/>';
      var s = '', n = 10, A = [346, 346], B = [120, 376], Cc = [232, 290];
      for (var i = 0; i < n; i++) {
        var t = 0.06 + 0.88 * i / (n - 1), u = 1 - t;
        var x = u * u * A[0] + 2 * u * t * Cc[0] + t * t * B[0], y = u * u * A[1] + 2 * u * t * Cc[1] + t * t * B[1];
        var tx = 2 * u * (Cc[0] - A[0]) + 2 * t * (B[0] - Cc[0]), ty = 2 * u * (Cc[1] - A[1]) + 2 * t * (B[1] - Cc[1]);
        var ang = Math.atan2(ty, tx) * 180 / Math.PI, L = 46 + 16 * Math.sin(Math.PI * t);
        s += leaf(x, y, L, 15, ang + 38, '#C8A673', GOLD_D) + leaf(x, y, L * 0.9, 14, ang - 32, '#C8A673', GOLD_D);
      }
      var band = '<path d="M' + A.join(',') + ' Q' + Cc.join(',') + ' ' + B.join(',') + '" fill="none" stroke="' + GOLD_D + '" stroke-width="6" stroke-linecap="round"/>';
      var ribbons = '<path d="M126,372 L76,434 L90,434 L84,450 L134,384Z M122,384 L96,466 L108,460 L112,474 L132,390Z" fill="#C8A673"/>';
      return { under: cap, over: '<g filter="url(#sh)">' + ribbons + band + s + '</g>' };
    }
  },
  napoleon: {
    label: 'NAPOLEON', size: 0.86, ped: 0.62, tilt: 0, ear: 'under',
    fh: BASE_FH,
    nose: ' L403,481 Q417,497 407,507 L393,511 Q386,507 381,512 L379,516',
    low: ' L384,524 L392,532 L385,537 L370,540 L382,546 L387,554 Q386,561 376,562 L368,567 Q394,578 390,600 Q382,614 352,616 L320,620 Q306,656 312,700',
    back: BASE_BACK,
    zig: [[358, 424], [350, 434], [356, 444], [347, 454], [355, 464], [346, 475], [354, 486], [348, 498], [362, 507], [379, 516]],
    brk: [[358, 424], [340, 442], [335, 468], [339, 494], [356, 510], [379, 516]],
    ala: 'M401,508 Q382,513 379,498 Q380,486 394,486 Q386,492 388,500 Q391,507 401,508Z',
    hair: function () {
      // Uniform: Rock mit hohem Kragen (Nacht, Sandgold-Kanten), Knöpfe, Epaulette; Zweispitz quer mit Kokarde (Schiefer/Creme/Ziegel)
      var coat = '<path d="M148,628 L324,612 L340,700 Q394,750 398,802 L394,828 L96,828 Q80,786 102,750 Q114,728 132,716 L146,690Z" fill="#15130F"/>' +
        '<path d="M148,630 L324,614" stroke="#C8A673" stroke-width="6"/><path d="M324,614 L340,700" stroke="#C8A673" stroke-width="5"/>' +
        '<path d="M146,690 Q240,704 340,700" fill="none" stroke="#C8A673" stroke-width="4"/>' +
        '<circle cx="368" cy="752" r="7" fill="#C8A673"/><circle cx="380" cy="790" r="7" fill="#C8A673"/>' +
        '<g filter="url(#sh)"><path d="M108,744 Q160,716 232,728 L234,748 Q170,744 106,766Z" fill="#C8A673"/>' +
        '<path d="M116,764 L114,800 M134,758 L134,796 M152,752 L154,792 M170,748 L174,788 M188,746 L192,784 M206,746 L210,780 M224,748 L228,776" stroke="#C8A673" stroke-width="7"/></g>';
      var hat = '<g filter="url(#sh)"><path d="M58,392 Q86,322 148,272 Q234,202 324,246 Q392,282 426,380 Q384,348 330,344 Q250,340 178,356 Q118,368 58,392Z" fill="#15130F"/>' +
        '<path d="M66,384 Q118,362 178,352 Q250,338 330,340 Q382,344 420,370" fill="none" stroke="#C8A673" stroke-width="5"/>' +
        '<circle cx="352" cy="312" r="23" fill="#465C68"/><circle cx="352" cy="312" r="15" fill="#F2ECE3"/><circle cx="352" cy="312" r="7" fill="#8E6F45"/>' +
        '<path d="M352,289 L346,262 M352,289 L358,262" stroke="#C8A673" stroke-width="4"/></g>';
      return { under: coat, over: hat };
    }
  },
  alexander: {
    label: 'ALEXANDER', size: 1, ped: 1, tilt: -3, ear: false,
    fh: 'M334,330 L350,376 L362,404 L366,416',
    nose: ' L404,476 Q418,493 407,504 L393,509 Q386,505 381,510 L378,515',
    low: ' L383,523 L392,531 L386,537 L371,540 L384,546 L389,554 Q387,562 376,563 L368,567 Q382,580 376,595 Q366,606 346,607 L320,616 Q306,656 312,700',
    back: ' Q150,650 166,552 Q60,466 140,366 C160,262 296,262 334,330Z',
    zig: [[366, 416], [356, 428], [363, 440], [353, 452], [361, 464], [351, 476], [359, 488], [350, 500], [362, 508], [378, 515]],
    brk: [[366, 416], [346, 436], [338, 464], [341, 492], [358, 510], [378, 515]],
    ala: 'M402,506 Q382,511 379,496 Q380,484 394,484 Q386,490 388,499 Q391,505 402,506Z',
    hair: function () {
      // kurzes, zerzaustes Haar eng am Schädel (Sandgold): kantige Büschel zeigen nach hinten, vorn die hochstehende Stirnlocke (Anastole);
      // schmales Diadem-Band (Creme) quer über den Kopf, hinten geknotet, zwei kurze Enden; Ohr frei (über dem Haar), bartlos
      var hair = 'M344,356 L352,332 L364,304 L378,266 L360,278 L348,266 L336,292 L313,276 L308,291 L283,263 L281,279 L249,258 L252,274 L217,261 L223,275 L185,271 L195,284 ' +
        'L157,289 L169,299 L134,314 L149,321 L120,345 L136,347 L111,364 L126,370 L95,390 L111,394 L84,421 L100,421 L87,454 L97,451 L93,487 L101,480 L107,516 L113,507 L127,540 ' +
        'L150,532 L170,522 L186,494 L198,462 L214,440 L242,432 L258,452 L262,478 L272,446 L286,412 L310,386 L332,368Z';
      var cuts = '<path d="M364,290 L348,316 M283,265 L274,290 M249,260 L244,286 M217,263 L218,290 M185,273 L190,298 M157,291 L166,314 M120,347 L134,362 M95,392 L112,402" fill="none" stroke="' + GOLD_D + '" stroke-width="3.4" stroke-linecap="round"/>';
      var ear = '<g filter="url(#sh)"><g filter="url(#marble)"><path d="' + EAR_D + '" fill="#DAD4C9"/></g></g><path d="' + EAR_IN + '" fill="#A39C90" opacity=".6"/>';
      var band = '<path d="M339,336 Q236,312 104,360 L102,374 Q236,328 343,350Z" fill="#F2ECE3"/>' +
        '<path d="M112,368 L66,420 L80,424 L76,440 L118,382Z M110,378 L84,456 L96,452 L98,468 L120,384Z" fill="#F2ECE3"/>' +
        '<path d="M100,362 L122,358 L124,384 L102,390Z" fill="#E4DCCD"/>';
      return { under: '', over: '<g filter="url(#sh)"><path d="' + hair + '" fill="#C8A673"/></g>' + cuts + ear + '<g filter="url(#sh)">' + band + '</g>' };
    }
  },
  socrates: {
    label: 'SOCRATES', size: 1.02, ped: 0.86, tilt: 0, ear: 'over',
    fh: 'M342,316 Q358,350 356,384 L358,404 L350,428',
    nose: ' L364,446 L382,464 Q402,478 397,494 Q390,505 377,503 Q370,499 366,505 L363,512',
    low: ' L370,522 L384,532 L380,560 Q388,584 374,604 L330,622 Q306,656 312,700',
    back: ' Q150,650 160,560 Q44,470 112,348 C140,214 318,206 342,316Z',
    zig: [[350, 428], [342, 438], [350, 448], [341, 459], [350, 470], [342, 481], [351, 493], [363, 512]],
    brk: [[350, 428], [334, 446], [330, 472], [340, 500], [363, 512]],
    ala: 'M394,497 Q377,503 372,490 Q373,479 386,478 Q379,484 381,491 Q384,497 394,497Z',
    hair: function () {
      // Glatze; Haarkranz hinten + großer Vollbart (Schiefer)
      var fringe = hairD([[226, 404], [190, 394], [152, 400], [118, 418], [94, 448], [84, 486], [92, 524], [112, 556], [146, 578]], [[176, 556], [196, 512], [212, 468], [228, 432]], -0.3);
      var beard = hairD([[352, 506], [382, 530], [400, 562], [410, 600], [406, 640], [390, 676], [364, 702], [330, 712], [294, 702], [264, 678], [242, 646], [228, 606]],
        [[218, 560], [220, 506], [236, 462], [262, 470], [296, 492], [330, 504]], -0.34);
      var must = '<path d="M352,506 Q376,500 394,512 Q402,524 392,532 Q372,520 352,522Z" fill="#465C68"/>';
      var lines = curls([[330, 560, 14, 12], [366, 600, 14, 12], [300, 620, 14, 12], [344, 650, 14, 12], [270, 580, 12, 10], [376, 652, 12, 10], [130, 470, 12, 10], [120, 520, 12, 10]], '#2E3D45', 3);
      return { under: '', over: '<g filter="url(#sh)"><path d="' + fringe + '" fill="#465C68"/><path d="' + beard + '" fill="#465C68"/>' + must + '</g>' + lines };
    }
  },
  marcus: {
    label: 'MARCUS', size: 1, ped: 0.94, tilt: 3, ear: 'under',
    fh: 'M322,334 L342,392 L350,412 L356,424',
    nose: ' L404,486 Q418,502 407,511 L393,514 Q386,510 381,514 L378,518',
    low: BASE_LOW,
    back: BASE_BACK,
    zig: [[356, 424], [348, 435], [355, 446], [346, 457], [354, 468], [345, 480], [353, 492], [347, 504], [362, 511], [378, 518]],
    brk: [[356, 424], [338, 443], [333, 470], [338, 497], [356, 513], [378, 518]],
    ala: 'M404,511 Q384,516 381,501 Q382,488 397,488 Q389,495 391,503 Q394,510 404,511Z',
    hair: function () {
      // dichte kurze Locken + gelockter Vollbart (Nacht)
      var hair = hairD([[332, 376], [344, 344], [334, 308], [308, 278], [272, 256], [232, 248], [194, 254], [160, 270], [130, 296], [108, 330], [96, 370], [94, 412], [102, 452], [118, 490], [142, 520]],
        [[172, 506], [190, 466], [222, 434], [262, 414], [300, 400], [332, 376]], -0.42);
      var beard = hairD([[368, 568], [392, 582], [402, 608], [396, 636], [376, 658], [348, 670], [314, 670], [282, 658], [254, 636], [234, 604]],
        [[224, 560], [228, 506], [244, 462], [254, 434], [272, 446], [288, 490], [314, 528], [344, 552], [368, 568]], -0.42);
      var must = '<path d="M368,522 Q388,520 398,534 Q384,540 368,534Z" fill="#15130F"/>';
      var dots = curls([[290, 286, 12, 10], [236, 276, 12, 10], [182, 292, 12, 10], [140, 340, 12, 10], [124, 400, 12, 10], [130, 460, 12, 10], [300, 610, 12, 10], [344, 630, 12, 10], [262, 590, 12, 10], [326, 572, 10, 8]], '#3A342C', 3);
      return { under: '', over: '<g filter="url(#sh)"><path d="' + hair + '" fill="#15130F"/><path d="' + beard + '" fill="#15130F"/>' + must + '</g>' + dots };
    }
  }
};
P.CH = CH; P.EAR = { D: EAR_D, IN: EAR_IN, MARBLE_D: MARBLE_D, GOLD_D: GOLD_D, leaf: leaf, curls: curls, bumpy: bumpy, hairD: hairD };
P.CHARACTERS = Object.keys(CH);

/* Figur als Büste (optional mit Sockel).
   P.character(name, o) – name: 'caesar'|'napoleon'|'alexander'|'socrates'|'marcus'
   o: x,y = Mitte des Kopfs (wie P.head)  ODER  x + floor = Sockelmitte und Fußboden-Linie (Sockel steht auf floor, Höhe je Figur),
      scale (Figurgröße wird mit size der Figur multipliziert, Napoleon also automatisch kleiner), flip (Blick nach links),
      bar {text,color,textColor,name,size,rot,wob,w} | null, nose (false = abgebrochen), breakAt, bust (true), talk [lineIds], name,
      ped {w, h, dx, color, label, labelSize, labelColor} | false (nur mit floor; Vorgabe: Schild mit Namen).
   Rückgabe {svg (Sockel + Büste), bustSvg, pedSvg, anchors {center, bar, face, mouth, top, foot, pedTop, chin}, pt(lx,ly), s (wirkliche Skalierung)} */
P.character = function (name, o) {
  var c = CH[name]; if (!c) throw new Error('unbekannte Figur ' + name);
  o = Object.assign({ x: 270, y: 480, scale: 1, flip: false, bar: null, nose: true, breakAt: null, bust: true, talk: null, name: null, floor: null, ped: {} }, o);
  var s = o.scale * c.size, fs = o.flip ? -1 : 1, ped = o.ped, pedSvg = '', pedTop = null;
  var G = { x: o.x, y: o.y, scale: s, flip: o.flip };
  if (o.floor != null) {
    var pc = ped || {}, pH = pc.h != null ? pc.h : 0.62 * 604 * s * c.ped / c.size;
    pedTop = o.floor - pH;
    G.x = o.x - fs * s * (FOOT[0] - REF[0]); G.y = pedTop - s * (FOOT[1] - REF[1]);
    if (ped !== false) {
      var lab = pc.label !== undefined ? pc.label : c.label, lsz = pc.labelSize || Math.max(8, Math.min(14, f2(26 * s)));
      var need = lab ? String([].concat(lab)[0]).length * lsz * 0.7 + 20 : 0;
      var pw = Math.max(pc.w || 300 * s, need);
      pedSvg = P.pedestal({ x: o.x + fs * (pc.dx != null ? pc.dx : 0), y: pedTop, w: f2(pw), h: f2(pH + 14), color: pc.color || 'nacht', label: lab, labelSize: lsz, labelColor: pc.labelColor || 'sandgold', labelY: pc.labelY != null ? pc.labelY : f2(Math.max(8, 30 * s)), name: pc.name });
    }
  }
  var id = uid('ch'), sh = o.flip ? 'shF' : 'sh', T = c.tilt || 0, pv = TILT_PV, broken = o.nose === false;
  var front = rotD(c.fh + (broken ? ' L' + ZPATH(c.zig.slice(1)) : c.nose) + (o.low != null ? o.low : c.low), T, pv[0], pv[1]);   // o.low: Lippen/Kinn-Ersatz (offener Mund als Kerbe im Umriss)
  var hd = front + (o.bust ? BUST_CUT : NECK_CUT) + rotD(c.back, T, pv[0], pv[1]);
  var rot = function (inner) { return T ? '<g transform="rotate(' + T + ' ' + pv[0] + ' ' + pv[1] + ')">' + inner + '</g>' : inner; };
  var hair = c.hair(o);
  var foot = o.bust ? '<g filter="url(#' + sh + ')"><g filter="url(#marble)"><path d="' + FOOT_D + '" fill="#E4DFD5"/></g></g>' : '';
  var marble = '<g filter="url(#' + sh + ')"><g filter="url(#marble)"><path d="' + hd + '" fill="#F1EEE7"/></g></g>';
  var face = '';
  if (!broken) face = '<path d="' + c.ala + '" fill="#97907F" opacity=".75"/>';
  else {
    var brk = '<polygon points="' + ZPTS(c.zig) + ' ' + ZPTS(c.brk.slice(1, -1).reverse()) + '" fill="#8F887C"/><polyline points="' + ZPTS(c.zig) + '" fill="none" stroke="#6E675C" stroke-width="3"/>';
    face = o.breakAt != null ? P.at(brk, o.breakAt) : brk;
  }
  var chest = o.bust ? '<polygon points="320,619 350,612 362,700 398,790 398,828 300,828 312,700" fill="#000" opacity=".07"/>' : '';
  var shade = '<g clip-path="url(#' + id + '-hc)"><rect x="40" y="300" width="200" height="540" fill="url(#dotsK)" opacity=".24"/>' + chest +
    rot('<polygon points="350,612 320,619 308,668 236,612 262,580" fill="#000" opacity=".14"/>' + face) + '</g>';
  var ear = '<g filter="url(#' + sh + ')"><g filter="url(#marble)"><path d="' + EAR_D + '" fill="#DAD4C9"/></g></g><path d="' + EAR_IN + '" fill="#A39C90" opacity=".6"/>';
  var shF = function (str) { return o.flip ? str.replace(/url\(#sh\)/g, 'url(#shF)') : str; };
  if (o.headset) ear = '';           // Hörer liegt auf dem Ohr
  var body = foot + marble + shade + shF(hair.under || '') + rot((c.ear === 'under' ? ear : '') + shF(hair.over || '') + (c.ear === 'over' ? ear : ''));
  var props = '';
  if (o.bar) props += rot('<g data-wob="' + (o.bar.wob || 0) + '" data-ws="' + s + '"><g transform="translate(300 405)">' + barSvg(Object.assign({ unflip: o.flip, sh: sh, size: Math.max(17, f2(13 / s)) }, o.bar)) + '</g></g>');
  if (o.headset) {                   // Hörer am Ohr (wie P.head): Kabelende in Bühnenkoordinaten, gegen die Kopfneigung zurückgedreht
    var hs = Object.assign({}, o.headset), cb = hs.cable;
    if (cb && typeof cb === 'object' && cb.tail) {
      var tl = toLocal(G, cb.tail.x, cb.tail.y), r0 = -T * Math.PI / 180, ddx = tl.x - pv[0], ddy = tl.y - pv[1];
      hs.cable = Object.assign({}, cb, { tail: null, tailL: { x: pv[0] + ddx * Math.cos(r0) - ddy * Math.sin(r0), y: pv[1] + ddx * Math.sin(r0) + ddy * Math.cos(r0) } });
    }
    props += rot(headsetSvg(Object.assign({}, G, { headset: hs }), sh));
  }
  var talk = o.talk ? ' data-talk="' + o.talk.join(',') + '" data-pivot="' + FOOT[0] + ' ' + FOOT[1] + '"' : '';
  var bustSvg = '<g' + (o.name ? ' data-n="' + o.name + '"' : '') + ' transform="' + matrix(G) + '"><defs><clipPath id="' + id + '-hc"><path d="' + hd + '"/></clipPath></defs><g' + talk + '>' + body + props + '</g></g>';
  var pt = ptFn(G), rp = function (lx, ly) { var r = T * Math.PI / 180, dx = lx - pv[0], dy = ly - pv[1]; return pt(pv[0] + dx * Math.cos(r) - dy * Math.sin(r), pv[1] + dx * Math.sin(r) + dy * Math.cos(r)); };
  // Lage des Nasenstücks (P.characterNose mit scale = o.scale, flip = o.flip), wenn es nahtlos im Gesicht sitzen soll
  var nb = bboxD('M' + ZPATH([c.zig[0]]) + c.nose + ' L' + ZPATH(c.zig.slice(1, -1).reverse()) + 'Z'), nc = rp((nb[0] + nb[2]) / 2, (nb[1] + nb[3]) / 2);
  return {
    svg: pedSvg + bustSvg, bustSvg: bustSvg, pedSvg: pedSvg, s: s, pt: pt, rp: rp,
    nosePos: { x: nc.x, y: nc.y, rot: fs * T },
    anchors: { center: pt(262, 504), bar: rp(300, 405), face: rp(414, 500), mouth: rp(378, 556), top: rp(230, 250), chin: rp(380, 600), foot: pt(FOOT[0], FOOT[1]), pedTop: pedTop }
  };
};
/* Abgebrochene Nase einer Figur als freies Teil: P.characterNose(name, {x, y (Mitte des Stücks), scale (wie Figur), rot, flip, name})
   -> {svg, w, h} (Bühnenmaß). Liegt mit Schatten; Bruchfläche dunkel. */
P.characterNose = function (name, o) {
  var c = CH[name]; o = Object.assign({ x: 270, y: 480, scale: 1, rot: 0, flip: false }, o);
  var s = o.scale * c.size, d = 'M' + ZPATH([c.zig[0]]) + c.nose + ' L' + ZPATH(c.zig.slice(1, -1).reverse()) + 'Z', b = bboxD(d);
  var cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  var brk = '<polygon points="' + ZPTS(c.zig) + ' ' + ZPTS(c.zig.slice(1, -1).reverse(), 7) + '" fill="#C2BBAE"/>';
  if (o.breakAt != null) brk = P.at(brk, o.breakAt);     // helle Bruchfläche erst ab dem Bruch (solange das Stück im Gesicht sitzt, unsichtbar)
  // mit name: data-n=name+'Sh' trägt den Schatten, data-n=name ist die Bewegungsgruppe (R.move dreht, Schatten bleibt in Bühnenrichtung)
  return {
    svg: '<g' + (o.name ? ' data-n="' + o.name + 'Sh"' : '') + ' filter="url(#sh)"><g' + (o.name ? ' data-n="' + o.name + '"' : '') + '><g transform="translate(' + f2(o.x) + ' ' + f2(o.y) + ') rotate(' + o.rot + ') scale(' + f2((o.flip ? -1 : 1) * s) + ' ' + f2(s) + ') translate(' + f2(-cx) + ' ' + f2(-cy) + ')">' +
      '<g filter="url(#marble)"><path d="' + d + '" fill="#F1EEE7"/></g><path d="' + c.ala + '" fill="#8A8377"/>' + brk + '</g></g></g>',
    w: f2((b[2] - b[0]) * s), h: f2((b[3] - b[1]) * s)
  };
};

/* ---------- Museum: Saal ---------- */
/* Gerahmtes Bild an der Wand: {x,y,w,h, art:'landscape'|'portrait'|'vase'|'sea', frame:'sandgold', card:true (Kärtchen rechts unten), wob} */
P.frame = function (o) {
  o = Object.assign({ art: 'landscape', frame: 'sandgold', card: true, wob: 0 }, o);
  var x = o.x, y = o.y, w = o.w, h = o.h, b = Math.max(7, Math.round(Math.min(w, h) * 0.085)), ix = x + b, iy = y + b, iw = w - 2 * b, ih = h - 2 * b;
  var art = '', N = '#15130F';
  var cx = function (u) { return f2(ix + iw * u); }, cy = function (v) { return f2(iy + ih * v); };
  if (o.art === 'landscape') art = '<rect x="' + ix + '" y="' + iy + '" width="' + iw + '" height="' + ih + '" fill="' + N + '"/><circle cx="' + cx(0.72) + '" cy="' + cy(0.3) + '" r="' + f2(ih * 0.13) + '" fill="#C8A673"/>' +
    '<polygon points="' + cx(0) + ',' + cy(0.78) + ' ' + cx(0.3) + ',' + cy(0.42) + ' ' + cx(0.5) + ',' + cy(0.62) + ' ' + cx(0.62) + ',' + cy(0.5) + ' ' + cx(1) + ',' + cy(0.8) + ' ' + cx(1) + ',' + cy(1) + ' ' + cx(0) + ',' + cy(1) + '" fill="#F2ECE3"/>' +
    '<polygon points="' + cx(0) + ',' + cy(0.9) + ' ' + cx(0.45) + ',' + cy(0.76) + ' ' + cx(1) + ',' + cy(0.92) + ' ' + cx(1) + ',' + cy(1) + ' ' + cx(0) + ',' + cy(1) + '" fill="#8E6F45"/>';
  else if (o.art === 'portrait') art = '<rect x="' + ix + '" y="' + iy + '" width="' + iw + '" height="' + ih + '" fill="' + N + '"/>' +
    '<ellipse cx="' + cx(0.5) + '" cy="' + cy(0.4) + '" rx="' + f2(iw * 0.2) + '" ry="' + f2(ih * 0.17) + '" fill="#F2ECE3"/>' +
    '<path d="M' + cx(0.08) + ',' + cy(1) + ' Q' + cx(0.12) + ',' + cy(0.62) + ' ' + cx(0.5) + ',' + cy(0.6) + ' Q' + cx(0.88) + ',' + cy(0.62) + ' ' + cx(0.92) + ',' + cy(1) + 'Z" fill="#8E6F45"/>' +
    '<path d="M' + cx(0.28) + ',' + cy(0.42) + ' Q' + cx(0.3) + ',' + cy(0.14) + ' ' + cx(0.5) + ',' + cy(0.17) + ' Q' + cx(0.72) + ',' + cy(0.14) + ' ' + cx(0.72) + ',' + cy(0.46) + ' Q' + cx(0.6) + ',' + cy(0.26) + ' ' + cx(0.5) + ',' + cy(0.26) + ' Q' + cx(0.38) + ',' + cy(0.26) + ' ' + cx(0.28) + ',' + cy(0.42) + 'Z" fill="#C8A673"/>';
  else if (o.art === 'vase') art = '<rect x="' + ix + '" y="' + iy + '" width="' + iw + '" height="' + ih + '" fill="#F2ECE3"/>' +
    '<path d="M' + cx(0.38) + ',' + cy(0.14) + ' L' + cx(0.62) + ',' + cy(0.14) + ' L' + cx(0.58) + ',' + cy(0.26) + ' Q' + cx(0.86) + ',' + cy(0.4) + ' ' + cx(0.7) + ',' + cy(0.72) + ' L' + cx(0.6) + ',' + cy(0.84) + ' L' + cx(0.66) + ',' + cy(0.9) + ' L' + cx(0.34) + ',' + cy(0.9) + ' L' + cx(0.4) + ',' + cy(0.84) + ' L' + cx(0.3) + ',' + cy(0.72) + ' Q' + cx(0.14) + ',' + cy(0.4) + ' ' + cx(0.42) + ',' + cy(0.26) + 'Z" fill="#8E6F45"/>' +
    '<rect x="' + cx(0.24) + '" y="' + cy(0.44) + '" width="' + f2(iw * 0.52) + '" height="' + f2(ih * 0.1) + '" fill="' + N + '"/>';
  else art = '<rect x="' + ix + '" y="' + iy + '" width="' + iw + '" height="' + ih + '" fill="#465C68"/><path d="M' + cx(0) + ',' + cy(0.6) + ' Q' + cx(0.25) + ',' + cy(0.5) + ' ' + cx(0.5) + ',' + cy(0.6) + ' T' + cx(1) + ',' + cy(0.6) + ' L' + cx(1) + ',' + cy(1) + ' L' + cx(0) + ',' + cy(1) + 'Z" fill="' + N + '"/><polygon points="' + cx(0.4) + ',' + cy(0.56) + ' ' + cx(0.5) + ',' + cy(0.2) + ' ' + cx(0.5) + ',' + cy(0.56) + '" fill="#F2ECE3"/>';
  var fr = '<g filter="url(#sh)"><rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + col(o.frame) + '"/></g>' +
    '<rect x="' + f2(x + b * 0.45) + '" y="' + f2(y + b * 0.45) + '" width="' + f2(w - b * 0.9) + '" height="' + f2(h - b * 0.9) + '" fill="none" stroke="' + GOLD_D + '" stroke-width="2"/>' +
    art + '<rect x="' + ix + '" y="' + iy + '" width="' + iw + '" height="4" fill="#000" opacity=".3"/>';
  var card = '';
  if (o.card) {
    var kx = x + w + 10, ky = y + h - 30;
    if (o.card === 'left') kx = x - 10 - 26;
    card = '<g filter="url(#sh)"><rect x="' + kx + '" y="' + ky + '" width="26" height="30" fill="#F2ECE3"/></g>' +
      '<rect x="' + (kx + 5) + '" y="' + (ky + 7) + '" width="16" height="3" fill="' + N + '"/><rect x="' + (kx + 5) + '" y="' + (ky + 14) + '" width="12" height="2" fill="' + N + '"/><rect x="' + (kx + 5) + '" y="' + (ky + 20) + '" width="14" height="2" fill="' + N + '"/>';
  }
  return '<g data-wob="' + o.wob + '">' + fr + card + '</g>';
};
/* Fußboden (eigene Papierfläche) ab Linie y bis Bildunterkante, Schachbrett in Perspektive.
   o: y, colors ['creme','nacht'], tile (Breite an der Hinterkante, 54), vx (Fluchtpunkt x, 270), depth (Fluchtpunkt-Abstand über y, 520), skirting (Sockelleiste, 'nacht') */
P.floor = function (o) {
  o = Object.assign({ y: 790, colors: ['creme', 'nacht'], tile: 54, vx: 270, depth: 520, skirting: 'nacht', grow: 1.45, h0: 22 }, o);
  var y0 = o.y, vy = y0 - o.depth, rows = [y0], h = o.h0, s = '';
  while (rows[rows.length - 1] < 980) { rows.push(rows[rows.length - 1] + h); h *= o.grow; }
  var X = function (xt, y) { return o.vx + (xt - o.vx) * (y - vy) / (y0 - vy); };
  var nMin = Math.floor((-1600 - o.vx) / o.tile), nMax = Math.ceil((2100 - o.vx) / o.tile);
  s += '<rect x="-10" y="' + y0 + '" width="560" height="' + (990 - y0) + '" fill="' + col(o.colors[0]) + '"/>';
  for (var r = 0; r < rows.length - 1; r++) for (var n = nMin; n < nMax; n++) {
    if (((r + n) % 2 + 2) % 2 === 0) continue;
    var xa = o.vx + n * o.tile, xb = xa + o.tile, ya = rows[r], yb = rows[r + 1];
    s += '<polygon points="' + f2(X(xa, ya)) + ',' + f2(ya) + ' ' + f2(X(xb, ya)) + ',' + f2(ya) + ' ' + f2(X(xb, yb)) + ',' + f2(yb) + ' ' + f2(X(xa, yb)) + ',' + f2(yb) + '" fill="' + col(o.colors[1]) + '"/>';
  }
  var sk = o.skirting ? '<g filter="url(#sh)"><rect x="-10" y="' + (y0 - 14) + '" width="560" height="16" fill="' + col(o.skirting) + '"/></g>' : '';
  return '<g>' + s + '</g>' + sk;
};

/* ---------- Museum: Fassade bei Nacht ----------
   o: cx (Mitte, 253), y (Giebelspitze, 262), w (Breite Säulenhalle, 420), base (Oberkante Stufen, 690), text ('MUSEUM'), closed ('CLOSED'),
      banners (true: zwei Ziegel-Fahnen mit Büstenprofil), moon {cx,cy,r} | false */
P.facade = function (o) {
  o = Object.assign({ cx: 253, y: 262, w: 420, base: 690, text: 'MUSEUM', closed: 'CLOSED', banners: true, moon: { cx: 440, cy: 262, r: 78 } }, o);
  var cx = o.cx, w = o.w, L = cx - w / 2, Rr = cx + w / 2, M = 'url(#marble)', MB = '#F1EEE7', s = '';
  var pedH = 92, corH = 12, friH = 66, archY = o.y + pedH + corH, friY = archY, colTop = friY + friH + 10, colBot = o.base;
  if (o.moon) s += P.disc({ cx: o.moon.cx, cy: o.moon.cy, r: o.moon.r, color: 'sandgold', sun: false });
  // Rückwand der Halle (Schiefer) + Tür
  s += '<rect x="' + (L + 14) + '" y="' + colTop + '" width="' + (w - 28) + '" height="' + (colBot - colTop) + '" fill="#465C68"/>';
  var dw = 74, dh = 150, dx = cx - dw / 2, dy = colBot - dh;
  s += '<g filter="url(#sh)"><rect x="' + (dx - 8) + '" y="' + (dy - 8) + '" width="' + (dw + 16) + '" height="' + (dh + 8) + '" fill="#C8A673"/></g><rect x="' + dx + '" y="' + dy + '" width="' + dw + '" height="' + dh + '" fill="#15130F"/>' +
    '<rect x="' + (cx - 1) + '" y="' + dy + '" width="2" height="' + dh + '" fill="#3A342C"/><circle cx="' + (cx - 7) + '" cy="' + (dy + 84) + '" r="3.5" fill="#C8A673"/><circle cx="' + (cx + 7) + '" cy="' + (dy + 84) + '" r="3.5" fill="#C8A673"/>';
  if (o.closed) {
    var sw = o.closed.length * 9.2 + 18, sy = dy + 32;
    s += '<path d="M' + (cx - sw / 2 + 8) + ',' + sy + ' L' + cx + ',' + (sy - 18) + ' L' + (cx + sw / 2 - 8) + ',' + sy + '" fill="none" stroke="#C8A673" stroke-width="1.6"/>' +
      '<g transform="rotate(-4 ' + cx + ' ' + (sy + 12) + ')"><g filter="url(#sh)"><rect x="' + f2(cx - sw / 2) + '" y="' + sy + '" width="' + f2(sw) + '" height="24" fill="#F2ECE3"/></g>' + txt(cx, sy + 16.5, o.closed, 12, 'ziegel', 'middle', 1.4) + '</g>';
  }
  // Säulen (6, Mitte breiter für die Tür), Fahnen vor der 2. und 5. Säule
  var cw = 32, G = 108, m = 16, g = (w / 2 - G / 2 - m - 3 * cw) / 2, xs = [], cols = '', flutes = '';
  for (var q = 0; q < 3; q++) xs.push(L + m + q * (cw + g));
  for (q = 2; q >= 0; q--) xs.push(Rr - m - cw - q * (cw + g));
  xs.forEach(function (x) {
    cols += '<rect x="' + f2(x) + '" y="' + (colTop + 14) + '" width="' + cw + '" height="' + (colBot - colTop - 14) + '"/><rect x="' + f2(x - 7) + '" y="' + colTop + '" width="' + (cw + 14) + '" height="14"/><rect x="' + f2(x - 5) + '" y="' + (colBot - 10) + '" width="' + (cw + 10) + '" height="10"/>';
    for (var k = 1; k < 4; k++) flutes += '<line x1="' + f2(x + k * cw / 4) + '" y1="' + (colTop + 20) + '" x2="' + f2(x + k * cw / 4) + '" y2="' + (colBot - 16) + '" stroke="#B7B1A6" stroke-width="2"/>';
    flutes += '<rect x="' + f2(x + cw - 9) + '" y="' + (colTop + 14) + '" width="9" height="' + (colBot - colTop - 24) + '" fill="#000" opacity=".1"/>';
  });
  var ban = '';
  if (o.banners) [xs[1], xs[4]].forEach(function (x, i) {
    var bw = 58, bx = x + cw / 2 - bw / 2, by = colTop + 26, bh = 196;
    ban += '<rect x="' + f2(bx + 4) + '" y="' + (by - 6) + '" width="' + (bw - 8) + '" height="5" fill="#C8A673"/><g filter="url(#sh)"><polygon points="' + f2(bx) + ',' + by + ' ' + f2(bx + bw) + ',' + by + ' ' + f2(bx + bw) + ',' + (by + bh) + ' ' + f2(bx + bw / 2) + ',' + (by + bh - 16) + ' ' + f2(bx) + ',' + (by + bh) + '" fill="#8E6F45"/></g>' +
      P.character(i ? 'napoleon' : 'caesar', { x: bx + bw / 2 + (i ? 4 : -4), y: by + 76, scale: 0.17, flip: !!i }).bustSvg +
      '<rect x="' + f2(bx + 8) + '" y="' + (by + 146) + '" width="' + (bw - 16) + '" height="4" fill="#F2ECE3"/><rect x="' + f2(bx + 13) + '" y="' + (by + 156) + '" width="' + (bw - 26) + '" height="3" fill="#F2ECE3"/>';
  });
  // Gebälk, Fries mit Inschrift, Giebel
  var ent = '<rect x="' + (L - 6) + '" y="' + friY + '" width="' + (w + 12) + '" height="' + friH + '"/><rect x="' + (L - 14) + '" y="' + (o.y + pedH) + '" width="' + (w + 28) + '" height="' + corH + '"/>' +
    '<polygon points="' + (L - 18) + ',' + (o.y + pedH) + ' ' + cx + ',' + o.y + ' ' + (Rr + 18) + ',' + (o.y + pedH) + '"/><rect x="' + (L - 10) + '" y="' + (friY + friH) + '" width="' + (w + 20) + '" height="10"/>';
  var entOver = '<polygon points="' + (L + 22) + ',' + (o.y + pedH - 8) + ' ' + cx + ',' + (o.y + 18) + ' ' + (Rr - 22) + ',' + (o.y + pedH - 8) + '" fill="#DAD4C9"/>' +
    '<rect x="' + (L - 14) + '" y="' + (o.y + pedH + corH - 3) + '" width="' + (w + 28) + '" height="3" fill="#000" opacity=".15"/>' +
    '<text x="' + cx + '" y="' + (friY + friH / 2 + 17) + '" text-anchor="middle" font-family="Instrument Serif, Georgia, serif" font-size="52" letter-spacing="9" fill="#15130F">' + esc(o.text) + '</text>';
  // Stufen
  var st = '';
  for (var i = 0; i < 4; i++) st += '<rect x="' + (L - 10 - 14 * i) + '" y="' + (colBot + 16 * i) + '" width="' + (w + 20 + 28 * i) + '" height="16"/>';
  var stOver = '';
  for (var j = 0; j < 4; j++) stOver += '<rect x="' + (L - 10 - 14 * j) + '" y="' + (colBot + 16 * j + 13) + '" width="' + (w + 20 + 28 * j) + '" height="3" fill="#000" opacity=".18"/>';
  s += '<g filter="url(#sh)"><g filter="url(#marble)" fill="' + MB + '">' + cols + '</g></g>' + flutes + ban +
    '<g filter="url(#sh)"><g filter="url(#marble)" fill="' + MB + '">' + ent + '</g></g>' + entOver +
    '<g filter="url(#sh)"><g filter="url(#marble)" fill="' + MB + '">' + st + '</g></g>' + stOver;
  return s;
};

P.col = col; P.C = C;
window.Parts = P;
})();
