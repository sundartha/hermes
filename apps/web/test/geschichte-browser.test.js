import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { AA_NORMAL_TEXT, contrastOf } from "./kontrast.js";
import { assertClean, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";
import geschichte from "../src/lib/texte/geschichte.js";

const GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC = "https://app.sundartha.com";
const HOME = "/neu/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const FASSUNGEN = Object.freeze([
  { name: "handy", groesse: { width: 390, height: 844, touch: true }, chat: true, ueberstand: true },
  { name: "desktop", groesse: { width: 1280, height: 800 }, chat: false },
  { name: "handy", groesse: { width: 320, height: 640, touch: true }, chat: true, ueberstand: true, klein: true },
  { name: "desktop", groesse: { width: 768, height: 1024 }, chat: false, hoch: true },
]);
const HANDY = FASSUNGEN[0].groesse;
const BREITER = Object.freeze([{ width: 768, height: 1024 }, FASSUNGEN[1].groesse, { width: 1920, height: 1080 }]);
const SCHRITT_PX = 40;
const TOLERANZ_PX = 1;
const RUHE_MS = 300;
const BILD_MS = 50;
const HOECHSTENS_BILDER = 40;
const BILDER_BIS_DER_FLUEGEL_ANKOMMT = 20;
const MAX_BLASEN_HANDY = 2;
const DEADLINE_MS = 15_000;
const POLL_MS = 50;
const ZEIGEN = 5;

const namen = (text) => ({ name: text });
const key = (schluessel) => ({ key: schluessel });

const VORLESEN = Object.freeze([
  key("tag.titelOben"), namen("Julius Caesar"),
  key("tag.ortZimmer"), key("tag.satz1"),
  key("tag.assistent"), key("tag.a1"), namen("Caesar"), key("tag.a2"), key("tag.assistent"), key("tag.a3"),
  key("tag.taverne"), key("tag.satz2"),
  namen("Hermes"), key("tag.b1"), key("tag.derKoch"), key("tag.b2"), key("tag.derKoch"), key("tag.b3"),
  key("tag.satz3"), key("tag.ortSenat"),
  namen("Caesar"), key("tag.c1"), key("tag.c2"), key("tag.c3"),
  key("tag.satz4"), key("tag.kleopatra"), key("tag.c4"), namen("Hermes"), key("tag.c5"),
  key("tag.ortGarten"), key("tag.kleopatra"), key("tag.d1"), namen("Caesar"), key("tag.d2"),
  key("tag.kleopatra"), key("tag.d3"), namen("Caesar"), key("tag.d4"),
  key("tag.schluss1"), key("tag.schluss2"), key("tag.schluss3"), key("tag.schluss4"),
]);
const BLASEN = Object.freeze(["a1", "a2", "a3", "b1", "b2", "b3", "c1", "c2", "c3", "c4", "c5", "d1", "d2", "d3", "d4"]);
const SCHLUSS = "schluss";
const SCHLUSS_KEYS = Object.freeze(["tag.schluss1", "tag.schluss2", "tag.schluss3", "tag.schluss4"]);
const REIHENFOLGE = Object.freeze([...BLASEN, SCHLUSS]);
const NIE_ZUGLEICH = Object.freeze([["b2", "b3"], ["c1", "c2", "c3"]]);
const TRENNER = /^[\s:–—-]*$/u;
const SKIP_KEY = "tag.skip";
const ORTE = Object.freeze([
  { name: "Schlafzimmer", teil: "ort-zimmer", schluessel: "tag.ortZimmer", satz: "tag.satz1", blasen: ["a1", "a2", "a3"] },
  { name: "Taverne", teil: "ort-taverne", schluessel: "tag.taverne", satz: "tag.satz2", blasen: ["b1", "b2", "b3"] },
  { name: "Senat", teil: "ort-senat", schluessel: "tag.ortSenat", satz: "tag.satz4", blasen: ["c1", "c2", "c3", "c4", "c5"] },
  { name: "Garten", teil: "ort-garten", schluessel: "tag.ortGarten", blasen: ["d1", "d2", "d3", "d4"] },
]);
const HIMMEL = Object.freeze(["himmel-tag", "himmel-nacht", "sterne", "sonne", "mond"]);
const STILL_ANTEIL = 0.1;
const HALB = 0.5;
const PROZENT = 100;
const DECKKRAFT_NULL = 0.01;
const DECKKRAFT_VOLL = 0.99;
const BILDER_ORDNER = "/assets/gestaltung/geschichte/";
const BILDER_DER_GESCHICHTE = /^\/assets\/gestaltung\/geschichte\/.*\.png$/u;
const zustand = (id, raum, schluessel) => Object.freeze({ id, in: raum, schluessel });
const KOCH_KLINGELT = zustand("Telefon des Kochs klingelt (Decline/Accept)", "telefon-koch", ["tag.ablehnen", "tag.annehmen"]);
const KOCH_VERBUNDEN = zustand("Telefon des Kochs verbunden", "telefon-koch", ["tag.verbunden"]);
const FENSTER_WAEHLT = zustand("Hermes-Fenster wählt mit dem Auftrag", "hermes-fenster", ["tag.auftrag", "tag.waehlt"]);
const FENSTER_GESPRAECH = zustand("Hermes-Fenster im Gespräch", "hermes-fenster", ["tag.imGespraech"]);
const FENSTER_ERGEBNIS = zustand("Hermes-Fenster zeigt das Ergebnis", "hermes-fenster", ["tag.ergebnis"]);
const KLEO_KLINGELT = zustand("Kleopatras Anruf klingelt an Caesars Telefon", "telefon-kleopatra", ["tag.kleopatra", "tag.ablehnen", "tag.annehmen"]);
const KLEO_HERMES = zustand("Hermes nimmt Kleopatras Anruf an", "telefon-kleopatra", ["tag.sprichtFuerDich"]);
const PLAN_MAHL = zustand("Tagesplan: Gastmahl wird erledigt", "tagesplan", ["tag.planMahl", "tag.wirdErledigt"]);
const GASTMAHL_40 = zustand("Gastmahl-Karte 40 Gäste", "gastmahl", ["tag.um19mit40"]);
const GASTMAHL_52 = zustand("Gastmahl-Karte 52 Gäste", "gastmahl", ["tag.um19mit52"]);
const GASTMAHL_FERTIG = zustand("Gastmahl-Karte alles erledigt", "gastmahl", ["tag.allesErledigt"]);
const ZUSTAENDE = Object.freeze([
  KOCH_KLINGELT, KOCH_VERBUNDEN, FENSTER_WAEHLT, FENSTER_GESPRAECH, FENSTER_ERGEBNIS,
  KLEO_KLINGELT, KLEO_HERMES, PLAN_MAHL, GASTMAHL_40, GASTMAHL_52, GASTMAHL_FERTIG,
]);
const NIE_ZUGLEICH_ZUSTAENDE = Object.freeze([
  [KOCH_KLINGELT, KOCH_VERBUNDEN],
  [FENSTER_WAEHLT, FENSTER_GESPRAECH, FENSTER_ERGEBNIS],
  [KLEO_KLINGELT, KLEO_HERMES],
  [GASTMAHL_40, GASTMAHL_52, GASTMAHL_FERTIG],
]);
const ANRUF_KOCH = Object.freeze([KOCH_KLINGELT, KOCH_VERBUNDEN]);
const ANRUF_FENSTER = Object.freeze([FENSTER_WAEHLT, FENSTER_GESPRAECH, FENSTER_ERGEBNIS]);
const ANRUF_KLEO = Object.freeze([KLEO_KLINGELT, KLEO_HERMES]);
const GASTMAHL = Object.freeze([GASTMAHL_40, GASTMAHL_52, GASTMAHL_FERTIG]);
const LINKS = "links";
const RECHTS = "rechts";
const bueste = (ort, teil, { name, blickt }) => Object.freeze({ ort, teil, name, blickt });
const telefon = (ort, teil, name) => Object.freeze({ ort, teil, name });
const FIGUREN = Object.freeze([
  bueste("ort-zimmer", "figur-caesar", { name: "die Büste Caesars im Schlafzimmer", blickt: LINKS }),
  telefon("ort-zimmer", "tagesplan", "der Tagesplan im Schlafzimmer"),
  bueste("ort-taverne", "figur-koch", { name: "die Büste des Kochs in der Taverne", blickt: LINKS }),
  telefon("ort-taverne", "telefon-koch", "das Telefon des Kochs"),
  bueste("ort-senat", "figur-caesar", { name: "die Büste Caesars im Senat", blickt: LINKS }),
  telefon("ort-senat", "telefon-kleopatra", "Caesars Telefon im Senat"),
  bueste("ort-garten", "figur-caesar", { name: "die Büste Caesars im Garten", blickt: LINKS }),
  bueste("ort-garten", "figur-kleopatra", { name: "die Büste Kleopatras im Garten", blickt: RECHTS }),
]);

function normal(text) {
  return text.replace(/\s+/gu, " ").trim();
}

function teile(wert) {
  if (typeof wert === "string") return [wert];
  return wert.map((teil) => (typeof teil === "string" ? teil : teil.text ?? "")).filter((teil) => normal(teil) !== "");
}

function wert(schluessel, sprache) {
  const eintrag = geschichte[sprache]?.[schluessel];
  assert.ok(eintrag !== undefined, `lib/texte/geschichte.js: „${schluessel}“ fehlt auf ${sprache}`);
  const stuecke = teile(eintrag).map(normal);
  assert.ok(stuecke.length > 0, `lib/texte/geschichte.js: „${schluessel}“ ist auf ${sprache} leer`);
  return stuecke;
}

function vorleseStuecke(sprache) {
  return VORLESEN.flatMap((eintrag) => (eintrag.name ? [eintrag.name] : wert(eintrag.key, sprache)));
}

function blasenTexte(sprache) {
  const blasen = BLASEN.map((id) => ({ id, texte: [wert(`tag.${id}`, sprache).join(" ")] }));
  return [...blasen, { id: SCHLUSS, texte: SCHLUSS_KEYS.map((schluessel) => wert(schluessel, sprache).join(" ")) }];
}

function folgtGenau(gelesen, stuecke) {
  let stelle = 0;
  for (const stueck of stuecke) {
    const fund = gelesen.indexOf(stueck, stelle);
    if (fund < 0) return `„${stueck}“ fehlt nach „${gelesen.slice(Math.max(0, stelle - SCHRITT_PX), stelle)}“`;
    const dazwischen = gelesen.slice(stelle, fund);
    if (!TRENNER.test(dazwischen)) return `vor „${stueck}“ steht zusätzlich „${dazwischen}“`;
    stelle = fund + stueck.length;
  }
  const rest = gelesen.slice(stelle);
  return TRENNER.test(rest) ? null : `nach dem Schluss steht zusätzlich „${rest}“`;
}

function seiteBisUnten() {
  return Math.max(0, document.documentElement.scrollHeight - innerHeight);
}

function weltMessen(buehnen, optionen) {
  const { welt: orte, himmel, mindestDeckkraft } = optionen;
  const teil = (name) => buehnen.map((buehne) => buehne.querySelector(`[data-teil="${name}"]`)).find(Boolean) ?? null;
  const ohne = ["welt", ...himmel, ...orte].filter((name) => !teil(name));
  if (ohne.length > 0) return { fehlt: `auf der Bühne fehlt ${ohne.map((name) => `[data-teil="${name}"]`).join(", ")}` };
  const laufend = (el) => el.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running" && animation.timeline === document.timeline).length;
  const box = (el) => {
    const rahmen = el.getBoundingClientRect();
    return { links: rahmen.left, rechts: rahmen.right, sichtbar: el.checkVisibility({ opacityProperty: true, visibilityProperty: true }), animationen: laufend(el) };
  };
  const wirksam = (el) => {
    let wert = 1;
    for (let stufe = el; stufe; stufe = stufe.parentElement) wert *= Number(getComputedStyle(stufe).opacity);
    return wert;
  };
  const amHimmel = (el) => {
    const rahmen = el.getBoundingClientRect();
    const imFenster = rahmen.width > 1 && rahmen.height > 1 && rahmen.right > 0 && rahmen.bottom > 0 && rahmen.left < innerWidth && rahmen.top < innerHeight;
    return {
      deckkraft: Number(getComputedStyle(el).opacity),
      sichtbar: el.checkVisibility({ visibilityProperty: true }),
      zuSehen: imFenster && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && wirksam(el) >= mindestDeckkraft,
    };
  };
  return {
    links: teil("welt").getBoundingClientRect().left,
    orte: Object.fromEntries(orte.map((name) => [name, box(teil(name))])),
    himmel: Object.fromEntries(himmel.map((name) => [name, amHimmel(teil(name))])),
  };
}

function teileMessen(buehnen, optionen) {
  const figuren = optionen.figuren ?? [];
  const suche = (eintrag) => {
    const ort = buehnen.map((buehne) => buehne.querySelector(`[data-teil="${eintrag.ort}"]`)).find(Boolean);
    return ort?.querySelector(`[data-teil="${eintrag.teil}"]`) ?? null;
  };
  const raeume = [...new Set(optionen.blasen.map((blase) => blase.in).filter(Boolean))];
  const ohneRaum = raeume.filter((name) => !buehnen.some((buehne) => buehne.querySelector(`[data-teil="${name}"]`))).map((name) => `[data-teil="${name}"]`);
  const ohneFigur = figuren.filter((eintrag) => !suche(eintrag)).map((eintrag) => `[data-teil="${eintrag.teil}"] in [data-teil="${eintrag.ort}"]`);
  const fehlen = [...ohneRaum, ...ohneFigur];
  if (fehlen.length > 0) return { fehlt: `auf der Bühne fehlt ${fehlen.join(", ")}` };
  const rand = optionen.toleranz;
  return figuren.map((eintrag) => {
    const el = suche(eintrag);
    const box = el.getBoundingClientRect();
    const sichtbar = el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && box.width > 1 && box.height > 1;
    const innen = box.left >= -rand && box.top >= -rand && box.right <= innerWidth + rand && box.bottom <= innerHeight + rand;
    return { ort: eintrag.ort, teil: eintrag.teil, sichtbar, innen, links: box.left, oben: box.top, rechts: box.right, unten: box.bottom };
  });
}

function eigenerFluegel(el, mindestDeckkraft) {
  let deckkraft = 1;
  for (let stufe = el; stufe; stufe = stufe.parentElement) deckkraft *= Number(getComputedStyle(stufe).opacity);
  const gezeigt = el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && deckkraft >= mindestDeckkraft;
  return { gezeigt, box: el.getBoundingClientRect() };
}

function boteMessen(buehnen, optionen, mess) {
  const teil = (name) => buehnen.map((buehne) => buehne.querySelector(`[data-teil="${name}"]`)).find(Boolean) ?? null;
  const namen = ["fluegel", ...optionen.telefone];
  const ohne = namen.filter((name) => !teil(name));
  if (ohne.length > 0) return { fehlt: `auf der Bühne fehlt ${ohne.map((name) => `[data-teil="${name}"]`).join(", ")}` };
  const kasten = (box) => ({ links: box.left, rechts: box.right, oben: box.top, unten: box.bottom, hoehe: box.height });
  const eigener = mess.eigenerFluegel(teil("fluegel"), optionen.mindestDeckkraft);
  const fliegender = eigener.gezeigt ? null : mess.flyingWing();
  const { gezeigt, box } = fliegender ? { gezeigt: true, box: fliegender } : eigener;
  const imFenster = [box.width > 1, box.height > 1, box.right > 0, box.bottom > 0, box.left < innerWidth, box.top < innerHeight].every(Boolean);
  return {
    fluegel: { sichtbar: imFenster && gezeigt, ...kasten(box) },
    telefone: Object.fromEntries(optionen.telefone.map((name) => [name, kasten(teil(name).getBoundingClientRect())])),
  };
}

function klassenMessen(optionen) {
  const section = document.querySelector(`[data-geschichte="${optionen.fassung}"]`);
  const box = section.getBoundingClientRect();
  const kopf = document.documentElement.classList;
  return { an: kopf.contains("fahrt-an"), durch: kopf.contains("fahrt-durch"), zu: kopf.contains("fahrt-zu"), oben: box.top, unten: box.bottom, fenster: innerHeight };
}

function huelle(elemente) {
  const boxen = elemente.map((el) => el.getBoundingClientRect());
  const seite = (name, wahl) => wahl(...boxen.map((box) => box[name]));
  return { links: seite("left", Math.min), rechts: seite("right", Math.max), oben: seite("top", Math.min), unten: seite("bottom", Math.max) };
}

function blasenMessen(buehnen, { mindestDeckkraft }) {
  const alle = (name, wurzeln) => wurzeln.flatMap((wurzel) => [...wurzel.querySelectorAll(`[data-teil="${name}"]`)]);
  const wirksam = (el) => {
    let wert = 1;
    for (let stufe = el; stufe; stufe = stufe.parentElement) wert *= Number(getComputedStyle(stufe).opacity);
    return wert;
  };
  const kasten = (el) => {
    const box = el.getBoundingClientRect();
    return { links: box.left, rechts: box.right, oben: box.top, unten: box.bottom };
  };
  const zuSehen = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getBoundingClientRect().width > 1 && el.getBoundingClientRect().height > 1;
  const offen = alle("blase", buehnen).filter(zuSehen);
  const [fenster] = alle("hermes-fenster", buehnen).filter(zuSehen);
  return {
    papiere: offen.filter((el) => wirksam(el) >= mindestDeckkraft).map((el) => ({ id: el.dataset.blase, ...kasten(el), spitzen: alle("spitze", [el]).filter(zuSehen).map(kasten) })),
    blendetGerade: offen.some((el) => wirksam(el) < mindestDeckkraft),
    hermesFenster: fenster ? kasten(fenster) : null,
  };
}

function hochformatMessen(buehnen, optionen, mess) {
  const section = document.querySelector(`[data-geschichte="${optionen.fassung}"]`);
  const kasten = (box) => ({ links: box.left, rechts: box.right, oben: box.top, unten: box.bottom });
  const buehne = mess.huelle(buehnen);
  const hinweis = buehnen.map((kandidat) => kandidat.querySelector('[data-teil="weiter"]')).find(Boolean) ?? null;
  const zuSehen = (el) => {
    let deckkraft = 1;
    for (let stufe = el; stufe; stufe = stufe.parentElement) deckkraft *= Number(getComputedStyle(stufe).opacity);
    const box = el.getBoundingClientRect();
    const rand = optionen.toleranz;
    const ganzImFenster = box.width > 1 && box.height > 1 && box.left >= -rand && box.top >= -rand && box.right <= innerWidth + rand && box.bottom <= innerHeight + rand;
    return ganzImFenster && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && deckkraft >= optionen.mindestDeckkraft;
  };
  const weiter = hinweis ? zuSehen(hinweis) : null;
  return {
    rahmen: { section: kasten(section.getBoundingClientRect()), buehne, breite: innerWidth, hoehe: innerHeight },
    weiter,
    figuren: mess.teileMessen(buehnen, optionen),
    gespraech: mess.blasenMessen(buehnen, optionen),
  };
}

function zoomMessen(buehnen, optionen) {
  const teil = (name) => buehnen.map((buehne) => buehne.querySelector(`[data-teil="${name}"]`)).find(Boolean) ?? null;
  const namen = [optionen.zoom, ...(optionen.decktNicht ?? [])];
  const ohne = namen.filter((name) => !teil(name));
  if (ohne.length > 0) return { fehlt: `auf der Bühne fehlt ${ohne.map((name) => `[data-teil="${name}"]`).join(", ")}` };
  const wirksam = (el) => {
    let wert = 1;
    for (let stufe = el; stufe; stufe = stufe.parentElement) wert *= Number(getComputedStyle(stufe).opacity);
    return wert;
  };
  const kasten = (el) => {
    const box = el.getBoundingClientRect();
    const imFenster = box.width > 1 && box.height > 1 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
    const zuSehen = imFenster && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && wirksam(el) >= optionen.mindestDeckkraft;
    return { zuSehen, links: box.left, rechts: box.right, oben: box.top, unten: box.bottom };
  };
  return {
    breite: teil(optionen.zoom).getBoundingClientRect().width,
    fenster: innerWidth,
    teile: Object.fromEntries((optionen.decktNicht ?? []).map((name) => [name, kasten(teil(name))])),
  };
}

function malerei() {
  const wirksam = (el) => {
    let wert = 1;
    for (let stufe = el; stufe; stufe = stufe.parentElement) wert *= Number(getComputedStyle(stufe).opacity);
    return wert;
  };
  const alpha = (farbe) => (farbe === "none" ? 0 : Number(/^rgba\(.*,\s*([\d.]+)\)$/u.exec(farbe)?.[1] ?? 1));
  const malt = (el) => {
    const stil = getComputedStyle(el);
    if (el instanceof SVGGeometryElement) return Math.max(alpha(stil.fill) * Number(stil.fillOpacity), alpha(stil.stroke) * Number(stil.strokeOpacity));
    if (el instanceof HTMLImageElement || el instanceof SVGUseElement || el instanceof SVGImageElement) return 1;
    if (el instanceof HTMLElement) return stil.backgroundImage === "none" ? alpha(stil.backgroundColor) : 1;
    return 0;
  };
  const mitTreffernTrotzKlickSperre = (messen) => {
    const treffbar = new CSSStyleSheet();
    treffbar.replaceSync("[data-geschichte] * { pointer-events: auto !important; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, treffbar];
    const gemessen = messen();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((blatt) => blatt !== treffbar);
    return gemessen;
  };
  return { wirksam, malt, mitTreffernTrotzKlickSperre };
}

function hintergrundMessen(buehnen, optionen, mess) {
  const { ferneStadt, raster, misst, inschrift: inschriftText } = optionen.hintergrund;
  const buehne = buehnen.find((kandidat) => kandidat.querySelector('[data-teil="welt"]'));
  const ohne = ["sonne", "mond", "sterne", "uhr", "welt", ...ferneStadt].filter((name) => !buehne?.querySelector(`[data-teil="${name}"]`));
  if (ohne.length > 0) return { fehlt: `auf der Bühne fehlt ${ohne.map((name) => `[data-teil="${name}"]`).join(", ")}` };
  const teil = (name) => buehne.querySelector(`[data-teil="${name}"]`);
  const section = buehne.closest("[data-geschichte]");
  const HALB = 0.5;
  const DRITTEL = 3;
  const NEBEN_DER_MITTE = 0.2;

  const { wirksam, malt, mitTreffernTrotzKlickSperre } = mess.malerei();
  const zuoberst = (links, oben) => document.elementsFromPoint(links, oben).find((el) => el !== buehne && buehne.contains(el) && malt(el) * wirksam(el) >= HALB) ?? null;
  const gehoertZu = (el, name) => Boolean(el?.closest(`[data-teil="${name}"]`));
  const mitten = (anzahl, von, bis) => [...Array(anzahl).keys()].map((nummer) => von + ((nummer + HALB) / anzahl) * (bis - von));

  const gestirn = (name) => {
    const el = teil(name);
    const box = el.getBoundingClientRect();
    const rand = optionen.toleranz;
    const an = el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && wirksam(el) >= optionen.mindestDeckkraft && box.width > 1;
    const ganz = box.left >= -rand && box.top >= -rand && box.right <= innerWidth + rand && box.bottom <= innerHeight + rand;
    const stellen = [-1, 0, 1].flatMap((quer) => [-1, 0, 1].map((hoch) => [box.left + box.width * (HALB + quer * NEBEN_DER_MITTE), box.top + box.height * (HALB + hoch * NEBEN_DER_MITTE)]));
    const frei = an ? stellen.filter(([links, oben]) => zuoberst(links, oben) === el).length / stellen.length : 0;
    return { an, ganz, frei, links: box.left, oben: box.top, rechts: box.right, unten: box.bottom };
  };
  const schild = () => {
    const el = teil("uhr");
    const box = el.getBoundingClientRect();
    return { an: el.checkVisibility({ opacityProperty: true, visibilityProperty: true }), links: box.left, oben: box.top, rechts: box.right, unten: box.bottom };
  };
  const sterneFrei = () => {
    if (wirksam(teil("sterne")) < optionen.mindestDeckkraft) return 0;
    const formen = [...teil("sterne").querySelectorAll("*")].filter((el) => el instanceof SVGGeometryElement);
    return formen.filter((el) => {
      const box = el.getBoundingClientRect();
      return zuoberst((box.left + box.right) * HALB, (box.top + box.bottom) * HALB) === el;
    }).length;
  };
  const stadtOben = () => {
    const stellen = mitten(raster, 0, innerWidth).flatMap((links) => mitten(raster, 0, innerHeight * HALB).map((oben) => zuoberst(links, oben)));
    return stellen.filter((el) => ferneStadt.some((name) => gehoertZu(el, name))).length / stellen.length;
  };
  const DRAUSSEN = ["sterne", "sonne", "mond", ...ferneStadt];
  const himmelImOberenDrittel = () => {
    const reihen = mitten(raster * HALB, 0, innerHeight / DRITTEL);
    return reihen.flatMap((oben, reihe) =>
      mitten(raster, 0, innerWidth).flatMap((links) => {
        const el = zuoberst(links, oben);
        const draussen = DRAUSSEN.find((name) => gehoertZu(el, name)) ?? (el === null || el.closest(".f-himmel") ? "Himmel" : null);
        return draussen ? [{ reihe, links, oben, was: draussen }] : [];
      }),
    );
  };
  const inschrift = () => {
    const el = [...teil("welt").querySelectorAll("text")].find((kandidat) => kandidat.textContent.trim() === inschriftText);
    if (!el) return null;
    const box = el.getBoundingClientRect();
    return { links: box.left, oben: box.top, rechts: box.right, unten: box.bottom, fenster: innerWidth };
  };
  const bodenLueckenUnterDemFenster = () => {
    const rand = buehne.getBoundingClientRect().bottom - innerHeight;
    if (rand <= 1) return null;
    const holeDenRandInsFenster = () => section.style.setProperty("translate", `0 ${-rand}px`);
    holeDenRandInsFenster();
    const stellen = mitten(raster, 0, innerWidth).flatMap((links) => mitten(raster, innerHeight - rand, innerHeight).map((oben) => ({ links, oben, el: zuoberst(links, oben) })));
    section.style.removeProperty("translate");
    return stellen.filter(({ el }) => !gehoertZu(el, "welt")).map(({ links, oben }) => `${Math.round(links)} px von links, ${Math.round(oben - innerHeight + rand)} px unter der Fensterkante`);
  };

  const messungen = {
    himmel: () => ({ sonne: gestirn("sonne"), mond: gestirn("mond"), uhr: schild(), sterne: sterneFrei(), obenOffen: himmelImOberenDrittel(), inschrift: inschrift() }),
    oben: () => ({ obenOffen: himmelImOberenDrittel() }),
    stadt: () => ({ stadt: stadtOben() }),
    boden: () => ({ boden: bodenLueckenUnterDemFenster() }),
  };
  return mitTreffernTrotzKlickSperre(messungen[misst]);
}

function fehltEtwas(buehnen, optionen, mess) {
  const pruefungen = [
    [optionen.welt, mess.weltMessen],
    [true, mess.teileMessen],
    [optionen.telefone, mess.boteMessen],
    [optionen.zoom, mess.zoomMessen],
    [optionen.hintergrund, mess.hintergrundMessen],
  ];
  return pruefungen.map(([an, messen]) => an && messen(buehnen, optionen, mess).fehlt).find(Boolean);
}

async function zusatzProbe(buehnen, optionen, mess) {
  if (optionen.hintergrund) return { hintergrund: mess.hintergrundMessen(buehnen, optionen, mess) };
  if (optionen.zoom) return { zoom: mess.zoomMessen(buehnen, optionen) };
  if (optionen.hochformat) return mess.hochformatMessen(buehnen, optionen, mess);
  if (optionen.klassen) return { klassen: mess.klassenMessen(optionen) };
  const bote = mess.boteMessen(buehnen, optionen, mess);
  if (!optionen.ruhig) return { bote };
  await new Promise((fertig) => setTimeout(fertig, optionen.ruheMs));
  return { bote, nachher: mess.boteMessen(buehnen, optionen, mess) };
}

function uhrOhneEingriff() {
  const naechstesBild = window.requestAnimationFrame;
  const warteBilder = async (anzahl) => {
    for (let bilder = 0; bilder < anzahl; bilder += 1) await new Promise((fertig) => naechstesBild.call(window, () => fertig()));
  };
  return { warteBilder, async beginne() {}, spieleAb() {}, gibZurueck() {} };
}

function uhrDieJedesGleitenZuEndeSpielt({ fassung, bildMs, hoechstensBilder, fluegelBilder, telefone, bilder: echteBilder }, { uhrOhneEingriff }) {
  const { warteBilder } = uhrOhneEingriff();
  const echt = { requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame };
  const wartend = new Map();
  let nummer = 0;
  let jetzt = 0;
  let immerWartend = 0;
  const spieleBild = () => {
    const dran = [...wartend.values()];
    wartend.clear();
    jetzt = Math.max(jetzt, performance.now()) + bildMs;
    for (const rueckruf of dran) rueckruf(jetzt);
  };
  const spieleBilder = (anzahl) => {
    for (let bilder = 0; bilder < anzahl; bilder += 1) spieleBild();
  };
  const nieZurRuhe = () => new Error(`Die Geschichte kommt nach dem Scrollen auch nach ${hoechstensBilder} Bildern nicht zur Ruhe`);
  const spieleAbNebenDemFluegelAmHandy = () => {
    const BILDER_DES_FLUEGELS = 1;
    spieleBilder(hoechstensBilder);
    if (wartend.size > BILDER_DES_FLUEGELS) throw nieZurRuhe();
  };
  window.requestAnimationFrame = (rueckruf) => {
    nummer += 1;
    wartend.set(nummer, rueckruf);
    return nummer;
  };
  window.cancelAnimationFrame = (welche) => {
    wartend.delete(welche);
    echt.cancelAnimationFrame.call(window, welche);
  };
  return {
    warteBilder,
    async beginne() {
      await warteBilder(echteBilder);
      spieleBilder(hoechstensBilder);
      immerWartend = wartend.size;
      if (immerWartend > 0 && !document.querySelector("canvas")) throw new Error("Die Seite fordert ohne Scrollen immer weiter Bilder an, obwohl kein Flügel fliegt");
    },
    spieleAb() {
      if (fassung === "handy" && document.querySelector("canvas")) return spieleAbNebenDemFluegelAmHandy();
      for (let bilder = 0; wartend.size > immerWartend; bilder += 1) {
        if (bilder === hoechstensBilder) throw nieZurRuhe();
        spieleBild();
      }
      if (immerWartend > 0 && telefone) spieleBilder(fluegelBilder);
    },
    gibZurueck() {
      Object.assign(window, echt);
      for (const rueckruf of wartend.values()) window.requestAnimationFrame(rueckruf);
    },
  };
}

function imSeitenSkript(optionen, mess) {
  const { weltMessen, teileMessen } = mess;
  const normalText = (text) => text.replace(/\s+/gu, " ").trim().toUpperCase();
  const uhr = optionen.ruhig ? mess.uhrOhneEingriff() : mess.uhrDieJedesGleitenZuEndeSpielt(optionen, mess);
  const warte = (ms) => new Promise((fertig) => setTimeout(fertig, ms));
  const section = document.querySelector(`[data-geschichte="${optionen.fassung}"]`);
  const buehnen = section ? [...section.querySelectorAll('[aria-hidden="true"]')].filter((el) => !el.parentElement.closest('[aria-hidden="true"]')) : [];

  function deckkraft(el) {
    let wert = 1;
    for (let teil = el; teil; teil = teil.parentElement) wert *= Number(getComputedStyle(teil).opacity);
    return wert;
  }

  function innen(box, grenze) {
    const rand = optionen.toleranz;
    return box.left >= grenze.left - rand && box.top >= grenze.top - rand && box.right <= grenze.right + rand && box.bottom <= grenze.bottom + rand;
  }

  function nichtAbgeschnitten(el, box) {
    for (let rahmen = el.parentElement; rahmen; rahmen = rahmen.parentElement) {
      const stil = getComputedStyle(rahmen);
      if ((stil.overflowX !== "visible" || stil.overflowY !== "visible") && !innen(box, rahmen.getBoundingClientRect())) return false;
    }
    return true;
  }

  function ganzSichtbar(el) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || deckkraft(el) < optionen.mindestDeckkraft) return false;
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return false;
    return innen(box, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }) && nichtAbgeschnitten(el, box);
  }

  function sichtbareTexte() {
    const alle = buehnen
      .flatMap((buehne) => [...buehne.querySelectorAll("*")])
      .filter((el) => el instanceof HTMLElement)
      .map((el) => ({ el, text: normalText(el.innerText) }));
    const raeume = new Map();
    const imRaum = (name) => {
      if (!name) return alle;
      if (!raeume.has(name)) raeume.set(name, alle.filter((kandidat) => kandidat.el.closest(`[data-teil="${name}"]`)));
      return raeume.get(name);
    };
    const gefunden = [];
    for (const blase of optionen.blasen) {
      const kandidaten = imRaum(blase.in);
      const treffer = blase.texte.map((text) => kandidaten.find((kandidat) => kandidat.text === normalText(text) && ganzSichtbar(kandidat.el))?.el);
      if (treffer.every(Boolean)) {
        const buehne = buehnen.find((kandidat) => kandidat.contains(treffer[0]));
        const rahmen = buehne.getBoundingClientRect();
        gefunden.push({ id: blase.id, ...mess.huelle(treffer), buehneOben: rahmen.top, buehneUnten: rahmen.bottom, fenster: innerHeight });
      }
    }
    return gefunden;
  }

  function zustand() {
    return buehnen.flatMap((buehne) => [buehne, ...buehne.querySelectorAll("*")]).map((el, nummer) => {
      const box = el.getBoundingClientRect();
      const stil = getComputedStyle(el);
      return `${nummer} ${el.tagName} ${box.left.toFixed(1)},${box.top.toFixed(1)},${box.width.toFixed(1)},${box.height.toFixed(1)} ${stil.opacity} ${stil.transform}`;
    });
  }

  function laufend() {
    return buehnen.flatMap((buehne) => buehne.getAnimations({ subtree: true })).filter((animation) => animation.playState === "running" && animation.timeline === document.timeline).length;
  }

  async function probe(stelle) {
    scrollTo({ top: stelle, behavior: "instant" });
    await uhr.warteBilder(optionen.bilder);
    uhr.spieleAb();
    const sichtbar = sichtbareTexte();
    if (optionen.klassen || optionen.telefone || optionen.hochformat || optionen.zoom || optionen.hintergrund) return { stelle, sichtbar, ...(await mess.zusatzProbe(buehnen, optionen, mess)) };
    if (optionen.figuren) return { stelle, sichtbar, figuren: teileMessen(buehnen, optionen) };
    if (optionen.welt) return { stelle, sichtbar, welt: weltMessen(buehnen, optionen) };
    if (!optionen.ruhig) return { stelle, sichtbar };
    const vorher = zustand();
    const animationen = laufend();
    await warte(optionen.ruheMs);
    const nachher = zustand();
    const bewegt = nachher.filter((zeile, nummer) => zeile !== vorher[nummer]).slice(0, optionen.zeigen);
    return { stelle, sichtbar, animationen, bewegt };
  }

  function weg() {
    const ende = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    const rueck = Boolean(optionen.rueckwaerts);
    return { ende, ziel: rueck ? 0 : ende, start: optionen.von ?? (rueck ? ende : 0), richtung: rueck ? -1 : 1 };
  }

  async function fahre() {
    const proben = [];
    const { ende, ziel, start, richtung } = weg();
    for (let stelle = start; richtung * (ziel - stelle) > 0; stelle += richtung * optionen.schritt) {
      const gemessen = await probe(stelle);
      proben.push(gemessen);
      if (gemessen.sichtbar.some((blase) => blase.id === optionen.stopBei)) return { proben, ende };
    }
    proben.push(await probe(ziel));
    return { proben, ende };
  }

  if (!section) return { fehlt: "keine Section in der Fassung" };
  if (buehnen.length === 0) return { fehlt: "keine Bühne mit aria-hidden in der Section" };
  const ohne = mess.fehltEtwas(buehnen, optionen, mess);
  if (ohne) return { fehlt: ohne };
  return uhr.beginne().then(fahre).finally(() => uhr.gibZurueck());
}

function lauf(tab, optionen) {
  const voll = {
    schritt: SCHRITT_PX,
    toleranz: TOLERANZ_PX,
    mindestDeckkraft: 0.9,
    bilder: 3,
    ruheMs: RUHE_MS,
    bildMs: BILD_MS,
    hoechstensBilder: HOECHSTENS_BILDER,
    fluegelBilder: BILDER_BIS_DER_FLUEGEL_ANKOMMT,
    zeigen: ZEIGEN,
    himmel: HIMMEL,
    ...optionen,
  };
  return tab.evaluate(`(${imSeitenSkript})(${JSON.stringify(voll)}, { uhrOhneEingriff: ${uhrOhneEingriff}, uhrDieJedesGleitenZuEndeSpielt: ${uhrDieJedesGleitenZuEndeSpielt}, weltMessen: ${weltMessen}, teileMessen: ${teileMessen}, boteMessen: ${boteMessen}, flyingWing: ${flyingWing}, eigenerFluegel: ${eigenerFluegel}, klassenMessen: ${klassenMessen}, zusatzProbe: ${zusatzProbe}, hochformatMessen: ${hochformatMessen}, blasenMessen: ${blasenMessen}, zoomMessen: ${zoomMessen}, hintergrundMessen: ${hintergrundMessen}, malerei: ${malerei}, fehltEtwas: ${fehltEtwas}, huelle: ${huelle} })`);
}

function geprueft(ergebnis) {
  assert.ok(!ergebnis.fehlt, `Die Geschichte fehlt: ${ergebnis.fehlt}`);
  return ergebnis.proben;
}

function ersteSichtung(proben, richtung = 1) {
  const reihe = [];
  for (const probe of proben) {
    const neu = probe.sichtbar.map((blase) => blase.id).filter((id) => !reihe.includes(id));
    reihe.push(...neu.sort((links, rechts) => richtung * (REIHENFOLGE.indexOf(links) - REIHENFOLGE.indexOf(rechts))));
  }
  return reihe;
}

function wo(probe) {
  return `scrollY ${probe.stelle}, sichtbar: ${probe.sichtbar.map((blase) => blase.id).join(", ") || "nichts"}`;
}

function pruefeBuehneSteht(proben, fassung) {
  if (fassung.ueberstand) {
    pruefeBuehneDecktFenster(proben);
    return;
  }
  const verrutscht = proben.flatMap((probe) =>
    probe.sichtbar.filter((blase) => Math.abs(blase.buehneOben) > TOLERANZ_PX).map((blase) => `${wo(probe)}: Bühne oben bei ${blase.buehneOben} px`),
  );
  assert.deepEqual(verrutscht.slice(0, ZEIGEN), [], "Die Bühne bleibt nicht oben im Fenster stehen, während die Geschichte läuft");
}

function pruefeBuehneDecktFenster(proben) {
  const gemessen = proben.flatMap((probe) => probe.sichtbar.map((blase) => ({ probe, blase })));
  const offen = gemessen.filter(({ blase }) => blase.buehneOben > TOLERANZ_PX || blase.buehneUnten < blase.fenster - TOLERANZ_PX);
  assert.deepEqual(
    offen.slice(0, ZEIGEN).map(({ probe, blase }) => `${wo(probe)}: Bühne von ${blase.buehneOben} bis ${blase.buehneUnten} px, Fenster ${blase.fenster} px`),
    [],
    "Am Handy deckt die Bühne das Fenster nicht von oben bis unten, während die Geschichte läuft",
  );
  const oben = gemessen.map(({ blase }) => blase.buehneOben);
  assert.ok(
    oben.length === 0 || Math.max(...oben) - Math.min(...oben) <= TOLERANZ_PX,
    `Am Handy steht die Bühne nicht fest, während die Geschichte läuft: ihre Oberkante liegt zwischen ${Math.min(...oben)} und ${Math.max(...oben)} px`,
  );
}

function pruefeNieZugleich(proben) {
  for (const gruppe of NIE_ZUGLEICH) {
    const zugleich = proben.filter((probe) => probe.sichtbar.filter((blase) => gruppe.includes(blase.id)).length > 1);
    assert.deepEqual(zugleich.slice(0, ZEIGEN).map(wo), [], `${gruppe.join("→")} stehen nicht nacheinander in derselben Blase, sondern zugleich`);
  }
}

function pruefeChat(proben) {
  for (const probe of proben) {
    const blasen = probe.sichtbar.filter((blase) => blase.id !== SCHLUSS);
    assert.ok(blasen.length <= MAX_BLASEN_HANDY, `Am Handy stehen mehr als ${MAX_BLASEN_HANDY} Blasen zugleich (${wo(probe)})`);
    if (blasen.length === MAX_BLASEN_HANDY) {
      const [frueher, spaeter] = [...blasen].sort((links, rechts) => BLASEN.indexOf(links.id) - BLASEN.indexOf(rechts.id));
      assert.ok(spaeter.oben > frueher.oben, `Am Handy steht die neuere Blase ${spaeter.id} nicht unter ${frueher.id} (${wo(probe)})`);
    }
  }
}

async function oeffne(tab, { ohneSkript = false } = {}) {
  const status = await tab.open(HOME, { scripts: !ohneSkript });
  assert.equal(status, HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
}

async function lueckeNachDerSection(tab, fassung) {
  return tab.evaluate(`(() => {
    const section = document.querySelector('[data-geschichte="${fassung}"]');
    if (!section) return null;
    let naechstes = null;
    for (let teil = section; teil && !naechstes; teil = teil.parentElement) {
      for (let nachbar = teil.nextElementSibling; nachbar && !naechstes; nachbar = nachbar.nextElementSibling) {
        if (nachbar.getBoundingClientRect().height > 0) naechstes = nachbar;
      }
    }
    if (!naechstes) return null;
    return { name: naechstes.tagName.toLowerCase() + "." + naechstes.className, luecke: naechstes.getBoundingClientRect().top - section.getBoundingClientRect().bottom };
  })()`);
}

async function warteBisRuhig(tab) {
  const ende = Date.now() + DEADLINE_MS;
  let vorher = await tab.evaluate("scrollY");
  for (;;) {
    await new Promise((fertig) => setTimeout(fertig, RUHE_MS));
    const jetzt = await tab.evaluate("scrollY");
    if (jetzt === vorher) return;
    assert.ok(Date.now() < ende, "Nach „Skip“ hört die Seite nicht auf zu scrollen");
    vorher = jetzt;
  }
}

async function drueckeSkip(tab, fassung) {
  const label = wert(SKIP_KEY, "en").join(" ");
  const gedrueckt = await tab.evaluate(`(() => {
    const section = document.querySelector('[data-geschichte="${fassung}"]');
    const knopf = section && [...section.querySelectorAll("button")].find((el) => el.checkVisibility() && el.innerText.replace(/\\s+/g, " ").trim().toLowerCase() === ${JSON.stringify(label.toLowerCase())});
    knopf?.click();
    return Boolean(knopf);
  })()`);
  assert.ok(gedrueckt, `In der Geschichte gibt es keinen sichtbaren Knopf „${label}“`);
  return nachDemSprung(tab, fassung);
}

async function nachDemSprung(tab, fassung) {
  await warteBisRuhig(tab);
  return tab.evaluate(`(() => {
    const box = document.querySelector('[data-geschichte="${fassung}"]').getBoundingClientRect();
    return { oben: box.top, unten: box.bottom, fenster: innerHeight, y: scrollY, ganzUnten: scrollY + innerHeight >= document.documentElement.scrollHeight - ${TOLERANZ_PX} };
  })()`);
}

function hatRolle(knoten, rolle) {
  return !knoten.ignored && knoten.role?.value === rolle;
}

async function vorgelesen(tab, fassung) {
  await tab.cdp("Accessibility.enable");
  const { root } = await tab.cdp("DOM.getDocument", { depth: 0 });
  const { nodeId } = await tab.cdp("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-geschichte="${fassung}"]` });
  assert.ok(nodeId, `Die Fassung „${fassung}“ hat keine Section für die Geschichte`);
  const { node } = await tab.cdp("DOM.describeNode", { nodeId });
  const { nodes } = await tab.cdp("Accessibility.getFullAXTree");
  const nachId = new Map(nodes.map((knoten) => [knoten.nodeId, knoten]));
  const region = nodes.find((knoten) => knoten.backendDOMNodeId === node.backendNodeId);
  const texte = [];
  const sammle = (knoten) => {
    if (!knoten || hatRolle(knoten, "button")) return;
    if (hatRolle(knoten, "StaticText")) texte.push(knoten.name?.value ?? "");
    for (const kind of knoten.childIds ?? []) sammle(nachId.get(kind));
  };
  sammle(region);
  const ueberall = nodes.filter((knoten) => hatRolle(knoten, "StaticText")).map((knoten) => normal(knoten.name?.value ?? ""));
  return { rolle: region?.ignored ? "ignoriert" : region?.role?.value, gelesen: normal(texte.join(" ")), ueberall };
}

function pruefeVorlesen(gelesen, sprache) {
  assert.equal(gelesen.rolle, "region", `Die Section der Geschichte ist für Vorleseprogramme keine Region (Rolle: ${gelesen.rolle})`);
  const fehler = folgtGenau(gelesen.gelesen, vorleseStuecke(sprache));
  assert.equal(fehler, null, `Vorleseprogramm (${sprache}) liest die Geschichte nicht in der Reihenfolge: ${fehler}\nGelesen: ${gelesen.gelesen}`);
  for (const id of BLASEN) {
    const satz = wert(`tag.${id}`, sprache)[0];
    const anzahl = gelesen.ueberall.filter((text) => text.includes(satz)).length;
    assert.equal(anzahl, 1, `Vorleseprogramm (${sprache}) liest „${satz}“ ${anzahl}-mal statt einmal (Bühne oder versteckte Fassung nicht ausgeblendet?)`);
  }
}

async function vorgelesenBis(tab, fassung, sprache) {
  const ende = Date.now() + DEADLINE_MS;
  let gelesen = await vorgelesen(tab, fassung);
  while (folgtGenau(gelesen.gelesen, vorleseStuecke(sprache)) && Date.now() < ende) {
    await new Promise((fertig) => setTimeout(fertig, POLL_MS));
    gelesen = await vorgelesen(tab, fassung);
  }
  return gelesen;
}

function schluesselDerSeite(html) {
  return [
    ...[...html.matchAll(/data-i18n="([^"]+)"/gu)].map((treffer) => treffer[1]),
    ...[...html.matchAll(/data-i18n-attr="([^"]+)"/gu)].flatMap((treffer) => treffer[1].split(";").map((paar) => (paar.split(":")[1] ?? "").trim())),
  ];
}

function klartext(eintrag) {
  return typeof eintrag === "string" ? eintrag : eintrag.map((teil) => (typeof teil === "string" ? teil : teil.text ?? "")).join("");
}

let site;

before(() => {
  const env = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC };
  site = buildSite("geschichte-browser-", "dist", { env });
});

after(() => removeBuild(site?.workDir));

test("Gebaute /neu/: die Geschichte nennt jeden ihrer Texte über data-i18n, und jeder Schlüssel der Seite hat einen englischen und deutschen Text", () => {
  const html = readFileSync(join(site.distDir, "neu", "index.html"), "utf8");
  const aufDerSeite = new Set(schluesselDerSeite(html));
  const geschichtsSchluessel = [...new Set([...VORLESEN.filter((eintrag) => eintrag.key).map((eintrag) => eintrag.key), SKIP_KEY])];
  const fehlen = geschichtsSchluessel.filter((schluessel) => !aufDerSeite.has(schluessel));
  assert.deepEqual(fehlen, [], `Diese Texte der Geschichte stehen nicht mit data-i18n in /neu/: ${fehlen.join(", ")}`);
  for (const sprache of ["en", "de"]) {
    const ohneText = [...aufDerSeite].filter((schluessel) => {
      const eintrag = STRINGS[sprache][schluessel];
      return eintrag === undefined || normal(klartext(eintrag)) === "";
    });
    assert.deepEqual(ohneText, [], `/neu/ nutzt Schlüssel ohne ${sprache}-Text: ${ohneText.join(", ")}`);
  }
});

test("Gebaute /neu/: Telefone, Hermes-Fenster, Tagesplan und Gastmahl-Karte nennen ihre Texte über data-i18n, damit „DE“ sie umstellt", () => {
  const html = readFileSync(join(site.distDir, "neu", "index.html"), "utf8");
  const aufDerSeite = new Set(schluesselDerSeite(html));
  const schluessel = [...new Set(ZUSTAENDE.flatMap((eintrag) => eintrag.schluessel))];
  for (const sprache of ["en", "de"]) for (const name of schluessel) wert(name, sprache);
  const fehlen = schluessel.filter((name) => !aufDerSeite.has(name));
  assert.deepEqual(fehlen, [], `Diese Texte von Telefonen, Hermes-Fenster und Tagesplan stehen nicht mit data-i18n in /neu/: ${fehlen.join(", ")}`);
});

test("Gebaute /neu/: jede id steht nur einmal, damit keine Fassung auf Muster der anderen, versteckten Fassung zeigt", () => {
  const html = readFileSync(join(site.distDir, "neu", "index.html"), "utf8");
  const ids = [...html.matchAll(/\sid="([^"]+)"/gu)].map((treffer) => treffer[1]);
  const doppelt = [...new Set(ids.filter((id, nummer) => ids.indexOf(id) !== nummer))];
  assert.deepEqual(doppelt, [], `Diese ids stehen in /neu/ mehrfach: ${doppelt.join(", ")}`);
});

async function vorwaertsUndZurueck(tab, fassung) {
  const blasen = blasenTexte("en");
  const vor = geprueft(await lauf(tab, { fassung: fassung.name, blasen }));
  assert.deepEqual(ersteSichtung(vor), REIHENFOLGE, "Vorwärts erscheinen die Blasen nicht in der Reihenfolge des Tages (erstmals ganz im Fenster)");
  pruefeBuehneSteht(vor, fassung);
  pruefeNieZugleich(vor);
  if (fassung.chat) pruefeChat(vor);
  const luecke = await lueckeNachDerSection(tab, fassung.name);
  assert.ok(luecke, "Nach der Geschichte kommt kein Inhalt mehr");
  assert.ok(Math.abs(luecke.luecke) <= TOLERANZ_PX, `Zwischen der Geschichte und ${luecke.name} liegen ${luecke.luecke} px`);

  const zurueck = geprueft(await lauf(tab, { fassung: fassung.name, blasen, rueckwaerts: true }));
  assert.deepEqual(ersteSichtung(zurueck, -1), [...REIHENFOLGE].reverse(), "Rückwärts kommen die Blasen nicht in umgekehrter Reihenfolge zurück");
  pruefeBuehneSteht(zurueck, fassung);
  if (fassung.chat) pruefeChat(zurueck);
}

async function wenigerBewegung(tab, fassung) {
  const proben = geprueft(await lauf(tab, { fassung: fassung.name, blasen: blasenTexte("en"), ruhig: true }));
  const bewegt = proben.filter((probe) => probe.bewegt.length > 0);
  assert.deepEqual(
    bewegt.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: ${probe.bewegt.join(" | ")}`),
    [],
    `Mit „weniger Bewegung“ bewegt sich die Bühne noch ${RUHE_MS} ms nach dem Halt`,
  );
  const laufend = proben.filter((probe) => probe.animationen > 0);
  assert.deepEqual(laufend.slice(0, ZEIGEN).map(wo), [], "Mit „weniger Bewegung“ läuft auf der Bühne eine Animation");
  const gesehen = ersteSichtung(proben);
  const nie = REIHENFOLGE.filter((id) => !gesehen.includes(id));
  assert.deepEqual(nie, [], `Mit „weniger Bewegung“ ist dieser Satz nirgends ganz zu sehen: ${nie.join(", ")}`);
}

async function aufDeutsch(tab) {
  const gedrueckt = await tab.evaluate(`(() => { const knopf = document.querySelector('button[data-lang="de"]'); knopf?.click(); return Boolean(knopf); })()`);
  assert.ok(gedrueckt, "kein Knopf „DE“");
  await tab.until("Seite steht auf Deutsch", `document.documentElement.lang === "de"`);
}

async function vorlesenBeideSprachen(tab, fassung) {
  pruefeVorlesen(await vorgelesenBis(tab, fassung.name, "en"), "en");
  await aufDeutsch(tab);
  pruefeVorlesen(await vorgelesenBis(tab, fassung.name, "de"), "de");
}

async function blaseWechseltSprache(tab, fassung) {
  const vor = geprueft(await lauf(tab, { fassung: fassung.name, blasen: blasenTexte("en"), stopBei: "a2" }));
  const stelle = vor.at(-1);
  assert.ok(stelle.sichtbar.some((blase) => blase.id === "a2"), "Beim Scrollen erscheint die Blase a2 nicht");
  const ladungen = tab.loads();
  await aufDeutsch(tab);
  const deutsch = geprueft(await lauf(tab, { fassung: fassung.name, blasen: blasenTexte("de"), von: stelle.stelle, stopBei: "a2" }));
  assert.ok(deutsch.at(-1).sichtbar.some((blase) => blase.id === "a2"), `Nach „DE“ steht die Blase a2 nicht auf Deutsch da: „${wert("tag.a2", "de").join(" ")}“`);
  assert.equal(tab.loads(), ladungen, "„DE“ lädt die Seite neu");
}

const PFEIL_DREHT_SICH_MS = 2_000;
const PFEIL_PROBEN = 60;
const PFEIL_SCHIEF = 0.05;
const UMKEHR_PX = 120;
const MIN_KNOPF_HANDY_PX = 44;
const NACH_UNTEN = "nach unten";
const NACH_OBEN = "nach oben";

function pfeilRichtung({ fassung, proben, schief, nachUnten, nachOben }) {
  const formen = [...document.querySelectorAll(`[data-geschichte="${fassung}"] [data-teil="skip"] svg *`)].filter((el) => el instanceof SVGGeometryElement);
  if (formen.length === 0) return "fehlt";
  const hoehen = formen.flatMap((form) => {
    const lage = form.getScreenCTM();
    return [...Array(proben + 1).keys()].map((nummer) => form.getPointAtLength((nummer / proben) * form.getTotalLength()).matrixTransform(lage).y);
  });
  const [oben, unten] = [Math.min(...hoehen), Math.max(...hoehen)];
  const schwerpunkt = (hoehen.reduce((summe, hoehe) => summe + hoehe, 0) / hoehen.length - oben) / (unten - oben);
  const HALB = 0.5;
  if (Math.abs(schwerpunkt - HALB) < schief) return "in keine Richtung";
  return schwerpunkt > HALB ? nachUnten : nachOben;
}

async function pruefePfeil(tab, fassung, { erwartet, wann }) {
  const optionen = { fassung: fassung.name, proben: PFEIL_PROBEN, schief: PFEIL_SCHIEF, nachUnten: NACH_UNTEN, nachOben: NACH_OBEN };
  const lies = () => tab.evaluate(`(${pfeilRichtung})(${JSON.stringify(optionen)})`);
  const ende = Date.now() + PFEIL_DREHT_SICH_MS;
  let richtung = await lies();
  while (richtung !== erwartet && Date.now() < ende) {
    await new Promise((fertig) => setTimeout(fertig, POLL_MS));
    richtung = await lies();
  }
  assert.equal(richtung, erwartet, `${wann} zeigt der Pfeil am Knopf „Skip“ nicht in die Richtung, in die der Knopf springt`);
}

async function scrolleUm(tab, strecke) {
  await tab.evaluate(`scrollBy({ top: ${strecke}, behavior: "instant" })`);
  await warteBisRuhig(tab);
}

async function springeMitDerTastatur(tab, fassung) {
  const knopf = `document.querySelector('[data-geschichte="${fassung.name}"] [data-teil="skip"]')`;
  const aussehen = () => tab.evaluate(`(() => { const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(${knopf}); return { umriss: outlineStyle !== "none" && parseFloat(outlineWidth) > 0, boxShadow }; })()`);
  const vorher = await aussehen();
  await tab.evaluate(`(() => { const section = document.querySelector('[data-geschichte="${fassung.name}"]'); section.tabIndex = -1; section.focus({ preventScroll: true }); })()`);
  await tab.press("Tab");
  assert.ok(await tab.evaluate(`document.activeElement === ${knopf}`), "In der Geschichte erreicht die Tab-Taste den Knopf „Skip“ nicht");
  const mitFokus = await aussehen();
  assert.ok(mitFokus.umriss || mitFokus.boxShadow !== vorher.boxShadow, "Am Knopf „Skip“ ist mit der Tastatur kein Fokus zu sehen");
  const box = await tab.evaluate(`(() => { const { left, top, right, bottom, height } = ${knopf}.getBoundingClientRect(); return { hoehe: height, ganz: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight }; })()`);
  assert.ok(box.ganz, "Der Knopf „Skip“ ragt aus dem Fenster");
  if (fassung.name === "handy") assert.ok(box.hoehe >= MIN_KNOPF_HANDY_PX, `Am Handy ist der Knopf „Skip“ nur ${box.hoehe} px hoch, für den Daumen nötig sind ${MIN_KNOPF_HANDY_PX} px`);
  await tab.press("Enter");
  return nachDemSprung(tab, fassung.name);
}

async function ueberspringen(tab, fassung) {
  const blasen = blasenTexte("en");
  geprueft(await lauf(tab, { fassung: fassung.name, blasen, stopBei: "a2" }));
  await pruefePfeil(tab, fassung, { erwartet: NACH_UNTEN, wann: "Beim Vorwärtsscrollen" });
  const vorwaerts = await springeMitDerTastatur(tab, fassung);
  assert.ok(
    vorwaerts.unten <= TOLERANZ_PX || vorwaerts.ganzUnten,
    `Vorwärts gedrückt liegt die Unterkante der Geschichte bei ${vorwaerts.unten} px im Fenster (scrollY ${vorwaerts.y}) statt darüber`,
  );
  const ende = await tab.evaluate(`(${seiteBisUnten})()`);
  geprueft(await lauf(tab, { fassung: fassung.name, blasen, rueckwaerts: true, von: ende, stopBei: "c5" }));
  await pruefePfeil(tab, fassung, { erwartet: NACH_OBEN, wann: "Beim Zurückscrollen" });
  await scrolleUm(tab, UMKEHR_PX);
  await pruefePfeil(tab, fassung, { erwartet: NACH_UNTEN, wann: "Nach dem Umkehren, wieder vorwärts," });
  await scrolleUm(tab, -UMKEHR_PX);
  await pruefePfeil(tab, fassung, { erwartet: NACH_OBEN, wann: "Nach dem zweiten Umkehren, wieder zurück," });
  const rueckwaerts = await drueckeSkip(tab, fassung.name);
  assert.ok(
    rueckwaerts.oben >= rueckwaerts.fenster - TOLERANZ_PX || rueckwaerts.y === 0,
    `Rückwärts gedrückt liegt die Oberkante der Geschichte bei ${rueckwaerts.oben} px (Fenster ${rueckwaerts.fenster} px, scrollY ${rueckwaerts.y}) statt darunter`,
  );
}

function ohneSkriptGesehen(optionen) {
  const normalText = (text) => text.replace(/\s+/gu, " ").trim();
  const section = document.querySelector(`[data-geschichte="${optionen.fassung}"]`);
  const skriptLief = document.querySelector("[data-geladen]") !== null;
  if (!section) return { skriptLief, fehlt: true };
  const gross = (el) => {
    const box = el.getBoundingClientRect();
    return el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && box.width > 1 && box.height > 1;
  };
  const lesbar = [...section.querySelectorAll("*")].filter((el) => el instanceof HTMLElement && !el.closest('[aria-hidden="true"]') && gross(el));
  return {
    skriptLief,
    unsichtbar: optionen.stuecke.filter((stueck) => !lesbar.some((el) => normalText(el.innerText).includes(stueck))),
    buehne: [...section.querySelectorAll('[aria-hidden="true"]')].filter(gross).length,
  };
}

async function ohneJavaScript(tab, fassung) {
  const optionen = { fassung: fassung.name, stuecke: vorleseStuecke("en") };
  const befund = await tab.evaluate(`(${ohneSkriptGesehen})(${JSON.stringify(optionen)})`);
  assert.equal(befund.skriptLief, false, "Das Skript der Seite lief trotz abgeschaltetem JavaScript - die Prüfung misst nicht ohne JavaScript");
  assert.ok(!befund.fehlt, "Ohne JavaScript fehlt die Section der Geschichte");
  assert.deepEqual(befund.unsichtbar, [], "Ohne JavaScript sind diese Sätze der Geschichte nicht als Text zu sehen");
  assert.equal(befund.buehne, 0, "Ohne JavaScript ist die gezeichnete Bühne zu sehen");
}

function schriftImTitel(zeilen) {
  const normalText = (text) => text.replace(/\s+/gu, " ").trim().toLowerCase();
  const teile = [...document.querySelectorAll('[data-geschichte] [aria-hidden="true"] *')].filter((el) => el instanceof HTMLElement && el.checkVisibility());
  return zeilen.map((zeile) => {
    const treffer = teile.filter((el) => normalText(el.innerText) === normalText(zeile)).at(-1);
    if (!treffer) return { zeile, fehlt: true };
    const { fontFamily, fontWeight } = getComputedStyle(treffer);
    return { zeile, schriftart: fontFamily, staerke: fontWeight };
  });
}

async function titelBehaeltSchrift(tab) {
  const zeilen = JSON.stringify([wert("tag.titelOben", "en").join(" "), "Julius Caesar"]);
  const messen = () => tab.evaluate(`(${schriftImTitel})(${zeilen})`);
  await oeffne(tab);
  const amHandy = await messen();
  assert.deepEqual(amHandy.filter((zeile) => zeile.fehlt), [], "Am Handy fehlt eine Zeile im Titel der Geschichte");
  for (const groesse of BREITER) {
    await tab.resize(groesse);
    assert.deepEqual(await messen(), amHandy, `Bei ${groesse.width} px steht der Titel der Geschichte in einer anderen Schrift als am Handy`);
  }
}

function bildGroessen(fassung) {
  const alle = [...document.querySelectorAll(`[data-geschichte="${fassung}"] img`)];
  return alle.filter((bild) => bild.checkVisibility()).map((bild) => {
    const { width, height } = getComputedStyle(bild);
    const teil = bild.closest("[data-teil]")?.dataset.teil ?? "ohne Teil";
    return { nummer: alle.indexOf(bild), bild: `${teil}: ${bild.src.split("/").at(-1)}`, breite: parseFloat(width), hoehe: parseFloat(height), geladen: bild.naturalWidth > 0 };
  });
}

async function bilderBehaltenGroesse(tab, fassung) {
  const messen = () => tab.evaluate(`(${bildGroessen})(${JSON.stringify(fassung.name)})`);
  const zurueckgehalten = tab.hold(BILDER_DER_GESCHICHTE);
  await oeffne(tab);
  await tab.evaluate(`document.querySelectorAll("[data-geschichte] img").forEach((bild) => { bild.loading = "eager"; })`);
  const vorher = await messen();
  assert.ok(vorher.length > 0, "Die Geschichte zeigt kein Bild - die Prüfung misst dann nichts");
  assert.deepEqual(vorher.filter((bild) => bild.geladen), [], "Diese Bilder waren schon vor der ersten Messung geladen - die Prüfung misst dann nichts");
  zurueckgehalten.release();
  await tab.until(
    "Alle Bilder der Geschichte sind geladen",
    `[...document.querySelectorAll('[data-geschichte="${fassung.name}"] img')].filter((bild) => bild.checkVisibility()).every((bild) => bild.complete && bild.naturalWidth > 0)`,
  );
  await tab.settle();
  const nachher = await messen();
  const paare = nachher.map((jetzt) => [vorher.find((davor) => davor.nummer === jetzt.nummer), jetzt]).filter(([davor]) => davor);
  const springt = paare.filter(([davor, jetzt]) => ["breite", "hoehe"].some((mass) => Math.abs(jetzt[mass] - davor[mass]) > TOLERANZ_PX));
  assert.deepEqual(
    springt.map(([davor, jetzt]) => `${jetzt.bild}: ${davor.breite}×${davor.hoehe} px vor dem Laden, ${jetzt.breite}×${jetzt.hoehe} px danach`),
    [],
    "Bilder der Geschichte ändern beim Laden ihre Größe, der Besucher sieht sie springen",
  );
}

function pruefeWeltRichtung(proben, richtung, fenster) {
  const falsch = [];
  for (let nummer = 1; nummer < proben.length; nummer += 1) {
    const [vorher, jetzt] = [proben[nummer - 1], proben[nummer]];
    if (richtung * (vorher.welt.links - jetzt.welt.links) > TOLERANZ_PX) falsch.push(`scrollY ${vorher.stelle}→${jetzt.stelle}: Welt von ${vorher.welt.links} auf ${jetzt.welt.links} px`);
  }
  const wort = richtung < 0 ? "vorwärts nach rechts" : "rückwärts nach links";
  assert.deepEqual(falsch.slice(0, ZEIGEN), [], `Die Welt wandert beim Scrollen ${wort} zurück`);
  const weite = richtung * (proben.at(-1).welt.links - proben[0].welt.links);
  assert.ok(weite >= fenster, `Die Welt wandert über die ganze Geschichte nur ${weite} px weit, nicht einmal eine Fensterbreite (${fenster} px)`);
}

function pruefeWeltStehtAnDenOrten(proben, fenster) {
  for (const ort of ORTE) {
    const dort = proben.filter((probe) => probe.sichtbar.some((blase) => ort.blasen.includes(blase.id)));
    assert.ok(dort.length > 0, `Am Ort ${ort.name} ist keine seiner Blasen (${ort.blasen.join(", ")}) zu sehen`);
    const lagen = dort.map((probe) => probe.welt.links);
    const spanne = Math.max(...lagen) - Math.min(...lagen);
    assert.ok(spanne <= STILL_ANTEIL * fenster, `Während am Ort ${ort.name} gesprochen wird, fährt die Welt ${spanne} px weit statt fast stillzustehen`);
  }
}

function steht(probe, ort) {
  return probe.sichtbar.some((blase) => blase.id === `ort:${ort.teil}`);
}

function pruefeOrtImBild(proben, fenster) {
  const mitte = fenster * HALB;
  for (const ort of ORTE) {
    const name = wert(ort.schluessel, "en").join(" ");
    const dort = proben.filter((probe) => steht(probe, ort));
    assert.ok(dort.length > 0, `Der Ortsname „${name}“ steht beim Scrollen nie ganz sichtbar auf der Bühne`);
    const nichtMitte = dort.filter((probe) => {
      const box = probe.welt.orte[ort.teil];
      return !box.sichtbar || box.links > mitte || box.rechts < mitte;
    });
    assert.deepEqual(nichtMitte.slice(0, ZEIGEN).map(wo), [], `Während „${name}“ steht, liegt die Zeichnung ${ort.name} nicht in der Bildmitte`);
    for (const anderer of ORTE.filter((kandidat) => kandidat !== ort)) {
      const imBild = dort.filter((probe) => {
        const box = probe.welt.orte[anderer.teil];
        return box.sichtbar && box.rechts > TOLERANZ_PX && box.links < fenster - TOLERANZ_PX;
      });
      assert.deepEqual(imBild.slice(0, ZEIGEN).map(wo), [], `Während „${name}“ steht, ist die Zeichnung ${anderer.name} im Bild`);
    }
  }
}

function amHimmel(probe, teil) {
  return probe.welt.himmel[teil];
}

function pruefeHimmel(proben) {
  const start = proben[0];
  assert.equal(start.stelle, 0, "Die Messung beginnt nicht am Anfang der Seite");
  const tag = amHimmel(start, "himmel-tag");
  assert.ok(tag.deckkraft <= DECKKRAFT_NULL, `Am Start (Morgenrot) ist die Tagesschicht des Himmels schon zu ${tag.deckkraft} gedeckt statt 0`);
  const nichtTag = anDerTaverne(proben).filter((probe) => !amHimmel(probe, "himmel-tag").sichtbar || amHimmel(probe, "himmel-tag").deckkraft < DECKKRAFT_VOLL);
  assert.deepEqual(
    nichtTag.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: Deckkraft ${amHimmel(probe, "himmel-tag").deckkraft}`),
    [],
    "An der Taverne ist die Tagesschicht des Himmels nicht voll gedeckt",
  );
}

function zustandsTexte(sprache) {
  return ZUSTAENDE.map((eintrag) => ({ id: eintrag.id, in: eintrag.in, texte: eintrag.schluessel.map((schluessel) => wert(schluessel, sprache).join(" ")) }));
}

function ortsnamen(fassung) {
  const imSchild = (ort) => (fassung.name === "handy" && ort.satz ? [ort.schluessel, ort.satz] : [ort.schluessel]);
  return ORTE.flatMap((ort) => imSchild(ort).map((schluessel) => ({ id: `ort:${ort.teil}`, texte: [wert(schluessel, "en").join(" ")] })));
}

function anDerTaverne(proben) {
  const taverne = ORTE.find((ort) => ort.schluessel === "tag.taverne");
  const dort = proben.filter((probe) => steht(probe, taverne));
  assert.ok(dort.length > 0, `Der Ortsname „${wert(taverne.schluessel, "en").join(" ")}“ steht beim Scrollen nie ganz sichtbar auf der Bühne`);
  return dort;
}

function pruefeNacht(vor) {
  const start = vor[0];
  assert.equal(start.stelle, 0, "Die Messung beginnt nicht am Anfang der Seite");
  const morgens = start.welt.himmel;
  assert.ok(morgens["himmel-nacht"].deckkraft <= DECKKRAFT_NULL, `Am Start (Morgenrot) ist die Nachtschicht des Himmels schon zu ${morgens["himmel-nacht"].deckkraft} gedeckt statt 0`);
  assert.ok(!morgens.sterne.zuSehen, "Am Start (Morgenrot) stehen schon die Sterne am Himmel");
  const schluss = vor.filter((probe) => probe.sichtbar.some((blase) => blase.id === SCHLUSS));
  assert.ok(schluss.length > 0, "Der Schlusssatz der Geschichte steht beim Scrollen nie ganz sichtbar auf der Bühne");
  const keineNacht = schluss.filter((probe) => {
    const himmel = probe.welt.himmel;
    return !himmel["himmel-nacht"].sichtbar || himmel["himmel-nacht"].deckkraft < DECKKRAFT_VOLL || !himmel.sterne.zuSehen || !himmel.mond.zuSehen || himmel.sonne.zuSehen;
  });
  assert.deepEqual(
    keineNacht.slice(0, ZEIGEN).map((probe) => {
      const himmel = probe.welt.himmel;
      return `${wo(probe)}: Nacht ${himmel["himmel-nacht"].deckkraft}, Sterne ${himmel.sterne.zuSehen ? "zu sehen" : "weg"}, Mond ${himmel.mond.zuSehen ? "zu sehen" : "weg"}, Sonne ${himmel.sonne.zuSehen ? "zu sehen" : "weg"}`;
    }),
    [],
    "Am Ende der Geschichte (Schlusssatz steht) ist nicht Nacht: Nachtschicht voll gedeckt, Sterne und Mond zu sehen, die Sonne weg",
  );
}

function pruefeTagKommtZurueck(zurueck) {
  const nichtTag = anDerTaverne(zurueck).filter((probe) => {
    const himmel = probe.welt.himmel;
    return himmel["himmel-tag"].deckkraft < DECKKRAFT_VOLL || himmel["himmel-nacht"].deckkraft > DECKKRAFT_NULL || himmel.sterne.zuSehen || !himmel.sonne.zuSehen;
  });
  assert.deepEqual(
    nichtTag.slice(0, ZEIGEN).map((probe) => {
      const himmel = probe.welt.himmel;
      return `${wo(probe)}: Tag ${himmel["himmel-tag"].deckkraft}, Nacht ${himmel["himmel-nacht"].deckkraft}, Sterne ${himmel.sterne.zuSehen ? "zu sehen" : "weg"}, Sonne ${himmel.sonne.zuSehen ? "zu sehen" : "weg"}`;
    }),
    [],
    "Rückwärts an der Taverne ist nicht wieder Tag (Tagesschicht voll, keine Nacht, keine Sterne, die Sonne steht)",
  );
}

function animationenAnDenOrten(proben) {
  return ORTE.map((ort) => {
    const dort = proben.filter((probe) => steht(probe, ort));
    assert.ok(dort.length > 0, `Der Ortsname „${wert(ort.schluessel, "en").join(" ")}“ steht beim Scrollen nie ganz sichtbar auf der Bühne`);
    const zeichnung = (probe) => probe.welt.orte[ort.teil];
    return { ort, dort, laufend: dort.map((probe) => zeichnung(probe).animationen) };
  });
}

async function stillOhneBewegung(tab, fassung) {
  const optionen = { fassung: fassung.name, blasen: ortsnamen(fassung), welt: ORTE.map((ort) => ort.teil) };
  const ruhig = animationenAnDenOrten(geprueft(await lauf(tab, optionen)));
  const bewegt = ruhig.flatMap(({ ort, dort, laufend }) => dort.filter((probe, nummer) => laufend[nummer] > 0).map((probe) => `${ort.name}, ${wo(probe)}`));
  assert.deepEqual(bewegt.slice(0, ZEIGEN), [], "Mit „weniger Bewegung“ laufen an einem Ort noch Flammen, Dampf oder Wasser");

  await tab.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  const lebendig = animationenAnDenOrten(geprueft(await lauf(tab, { ...optionen, rueckwaerts: true })));
  const starr = lebendig.filter(({ laufend }) => Math.max(...laufend) === 0).map(({ ort }) => ort.name);
  assert.deepEqual(starr, [], "Ohne „weniger Bewegung“ bewegt sich an diesen Orten nichts (Flammen, Dampf, Wasser) - die Prüfung oben misst dann nichts");
}

function bilderDerGeschichte() {
  const ausStil = (wert) => [...wert.matchAll(/url\("((?:[^"\\]|\\.)*)"\)/gu)].map((treffer) => treffer[1]);
  const ausSrcset = (wert) => (wert ? wert.split(",").map((teil) => teil.trim().split(/\s+/u)[0]) : []);
  const stile = (el) =>
    [null, "::before", "::after"].flatMap((art) => {
      const stil = getComputedStyle(el, art);
      return ["backgroundImage", "maskImage", "webkitMaskImage", "listStyleImage", "borderImageSource", "content"].flatMap((name) => ausStil(stil[name] ?? ""));
    });
  const quellen = (el) => [
    el.getAttribute("src") ?? "",
    el.getAttribute("href") ?? "",
    el.getAttribute("xlink:href") ?? "",
    ...ausSrcset(el.getAttribute("srcset")),
  ];
  const bildArtig = (el) => el instanceof HTMLImageElement || el instanceof SVGImageElement || el instanceof HTMLSourceElement;
  const alle = [...document.querySelectorAll("[data-geschichte]")].flatMap((section) => [section, ...section.querySelectorAll("*")]);
  const adressen = alle.flatMap((el) => [...(bildArtig(el) ? quellen(el) : []), ...stile(el)]);
  return [...new Set(adressen.filter((adresse) => adresse && !adresse.startsWith("data:") && !adresse.startsWith("#")))].map((adresse) => new URL(adresse, location.href).href);
}

async function dieWelt(tab, fassung) {
  const fenster = fassung.groesse.width;
  const optionen = { fassung: fassung.name, blasen: [...blasenTexte("en"), ...ortsnamen(fassung)], welt: ORTE.map((ort) => ort.teil) };
  const vor = geprueft(await lauf(tab, optionen));
  pruefeWeltRichtung(vor, -1, fenster);
  pruefeWeltStehtAnDenOrten(vor, fenster);
  pruefeOrtImBild(vor, fenster);
  pruefeHimmel(vor);
  pruefeNacht(vor);
  const zurueck = geprueft(await lauf(tab, { ...optionen, rueckwaerts: true }));
  pruefeWeltRichtung(zurueck, 1, fenster);
  pruefeTagKommtZurueck(zurueck);

  const ursprung = await tab.evaluate("location.origin");
  const bilder = await tab.evaluate(`(${bilderDerGeschichte})()`);
  const fremd = bilder.filter((adresse) => !adresse.startsWith(`${ursprung}${BILDER_ORDNER}`));
  assert.deepEqual(fremd, [], `Die Geschichte nimmt Bilder von außerhalb ${BILDER_ORDNER}`);
  const geladen = tab.requests.filter((adresse) => adresse.startsWith(`${ursprung}${BILDER_ORDNER}`));
  const fehlen = geladen.filter((adresse) => !existsSync(join(site.distDir, decodeURIComponent(new URL(adresse).pathname))));
  assert.deepEqual(fehlen, [], "Die Geschichte fragt Bilder an, die es in der gebauten Website nicht gibt");
}

function erstmals(proben, id) {
  return proben.findIndex((probe) => probe.sichtbar.some((eintrag) => eintrag.id === id));
}

function sichtbarBei(probe, id) {
  return probe.sichtbar.some((eintrag) => eintrag.id === id);
}

function abfolge(proben, zustaende) {
  const gesehen = zustaende.map((eintrag) => ({ id: eintrag.id, bei: erstmals(proben, eintrag.id) })).filter((eintrag) => eintrag.bei >= 0);
  gesehen.sort((links, rechts) => links.bei - rechts.bei);
  return gesehen.map((eintrag) => eintrag.id);
}

function vorDem(proben, [frueher, spaeter], wie = "vorher") {
  const [erst, dann] = [erstmals(proben, frueher), erstmals(proben, spaeter)];
  assert.ok(erst >= 0, `Beim Scrollen ist nie zu sehen: ${frueher}`);
  assert.ok(dann >= 0, `Beim Scrollen ist nie zu sehen: ${spaeter}`);
  const stelle = (nummer) => proben[nummer].stelle;
  assert.ok(wie === "spaetestens" ? erst <= dann : erst < dann, `„${frueher}“ ist erstmals bei scrollY ${stelle(erst)} zu sehen, „${spaeter}“ schon bei scrollY ${stelle(dann)}`);
}

function pruefeNieZugleichZustaende(proben) {
  for (const gruppe of NIE_ZUGLEICH_ZUSTAENDE) {
    const zugleich = proben.filter((probe) => gruppe.filter((eintrag) => sichtbarBei(probe, eintrag.id)).length > 1);
    assert.deepEqual(zugleich.slice(0, ZEIGEN).map(wo), [], `Diese Stände stehen zugleich da statt nacheinander: ${gruppe.map((eintrag) => eintrag.id).join(" / ")}`);
  }
}

function pruefeAbfolge(proben, zustaende, richtung) {
  const erwartet = zustaende.map((eintrag) => eintrag.id);
  const reihe = richtung > 0 ? erwartet : [...erwartet].reverse();
  assert.deepEqual(abfolge(proben, zustaende), reihe, `${richtung > 0 ? "Vorwärts" : "Rückwärts"} kommen die Stände nicht in dieser Folge`);
}

function pruefeFensterAmHandy(proben, richtung) {
  const gesehen = abfolge(proben, ANRUF_FENSTER);
  assert.ok(gesehen.includes(FENSTER_WAEHLT.id), `Das Hermes-Fenster zeigt nie „${FENSTER_WAEHLT.id}“`);
  const reihe = ANRUF_FENSTER.map((eintrag) => eintrag.id);
  const geordnet = richtung > 0 ? reihe : [...reihe].reverse();
  const stellen = gesehen.map((id) => geordnet.indexOf(id));
  assert.ok(stellen.every((stelle, nummer) => nummer === 0 || stelle > stellen[nummer - 1]), `${richtung > 0 ? "Vorwärts" : "Rückwärts"} zeigt das Hermes-Fenster seine Stände in falscher Folge: ${gesehen.join(" → ")}`);
}

function pruefeNichtWaehrend(proben, blase, zustaendeAus) {
  for (const eintrag of zustaendeAus) {
    const falsch = proben.filter((probe) => sichtbarBei(probe, blase) && sichtbarBei(probe, eintrag.id));
    assert.deepEqual(falsch.slice(0, ZEIGEN).map(wo), [], `Während die Blase ${blase} steht, ist noch „${eintrag.id}“ zu sehen`);
  }
}

function pruefeTaverneVorwaerts(proben, fassung) {
  vorDem(proben, [KOCH_KLINGELT.id, KOCH_VERBUNDEN.id]);
  vorDem(proben, [KOCH_KLINGELT.id, "b1"]);
  vorDem(proben, [KOCH_VERBUNDEN.id, "b1"], "spaetestens");
  pruefeNichtWaehrend(proben, "b1", [KOCH_KLINGELT]);
  vorDem(proben, [FENSTER_WAEHLT.id, KOCH_VERBUNDEN.id]);
  if (fassung.name === "desktop") {
    pruefeAbfolge(proben, ANRUF_FENSTER, 1);
    vorDem(proben, [FENSTER_GESPRAECH.id, "b1"], "spaetestens");
    pruefeNichtWaehrend(proben, "b1", [FENSTER_WAEHLT]);
  } else {
    pruefeFensterAmHandy(proben, 1);
  }
}

function pruefeSenatUndPlanVorwaerts(proben) {
  vorDem(proben, ["c1", KLEO_KLINGELT.id]);
  vorDem(proben, [KLEO_KLINGELT.id, KLEO_HERMES.id]);
  vorDem(proben, [KLEO_HERMES.id, "c4"]);
  vorDem(proben, ["a2", PLAN_MAHL.id]);
  vorDem(proben, [PLAN_MAHL.id, "b1"]);
  pruefeAbfolge(proben, GASTMAHL, 1);
  vorDem(proben, ["c4", GASTMAHL_52.id]);
  const mitKarte = proben.filter((probe) => GASTMAHL.some((eintrag) => sichtbarBei(probe, eintrag.id)));
  assert.ok(sichtbarBei(mitKarte.at(-1), GASTMAHL_FERTIG.id), `Am Ende zeigt die Gastmahl-Karte nicht „${wert("tag.allesErledigt", "en").join(" ")}“ (${wo(mitKarte.at(-1))})`);
}

async function telefoneUndPlan(tab, fassung) {
  const blasen = [...blasenTexte("en"), ...zustandsTexte("en")];
  const vor = geprueft(await lauf(tab, { fassung: fassung.name, blasen }));
  pruefeNieZugleichZustaende(vor);
  pruefeTaverneVorwaerts(vor, fassung);
  pruefeSenatUndPlanVorwaerts(vor);

  const zurueck = geprueft(await lauf(tab, { fassung: fassung.name, blasen, rueckwaerts: true }));
  pruefeNieZugleichZustaende(zurueck);
  pruefeAbfolge(zurueck, ANRUF_KOCH, -1);
  if (fassung.name === "desktop") pruefeAbfolge(zurueck, ANRUF_FENSTER, -1);
  else pruefeFensterAmHandy(zurueck, -1);
  pruefeAbfolge(zurueck, ANRUF_KLEO, -1);
  pruefeAbfolge(zurueck, GASTMAHL, -1);
  assert.ok(erstmals(zurueck, PLAN_MAHL.id) >= 0, `Rückwärts kommt im Tagesplan „${PLAN_MAHL.id}“ nicht zurück`);
}

function bisZurLetztenBlase(proben, ort, eintrag) {
  const eigene = SPRECHER.filter((sprecher) => sprecher.ort === eintrag.ort && sprecher.teil === eintrag.teil).map((sprecher) => sprecher.blase);
  const anrufe = ZUSTAENDE.filter((stand) => stand.in === eintrag.teil).map((stand) => stand.id);
  const ab = eintrag.blickt ? eigene : [...ort.blasen, ...anrufe];
  const beginn = proben.findIndex((probe) => ab.some((id) => sichtbarBei(probe, id)));
  const letzte = erstmals(proben, ort.blasen.at(-1));
  assert.ok(beginn >= 0 && letzte >= beginn, `Im Ort „${ort.name}“ ist die Blase ${ort.blasen.at(-1)} beim Scrollen nie ganz zu sehen - die Prüfung misst dann nichts`);
  return proben.slice(beginn, letzte + 1);
}

async function figurenImFenster(tab, fassung) {
  const blasen = [...blasenTexte("en"), ...zustandsTexte("en")];
  const proben = geprueft(await lauf(tab, hochformatOptionen(fassung, { blasen, figuren: FIGUREN })));
  fehltAufDerBuehne(proben);
  for (const eintrag of FIGUREN) {
    const ort = ORTE.find((kandidat) => kandidat.teil === eintrag.ort);
    const dort = bisZurLetztenBlase(proben, ort, eintrag);
    const gemessen = dort.map((probe) => ({ probe, box: probe.figuren.find((kandidat) => kandidat.ort === eintrag.ort && kandidat.teil === eintrag.teil) }));
    const draussen = gemessen.filter(({ probe, box }) => !box.sichtbar || (eintrag.blickt ? kopfDraussen(box, probe.rahmen, eintrag.blickt) : !box.innen));
    assert.deepEqual(
      draussen.slice(0, ZEIGEN).map(({ probe, box }) => `${wo(probe)}: ${box.sichtbar ? "" : "nicht zu sehen, "}links ${box.links}, oben ${box.oben}, rechts ${box.rechts}, unten ${box.unten}, Fenster ${probe.rahmen.breite}×${probe.rahmen.hoehe}`),
      [],
      `Im Ort „${ort.name}“ ist ${eintrag.blickt ? "vom ersten eigenen Satz" : "von der ersten Blase oder dem Klingeln"} bis zur letzten Blase ${eintrag.name} ${eintrag.blickt ? "nicht mit dem Gesicht (vom Ohr bis zum Mund)" : "nicht ganz"} im Fenster`,
    );
  }
}

const ANRUFE = Object.freeze([
  { name: "Hermes ruft den Koch an", telefon: "telefon-koch", staende: ANRUF_KOCH },
  { name: "Kleopatra ruft Caesar an, Hermes nimmt ab", telefon: "telefon-kleopatra", staende: ANRUF_KLEO },
]);
const TELEFONE = Object.freeze(ANRUFE.map((anruf) => anruf.telefon));
const DRITTEL = 3;
const ZWEI_DRITTEL = 2;
const HAELFTE = 2;
const STILL_PX = 0.5;

function boteOptionen(fassung, extra = {}) {
  return { fassung: fassung.name, blasen: [...blasenTexte("en"), ...zustandsTexte("en")], telefone: TELEFONE, ...extra };
}

function sitztAuf(fluegel, telefon) {
  const mitte = (fluegel.links + fluegel.rechts) * HALB;
  const obenDrittel = telefon.oben + telefon.hoehe / DRITTEL;
  return fluegel.sichtbar && mitte >= telefon.links && mitte <= telefon.rechts && fluegel.unten >= telefon.oben - TOLERANZ_PX && fluegel.unten <= obenDrittel;
}

function woFluegel(probe, telefon) {
  const { fluegel } = probe.bote;
  const box = probe.bote.telefone[telefon];
  const lage = fluegel.sichtbar ? `Flügel links ${fluegel.links}, rechts ${fluegel.rechts}, unten ${fluegel.unten}` : "Flügel nicht zu sehen";
  return `${wo(probe)}: ${lage}; Telefon links ${box.links}, rechts ${box.rechts}, oben ${box.oben}, Höhe ${box.hoehe}`;
}

function waehrend(proben, anruf) {
  return proben.filter((probe) => anruf.staende.some((eintrag) => sichtbarBei(probe, eintrag.id)));
}

function pruefeSitztAufDemTelefon(proben, richtung) {
  for (const anruf of ANRUFE) {
    const dort = waehrend(proben, anruf);
    assert.ok(dort.length > 0, `${richtung > 0 ? "Vorwärts" : "Rückwärts"} ist der Anruf „${anruf.name}“ nie zu sehen (${anruf.staende.map((eintrag) => eintrag.id).join(" / ")})`);
    const daneben = dort.filter((probe) => !sitztAuf(probe.bote.fluegel, probe.bote.telefone[anruf.telefon]));
    assert.deepEqual(
      daneben.slice(0, ZEIGEN).map((probe) => woFluegel(probe, anruf.telefon)),
      [],
      `${richtung > 0 ? "Vorwärts" : "Rückwärts"}: Während „${anruf.name}“ sitzt der Flügel nicht auf dem Telefon (Unterkante im oberen Drittel, Mitte über dem Telefon)`,
    );
  }
}

function zwischenDenAnrufen(proben, richtung) {
  const stellen = ANRUFE.map((anruf) => proben.flatMap((probe, nummer) => (waehrend([probe], anruf).length > 0 ? [nummer] : [])));
  const [frueher, spaeter] = richtung > 0 ? stellen : [...stellen].reverse();
  const von = Math.max(...frueher);
  const bis = Math.min(...spaeter);
  assert.ok(bis - von > DRITTEL, `Zwischen den beiden Anrufen liegen beim Scrollen kaum Messstellen (scrollY ${proben[von]?.stelle} bis ${proben[bis]?.stelle})`);
  return proben.slice(von + 1, bis);
}

function pruefeFliegtDazwischen(proben, richtung) {
  const dazwischen = zwischenDenAnrufen(proben, richtung);
  const sichtbar = dazwischen.filter((probe) => probe.bote.fluegel.sichtbar);
  assert.ok(sichtbar.length * DRITTEL >= dazwischen.length * ZWEI_DRITTEL, `Zwischen den Anrufen ist der Flügel nur an ${sichtbar.length} von ${dazwischen.length} Stellen zu sehen`);
  const fliegt = sichtbar.filter((probe) => !TELEFONE.some((telefon) => sitztAuf(probe.bote.fluegel, probe.bote.telefone[telefon])));
  assert.ok(fliegt.length > 0, "Zwischen den Anrufen verlässt der Flügel die Telefone nie");
  const paare = dazwischen.slice(1).map((probe, nummer) => [dazwischen[nummer], probe]).filter(([vorher, jetzt]) => vorher.bote.fluegel.sichtbar && jetzt.bote.fluegel.sichtbar);
  const still = paare.filter(([vorher, jetzt]) => ["links", "oben"].every((seite) => Math.abs(vorher.bote.fluegel[seite] - jetzt.bote.fluegel[seite]) <= STILL_PX));
  assert.ok(
    still.length * HAELFTE <= paare.length,
    `Zwischen den Anrufen steht der Flügel beim Scrollen an ${still.length} von ${paare.length} Schritten still, statt zu fliegen (z. B. ${still.slice(0, ZEIGEN).map(([, jetzt]) => wo(jetzt)).join("; ")})`,
  );
}

async function derBote(tab, fassung) {
  const vor = geprueft(await lauf(tab, boteOptionen(fassung)));
  pruefeSitztAufDemTelefon(vor, 1);
  pruefeFliegtDazwischen(vor, 1);
  const zurueck = geprueft(await lauf(tab, boteOptionen(fassung, { rueckwaerts: true })));
  pruefeSitztAufDemTelefon(zurueck, -1);
  pruefeFliegtDazwischen(zurueck, -1);
}

function fluegelBewegt(vorher, nachher) {
  if (vorher.sichtbar !== nachher.sichtbar) return true;
  return ["links", "rechts", "oben", "unten"].some((seite) => Math.abs(vorher[seite] - nachher[seite]) > STILL_PX);
}

async function boteStehtStill(tab, fassung) {
  const proben = geprueft(await lauf(tab, boteOptionen(fassung, { ruhig: true })));
  for (const anruf of ANRUFE) {
    const gesehen = waehrend(proben, anruf).filter((probe) => probe.bote.fluegel.sichtbar);
    assert.ok(gesehen.length > 0, `Mit „weniger Bewegung“ ist der Flügel während „${anruf.name}“ nie zu sehen - die Prüfung misst dann nichts`);
  }
  const bewegt = proben.filter((probe) => fluegelBewegt(probe.bote.fluegel, probe.nachher.fluegel));
  assert.deepEqual(
    bewegt.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: links ${probe.bote.fluegel.links}→${probe.nachher.fluegel.links}, oben ${probe.bote.fluegel.oben}→${probe.nachher.fluegel.oben}, sichtbar ${probe.bote.fluegel.sichtbar}→${probe.nachher.fluegel.sichtbar}`),
    [],
    `Mit „weniger Bewegung“ bewegt sich der Flügel noch ${RUHE_MS} ms nach dem Halt`,
  );
}

const CAESAR_ZIMMER = bueste("ort-zimmer", "figur-caesar", { name: "Caesar im Schlafzimmer", blickt: LINKS });
const KOCH = bueste("ort-taverne", "figur-koch", { name: "der Koch in der Taverne", blickt: LINKS });
const CAESAR_SENAT = bueste("ort-senat", "figur-caesar", { name: "Caesar im Senat", blickt: LINKS });
const KLEOPATRA = bueste("ort-garten", "figur-kleopatra", { name: "Kleopatra im Garten", blickt: RECHTS });
const CAESAR_GARTEN = bueste("ort-garten", "figur-caesar", { name: "Caesar im Garten", blickt: LINKS });
const SPRECHER = Object.freeze(
  [
    ["a2", CAESAR_ZIMMER], ["b2", KOCH], ["b3", KOCH], ["c1", CAESAR_SENAT], ["c2", CAESAR_SENAT], ["c3", CAESAR_SENAT],
    ["d1", KLEOPATRA], ["d2", CAESAR_GARTEN], ["d3", KLEOPATRA], ["d4", CAESAR_GARTEN],
  ].map(([blase, figur]) => Object.freeze({ blase, ...figur })),
);
const TELEFON_SPRICHT = Object.freeze({ a1: ["ort-zimmer", "tagesplan"], a3: ["ort-zimmer", "tagesplan"], b1: ["ort-taverne", "telefon-koch"], c4: ["ort-senat", "telefon-kleopatra"], c5: ["ort-senat", "telefon-kleopatra"] });
const SPITZE_RAGT_PX = 4;
const WEITERER_LAUF_SCHRITT_PX = 60;
const LEER_UEBER_DEM_KOPF = 0.08;
const KOPF_ANTEIL = 0.4;
const KOPF_IM_BILD = Object.freeze({ [LINKS]: Object.freeze({ von: 0.28, bis: 0.86 }), [RECHTS]: Object.freeze({ von: 0.21, bis: 0.76 }) });
const KOPF_AB = Object.freeze({ "figur-caesar": 0.12, "figur-kleopatra": 0.12, "figur-koch": LEER_UEBER_DEM_KOPF });
const GESICHT = Object.freeze({ [LINKS]: Object.freeze({ von: 0.33, bis: 0.6 }), [RECHTS]: Object.freeze({ von: 0.4, bis: 0.67 }) });
const SAFARI_OBEN_PX = 62;
const SAFARI_UNTEN_PX = 58;
const MIN_MESSSTELLEN = 10;

function hochformatOptionen(fassung, extra = {}) {
  return { fassung: fassung.name, blasen: blasenTexte("en"), hochformat: true, figuren: SPRECHER, ...extra };
}

function inDerGeschichte(probe) {
  const { section, hoehe } = probe.rahmen;
  return section.oben < -TOLERANZ_PX && section.unten > hoehe + TOLERANZ_PX;
}

function pruefeFensterGedeckt(proben, richtung) {
  const drin = proben.filter(inDerGeschichte);
  assert.ok(drin.length >= MIN_MESSSTELLEN, `Nur ${drin.length} Messstellen liegen in der Geschichte - die Prüfung misst dann zu wenig`);
  const luecken = drin.filter(({ rahmen: { buehne, hoehe } }) => buehne.oben > TOLERANZ_PX || buehne.unten < hoehe - TOLERANZ_PX);
  const wort = richtung > 0 ? "Vorwärts" : "Rückwärts";
  assert.deepEqual(
    luecken.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: Bühne von ${probe.rahmen.buehne.oben} bis ${probe.rahmen.buehne.unten} px, Fenster ${probe.rahmen.hoehe} px hoch`),
    [],
    `${wort}: Die Bühne reicht nicht von der Oberkante bis zur Unterkante des Fensters (100lvh, hier innerHeight)`,
  );
  const seitlich = drin.filter(({ rahmen: { buehne, breite } }) => Math.abs(buehne.links) > TOLERANZ_PX || Math.abs(buehne.rechts - breite) > TOLERANZ_PX);
  assert.deepEqual(
    seitlich.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: Bühne von ${probe.rahmen.buehne.links} bis ${probe.rahmen.buehne.rechts} px, Fenster ${probe.rahmen.breite} px breit`),
    [],
    `${wort}: Die Bühne ist nicht genau so breit wie das Fenster, sie ragt seitlich hinaus oder lässt einen Rand`,
  );
  const erzaehlt = drin.filter((probe) => probe.sichtbar.length > 0);
  assert.ok(erzaehlt.length > 0, `${wort}: Beim Scrollen ist nie ein Satz der Geschichte zu sehen - die Prüfung misst dann nichts`);
  const oben = erzaehlt.map((probe) => probe.rahmen.buehne.oben);
  assert.ok(Math.max(...oben) - Math.min(...oben) <= TOLERANZ_PX, `${wort}: Die Bühne steht nicht fest, solange die Geschichte erzählt wird: ihre Oberkante wandert zwischen ${Math.min(...oben)} und ${Math.max(...oben)} px`);
  pruefeBildGehtWeiter(drin, wort);
}

function pruefeBildGehtWeiter(drin, wort) {
  const imGespraech = drin.filter((probe) => probe.sichtbar.some((blase) => BLASEN.includes(blase.id)));
  assert.ok(imGespraech.length > 0, `${wort}: Beim Scrollen ist nie eine Blase zu sehen - die Prüfung misst dann nichts`);
  const knapp = imGespraech.filter(({ rahmen: { buehne, hoehe } }) => buehne.oben > -SAFARI_OBEN_PX + TOLERANZ_PX || buehne.unten < hoehe + SAFARI_UNTEN_PX - TOLERANZ_PX);
  assert.deepEqual(
    knapp.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: Bühne von ${probe.rahmen.buehne.oben} bis ${probe.rahmen.buehne.unten} px, Fenster ${probe.rahmen.hoehe} px hoch`),
    [],
    `${wort}: Das Bild der Bühne geht nicht mindestens ${SAFARI_OBEN_PX} px über der Oberkante und ${SAFARI_UNTEN_PX} px unter der Unterkante des Fensters weiter. So weit zeigt Safari auf dem iPhone die Seite hinter Uhrzeit und Adressleiste, dort stünden sonst einfarbige Streifen`,
  );
}

async function buehneFuelltDasFenster(tab, fassung) {
  pruefeFensterGedeckt(geprueft(await lauf(tab, hochformatOptionen(fassung))), 1);
  pruefeFensterGedeckt(geprueft(await lauf(tab, hochformatOptionen(fassung, { rueckwaerts: true }))), -1);
}

function fehltAufDerBuehne(proben) {
  const fehlt = proben.map((probe) => probe.figuren.fehlt).find(Boolean);
  assert.ok(!fehlt, `Die Geschichte fehlt: ${fehlt}`);
}

function kopfUnten(box) {
  return box.oben + (box.unten - box.oben) * KOPF_ANTEIL;
}

function kopfDraussen(box, rahmen, blickt) {
  const breite = box.rechts - box.links;
  const { von, bis } = GESICHT[blickt];
  return box.links + breite * von < -TOLERANZ_PX || box.links + breite * bis > rahmen.breite + TOLERANZ_PX || box.oben < -TOLERANZ_PX || kopfUnten(box) > rahmen.hoehe + TOLERANZ_PX;
}

function ueberlappt(kopf, blase) {
  return blase.links < kopf.rechts - TOLERANZ_PX && blase.rechts > kopf.links + TOLERANZ_PX && blase.oben < kopf.unten - TOLERANZ_PX && blase.unten > kopf.oben + TOLERANZ_PX;
}

function kopfKasten(box) {
  return { links: box.links, rechts: box.rechts, oben: box.oben + (box.unten - box.oben) * LEER_UEBER_DEM_KOPF, unten: kopfUnten(box) };
}

function kopfOhneRand(box, { teil, blickt }) {
  const breite = box.rechts - box.links;
  const { von, bis } = KOPF_IM_BILD[blickt];
  return { links: box.links + breite * von, rechts: box.links + breite * bis, oben: box.oben + (box.unten - box.oben) * KOPF_AB[teil], unten: kopfUnten(box) };
}

function gesichtsMitte(box, { blickt }) {
  const { von, bis } = GESICHT[blickt];
  return box.links + (box.rechts - box.links) * (von + bis) * HALB;
}

function istQuer(fassung) {
  return fassung.name === "desktop" && !fassung.hoch;
}

function figurIn(probe, { ort, teil }) {
  return probe.figuren.find((kandidat) => kandidat.ort === ort && kandidat.teil === teil);
}

function zeigeKasten({ links, oben, rechts, unten }) {
  return `${[links, oben].map(Math.round).join("/")} bis ${[rechts, unten].map(Math.round).join("/")} px`;
}

function fehlerAmGesicht(probe, fassung) {
  return SPRECHER.filter((eintrag) => sichtbarBei(probe, eintrag.blase)).flatMap((eintrag) => {
    const box = figurIn(probe, eintrag);
    if (box.sichtbar && !kopfDraussen(box, probe.rahmen, eintrag.blickt)) return [];
    return [`${eintrag.blase}: Das Gesicht von ${eintrag.name} (vom Ohr bis zum Mund) liegt nicht im Fenster, ${box.sichtbar ? zeigeKasten(box) : "nicht zu sehen"}, Fenster ${fassung.groesse.width}×${fassung.groesse.height}`];
  });
}

function fehlerAmKopf(probe, fassung) {
  const { papiere } = probe.gespraech;
  const spricht = (figur) => SPRECHER.some(({ blase, ort, teil }) => ort === figur.ort && teil === figur.teil && sichtbarBei(probe, blase));
  const koepfe = FIGUREN.filter((figur) => figur.blickt && figurIn(probe, figur).sichtbar && (istQuer(fassung) || spricht(figur)));
  return koepfe.flatMap((figur) => {
    const kopf = kopfOhneRand(figurIn(probe, figur), figur);
    return papiere.filter((papier) => ueberlappt(kopf, papier)).map((papier) => `Blase ${papier.id} (${zeigeKasten(papier)}) verdeckt den Kopf: ${figur.name} (${zeigeKasten(kopf)})`);
  });
}

function sprecherVon(papier, probe, fassung) {
  const mensch = SPRECHER.find((eintrag) => eintrag.blase === papier.id);
  if (mensch) {
    const box = figurIn(probe, mensch);
    return { name: mensch.name, mitte: gesichtsMitte(box, mensch), ...kopfOhneRand(box, mensch) };
  }
  if (!istQuer(fassung)) return null;
  const [ort, teil] = TELEFON_SPRICHT[papier.id];
  const box = figurIn(probe, { ort, teil });
  return { name: `das Telefon (${teil})`, mitte: (box.links + box.rechts) * HALB, ...box };
}

function fehlerAnDerSpitze(papier, sprecher) {
  const mitte = ({ links, rechts }) => (links + rechts) * HALB;
  return papier.spitzen.flatMap((spitze) => {
    const wo = `Blase ${papier.id} (${zeigeKasten(papier)}), Spitze ${zeigeKasten(spitze)}`;
    const ragt = Math.max(papier.links - spitze.links, spitze.rechts - papier.rechts, spitze.unten - papier.unten);
    const haengtDran = spitze.links <= papier.rechts + TOLERANZ_PX && spitze.rechts >= papier.links - TOLERANZ_PX && spitze.oben <= papier.unten + TOLERANZ_PX && spitze.unten >= papier.oben - TOLERANZ_PX;
    if (ragt < SPITZE_RAGT_PX || !haengtDran) return [`${wo}: Die Spitze ragt nicht seitlich oder unten aus der Blase heraus`];
    if (!sprecher) return [];
    const daruber = mitte(spitze) >= sprecher.links && mitte(spitze) <= sprecher.rechts;
    const gleicheSeite = Math.sign(mitte(spitze) - mitte(papier)) === Math.sign(sprecher.mitte - mitte(papier));
    return daruber || gleicheSeite ? [] : [`${wo}: Die Spitze zeigt weg von dem, der spricht: ${sprecher.name} (${zeigeKasten(sprecher)})`];
  });
}

function fehlerAnDenSpitzen(probe, fassung) {
  const { papiere, blendetGerade } = probe.gespraech;
  const vonOben = [...papiere].sort((eins, zwei) => eins.oben - zwei.oben);
  const ohne = (papier) => papier.spitzen.length === 0;
  const muessen = istQuer(fassung) ? vonOben : vonOben.slice(-1);
  const fehlt = blendetGerade ? [] : muessen.filter(ohne).map((papier) => `Blase ${papier.id} hat keine Spitze`);
  const zuViele = fassung.name === "handy" && !blendetGerade ? vonOben.slice(0, -1).filter((papier) => !ohne(papier)).map((papier) => `Blase ${papier.id} hat noch eine Spitze, obwohl darunter die nächste steht`) : [];
  return [...fehlt, ...zuViele, ...papiere.flatMap((papier) => fehlerAnDerSpitze(papier, sprecherVon(papier, probe, fassung)))];
}

function fehlerAmHermesFenster(probe, fassung) {
  const { papiere, hermesFenster } = probe.gespraech;
  if (!istQuer(fassung) || !hermesFenster) return [];
  return papiere.filter((papier) => schneiden(papier, hermesFenster)).map((papier) => `Das Hermes-Fenster (${zeigeKasten(hermesFenster)}) liegt auf der Blase ${papier.id} (${zeigeKasten(papier)})`);
}

async function blasenBeiIhrenSprechern(tab, fassung, { sprache, schritt = SCHRITT_PX }) {
  const proben = geprueft(await lauf(tab, hochformatOptionen(fassung, { blasen: blasenTexte(sprache), figuren: FIGUREN, schritt })));
  fehltAufDerBuehne(proben);
  const wann = `${sprache}, ${fassung.groesse.width}×${fassung.groesse.height}`;
  const nie = BLASEN.filter((id) => erstmals(proben, id) < 0);
  assert.deepEqual(nie, [], `${wann}: Diese Blasen sind beim Scrollen nie ganz zu sehen - die Prüfung misst dann zu wenig`);
  const papiere = new Set(proben.flatMap((probe) => probe.gespraech.papiere.map(({ id }) => id)));
  assert.ok(papiere.size > 0, `${wann}: Auf der Bühne steht nie eine Blase mit [data-teil="blase"] - die Prüfung misst dann nichts`);
  return [fehlerAmGesicht, fehlerAmKopf, fehlerAnDenSpitzen, fehlerAmHermesFenster].flatMap((suche) => {
    const gefunden = proben.flatMap((probe) => suche(probe, fassung).map((fehler) => ({ blase: /\b[abcd]\d\b/u.exec(fehler)[0], text: `${wann}, scrollY ${probe.stelle}: ${fehler}` })));
    return gefunden.filter(({ blase }, nummer) => gefunden.findIndex((frueher) => frueher.blase === blase) === nummer).map(({ text }) => text);
  });
}

async function blasenUndKoepfe(tab, fassung) {
  const fehler = await blasenBeiIhrenSprechern(tab, fassung, { sprache: "en" });
  const danach = istQuer(fassung) ? { ...fassung, groesse: TABLET_QUER } : fassung;
  if (istQuer(fassung)) {
    await tab.resize(TABLET_QUER);
    fehler.push(...(await blasenBeiIhrenSprechern(tab, danach, { sprache: "en", schritt: WEITERER_LAUF_SCHRITT_PX })));
  }
  await aufDeutsch(tab);
  fehler.push(...(await blasenBeiIhrenSprechern(tab, danach, { sprache: "de", schritt: WEITERER_LAUF_SCHRITT_PX })));
  assert.deepEqual(fehler, [], "Während jemand spricht, ist sein Gesicht nicht zu sehen, eine Blase verdeckt einen Kopf, oder ihre Spitze fehlt oder zeigt nicht zu dem, der spricht");
}

function pruefeWeiter(proben, richtung) {
  assert.ok(proben.every((probe) => probe.weiter !== null), 'Die Geschichte fehlt: auf der Bühne fehlt [data-teil="weiter"]');
  const mitBlase = proben.map((probe, nummer) => (probe.sichtbar.length > 0 ? nummer : -1)).filter((nummer) => nummer >= 0);
  assert.ok(mitBlase.length > 0, "Beim Scrollen ist nie eine Blase zu sehen - die Prüfung misst dann nichts");
  const grenze = richtung > 0 ? mitBlase[0] : mitBlase.at(-1);
  const amAnfang = richtung > 0 ? proben.slice(0, grenze) : proben.slice(grenze + 1);
  const spaeter = richtung > 0 ? proben.slice(grenze) : proben.slice(0, grenze + 1);
  const wort = richtung > 0 ? "Vorwärts" : "Rückwärts";
  assert.ok(amAnfang.some((probe) => probe.weiter), `${wort}: Am Anfang der Geschichte, vor der ersten Blase, ist der Hinweis „weiter“ nie ganz zu sehen`);
  assert.deepEqual(spaeter.filter((probe) => probe.weiter).slice(0, ZEIGEN).map(wo), [], `${wort}: Der Hinweis „weiter“ steht noch, wenn schon eine Blase zu sehen ist`);
}

async function weiterNurAmAnfang(tab, fassung) {
  const vor = geprueft(await lauf(tab, hochformatOptionen(fassung)));
  pruefeWeiter(vor, 1);
  const stelle = vor.find((probe) => sichtbarBei(probe, "a2"));
  assert.ok(stelle, "Beim Scrollen erscheint die Blase a2 nicht");
  pruefeWeiter(geprueft(await lauf(tab, hochformatOptionen(fassung, { rueckwaerts: true, von: stelle.stelle }))), -1);
}

function abschnitt(klassen) {
  if (klassen.oben > TOLERANZ_PX) return "vor";
  if (klassen.unten < klassen.fenster - TOLERANZ_PX) return "nach";
  if (klassen.oben < -TOLERANZ_PX && klassen.unten > klassen.fenster + TOLERANZ_PX) return "in";
  return null;
}

const ERWARTETE_KLASSEN = Object.freeze({
  vor: { an: false, durch: false, zu: false },
  in: { an: true, durch: true, zu: false },
  nach: { an: false, durch: true, zu: true },
});

function pruefeKlassen(proben, richtung) {
  const gesehen = new Set();
  const falsch = [];
  for (const probe of proben) {
    const wo = abschnitt(probe.klassen);
    if (!wo) continue;
    gesehen.add(wo);
    const { an, durch, zu } = probe.klassen;
    const erwartet = ERWARTETE_KLASSEN[wo];
    if (an !== erwartet.an || durch !== erwartet.durch || zu !== erwartet.zu) {
      falsch.push(`scrollY ${probe.stelle} (${wo} der Geschichte, Section oben ${probe.klassen.oben}, unten ${probe.klassen.unten}): fahrt-an ${an}, fahrt-durch ${durch}, fahrt-zu ${zu}`);
    }
  }
  const richtungsWort = richtung > 0 ? "Vorwärts" : "Rückwärts";
  assert.deepEqual(falsch.slice(0, ZEIGEN), [], `${richtungsWort}: Die <html>-Klassen fahrt-an, fahrt-durch und fahrt-zu passen nicht zum Abschnitt (vor: keine, in: an und durch, nach: durch und zu)`);
  return gesehen;
}

async function klassenDerFahrt(tab, fassung) {
  const optionen = { fassung: fassung.name, blasen: [], klassen: true };
  const vorher = await tab.evaluate(`(${klassenMessen})(${JSON.stringify(optionen)})`);
  const gesehen = pruefeKlassen(geprueft(await lauf(tab, optionen)), 1);
  for (const wo of pruefeKlassen(geprueft(await lauf(tab, { ...optionen, rueckwaerts: true })), -1)) gesehen.add(wo);
  const noetig = vorher.oben > TOLERANZ_PX ? ["vor", "in", "nach"] : ["in", "nach"];
  assert.deepEqual(noetig.filter((wo) => !gesehen.has(wo)), [], "Beim Scrollen kommt die Messung nicht in jeden Abschnitt (vor, in und nach der Geschichte)");
}

const ZOOM_ORT = "ort-zimmer";
const WELT_MAL_FENSTER = 2;
const ZOOM_AM_FENSTER = 1.4;
const ZOOM_TOLERANZ = 0.01;
const ZOOM_STELLEN = 3;
const MAL_STELLEN = 2;
const ZOOM_HALTE = Object.freeze([
  { name: "im Senat, während Caesar spricht (c1–c3)", blasen: ["c1", "c2", "c3"], mindestens: 1.15 },
  { name: "im Garten und am Schluss, während d1–d4 stehen", blasen: ["d1", "d2", "d3", "d4"], mindestens: 1.2 },
]);
const HERMES_FENSTER = "hermes-fenster";
const TELEFON_KOCH = "telefon-koch";
const GASTMAHL_KARTE = "gastmahl";

function zoomOptionen(fassung, extra = {}) {
  return { fassung: fassung.name, blasen: blasenTexte("en"), zoom: ZOOM_ORT, ...extra };
}

function zoomBei(probe, start) {
  return probe.zoom.breite / start.zoom.breite;
}

function woZoom(probe, start) {
  return `${wo(probe)}: ${ZOOM_ORT} ${probe.zoom.breite} px breit, ${zoomBei(probe, start).toFixed(ZOOM_STELLEN)}-mal so breit wie am Anfang`;
}

async function weltSoGrossWieInDerVorlage(tab, fassung) {
  const [start] = geprueft(await lauf(tab, zoomOptionen(fassung, { schritt: Number.MAX_SAFE_INTEGER })));
  assert.equal(start.stelle, 0, "Die Messung beginnt nicht am Anfang der Seite");
  const mal = start.zoom.breite / start.zoom.fenster;
  assert.ok(
    mal >= WELT_MAL_FENSTER,
    `Am Anfang der Geschichte ist die Zeichnung des Schlafzimmers (${ZOOM_ORT}) nur ${start.zoom.breite} px breit, ${mal.toFixed(MAL_STELLEN)}-mal das Fenster (${start.zoom.fenster} px). Am Handy ist die Welt wie in der Vorlage mindestens ${WELT_MAL_FENSTER}-mal so breit wie das Fenster, sonst sind Figuren und Orte winzig`,
  );
}

function pruefeZoomAnDenHalten(proben, start, richtung) {
  const wort = richtung > 0 ? "Vorwärts" : "Rückwärts";
  const a1 = proben.filter((probe) => sichtbarBei(probe, "a1")).map((probe) => probe.stelle);
  assert.ok(a1.length > 0, `${wort}: Die Blase a1 ist beim Scrollen nie ganz zu sehen - die Prüfung misst dann nichts`);
  const vorA1 = proben.filter((probe) => probe.stelle < Math.min(...a1));
  assert.ok(vorA1.length > 0, `${wort}: Vor der Blase a1 liegt keine Messstelle - die Prüfung misst dann nichts`);
  const hoechster = vorA1.reduce((bisher, probe) => (zoomBei(probe, start) > zoomBei(bisher, start) ? probe : bisher));
  assert.ok(
    zoomBei(hoechster, start) >= ZOOM_AM_FENSTER,
    `${wort}: Bevor a1 erscheint, fährt die Kamera nicht ans Fenster des Schlafzimmers heran: höchstens ${woZoom(hoechster, start)}, nötig ist ${ZOOM_AM_FENSTER}-mal`,
  );
  for (const halt of ZOOM_HALTE) {
    const dort = proben.filter((probe) => halt.blasen.some((blase) => sichtbarBei(probe, blase)));
    assert.ok(dort.length > 0, `${wort}: ${halt.blasen.join(", ")} sind beim Scrollen nie ganz zu sehen - die Prüfung misst dann nichts`);
    const zuWeit = dort.filter((probe) => zoomBei(probe, start) < halt.mindestens - ZOOM_TOLERANZ);
    assert.deepEqual(
      zuWeit.slice(0, ZEIGEN).map((probe) => woZoom(probe, start)),
      [],
      `${wort}: Die Kamera ist ${halt.name} nicht hineingezoomt, die Welt ist dort nicht mindestens ${halt.mindestens}-mal so breit wie am Anfang`,
    );
  }
}

async function kameraZoomtAnDenHalten(tab, fassung) {
  const vor = geprueft(await lauf(tab, zoomOptionen(fassung)));
  const [start] = vor;
  assert.equal(start.stelle, 0, "Die Messung beginnt nicht am Anfang der Seite");
  pruefeZoomAnDenHalten(vor, start, 1);
  pruefeZoomAnDenHalten(geprueft(await lauf(tab, zoomOptionen(fassung, { rueckwaerts: true }))), start, -1);
}

function pruefeOhneZoom(proben, start, richtung) {
  const gezoomt = proben.filter((probe) => Math.abs(zoomBei(probe, start) - 1) > ZOOM_TOLERANZ);
  assert.deepEqual(
    gezoomt.slice(0, ZEIGEN).map((probe) => woZoom(probe, start)),
    [],
    `${richtung > 0 ? "Vorwärts" : "Rückwärts"}: Am Desktop zoomt die Kamera, die Welt ändert ihre Größe statt nur zu wandern`,
  );
}

async function desktopOhneZoom(tab, fassung) {
  const vor = geprueft(await lauf(tab, zoomOptionen(fassung)));
  const [start] = vor;
  assert.equal(start.stelle, 0, "Die Messung beginnt nicht am Anfang der Seite");
  pruefeOhneZoom(vor, start, 1);
  pruefeOhneZoom(geprueft(await lauf(tab, zoomOptionen(fassung, { rueckwaerts: true }))), start, -1);
}

function schneiden(eins, zwei) {
  return eins.links < zwei.rechts - TOLERANZ_PX && eins.rechts > zwei.links + TOLERANZ_PX && eins.oben < zwei.unten - TOLERANZ_PX && eins.unten > zwei.oben + TOLERANZ_PX;
}

function pruefeFensterNebenDemKoch(proben, richtung) {
  const wort = richtung > 0 ? "Vorwärts" : "Rückwärts";
  const offen = proben.filter(({ zoom: { teile } }) => teile[HERMES_FENSTER].zuSehen);
  assert.ok(offen.length > 0, `${wort}: Das Hermes-Fenster ist beim Scrollen nie zu sehen - die Prüfung misst dann nichts`);
  const verdeckt = offen.filter((probe) => schneiden(probe.zoom.teile[HERMES_FENSTER], probe.zoom.teile[TELEFON_KOCH]));
  const kasten = (box) => `links ${box.links}, oben ${box.oben}, rechts ${box.rechts}, unten ${box.unten}`;
  assert.deepEqual(
    verdeckt.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: Hermes-Fenster ${kasten(probe.zoom.teile[HERMES_FENSTER])}; Telefon des Kochs ${kasten(probe.zoom.teile[TELEFON_KOCH])}`),
    [],
    `${wort}: Solange das Hermes-Fenster in der Taverne offen ist, liegt es über dem Telefon des Kochs`,
  );
}

async function fensterNebenDemKoch(tab, fassung) {
  const optionen = zoomOptionen(fassung, { decktNicht: [HERMES_FENSTER, TELEFON_KOCH] });
  pruefeFensterNebenDemKoch(geprueft(await lauf(tab, optionen)), 1);
  pruefeFensterNebenDemKoch(geprueft(await lauf(tab, { ...optionen, rueckwaerts: true })), -1);
}

function pruefeNebenDenBlasen(proben, richtung, { teil, name }) {
  const wort = richtung > 0 ? "Vorwärts" : "Rückwärts";
  const offen = proben.filter(({ zoom: { teile: gemessen } }) => gemessen[teil].zuSehen);
  assert.ok(offen.length > 0, `${wort}: ${name} ist beim Scrollen nie zu sehen - die Prüfung misst dann nichts`);
  const verdeckte = offen.flatMap((probe) => {
    const darunter = probe.sichtbar.filter((blase) => schneiden(probe.zoom.teile[teil], blase));
    return darunter.map((blase) => `${wo(probe)}: verdeckt Blase ${blase.id}`);
  });
  assert.deepEqual(verdeckte.slice(0, ZEIGEN), [], `${wort}: ${name} hängt über einer Sprechblase, der Satz ist nicht zu lesen`);
}

const KARTE = Object.freeze({ teil: GASTMAHL_KARTE, name: "Die Gastmahl-Karte" });
const FENSTER = Object.freeze({ teil: HERMES_FENSTER, name: "Das Hermes-Fenster" });

async function nebenDenBlasen(tab, optionen, einblendungen) {
  const voll = { ...optionen, decktNicht: einblendungen.map((eintrag) => eintrag.teil) };
  const vor = geprueft(await lauf(tab, voll));
  for (const eintrag of einblendungen) pruefeNebenDenBlasen(vor, 1, eintrag);
  const zurueck = geprueft(await lauf(tab, { ...voll, rueckwaerts: true }));
  for (const eintrag of einblendungen) pruefeNebenDenBlasen(zurueck, -1, eintrag);
}

async function karteNebenDenBlasen(tab, fassung) {
  await nebenDenBlasen(tab, zoomOptionen(fassung), [KARTE]);
}

async function karteUndFensterNebenDenBlasen(tab, fassung) {
  const blasen = blasenTexte("en").filter((blase) => blase.id !== SCHLUSS);
  await nebenDenBlasen(tab, zoomOptionen(fassung, { blasen }), [KARTE, FENSTER]);
}

const FERNE_STADT = Object.freeze(["ferne", "nahe"]);
const RASTER = 20;
const HINTERGRUND_SCHRITT_PX = 80;
const BILDER_BIS_DIE_KAMERA_STEHT = 18;
const STADT_MINDESTENS = 0.01;
const GESTIRN_FREI = 0.5;
const STERNE_MINDESTENS = 5;
const STADT_ORTE = Object.freeze(ORTE.filter((ort) => ort.teil === "ort-garten"));
const RAEUME = Object.freeze(ORTE.filter((ort) => ort.teil !== "ort-garten"));
const UNTERWEGS_IN_ROM = "weg:rom";
const INSCHRIFT_IM_SENAT = "SENATVS · POPVLVSQVE · ROMANVS";
const ZEIGEN_JE_RAUM = 2;
const DACH_SCHRITT_PX = 160;
const DACH_HIMMEL_MINDESTENS = 0.25;

function hintergrundOptionen(fassung, misst, extra = {}) {
  const aufDemWeg = (fassung.name === "handy" ? ["tag.rom", "tag.satz3"] : ["tag.rom"]).map((schluessel) => ({ id: UNTERWEGS_IN_ROM, texte: [wert(schluessel, "en").join(" ")] }));
  const blasen = [...blasenTexte("en"), ...ortsnamen(fassung), ...aufDemWeg];
  return { fassung: fassung.name, blasen, hintergrund: { ferneStadt: FERNE_STADT, raster: RASTER, inschrift: INSCHRIFT_IM_SENAT, misst }, schritt: HINTERGRUND_SCHRITT_PX, bilder: BILDER_BIS_DIE_KAMERA_STEHT, ...extra };
}

function amOrt(proben, ort, wort) {
  const dort = proben.filter((probe) => steht(probe, ort));
  assert.ok(dort.length > 0, `${wort}: Der Ortsname „${wert(ort.schluessel, "en").join(" ")}“ steht beim Scrollen nie ganz sichtbar auf der Bühne`);
  return dort;
}

function amHimmelZuSehen(gestirn) {
  return gestirn.an && gestirn.ganz && gestirn.frei >= GESTIRN_FREI;
}

function woGestirn(probe, name) {
  const { an, ganz, frei, links, oben, rechts, unten } = probe.hintergrund[name];
  const lage = `links ${Math.round(links)}, oben ${Math.round(oben)}, rechts ${Math.round(rechts)}, unten ${Math.round(unten)} px`;
  return `${wo(probe)}: ${an ? lage : "ausgeblendet"}, ${ganz ? "ganz" : "nicht ganz"} im Fenster, ${Math.round(frei * PROZENT)} % unverdeckt`;
}

function aufDenWegen(proben, wort) {
  return RAEUME.map((raum, nummer) => {
    const naechster = ORTE[nummer + 1];
    const ab = Math.max(...amOrt(proben, raum, wort).map((probe) => probe.stelle));
    const bis = Math.min(...amOrt(proben, naechster, wort).map((probe) => probe.stelle));
    const weg = `Auf dem Weg von ${raum.name} nach ${naechster.name}`;
    const dort = proben.filter((probe) => probe.stelle > ab && probe.stelle < bis && sichtbarBei(probe, UNTERWEGS_IN_ROM));
    assert.ok(dort.length > 0, `${wort}: ${weg} steht nie „${wert("tag.rom", "en").join(" ")}“ - die Prüfung misst dann nichts`);
    return { weg, dort };
  });
}

function pruefeSonneAmTag(proben, wort) {
  for (const { weg, dort } of aufDenWegen(proben, wort)) {
    const beste = dort.reduce((bisher, probe) => (probe.hintergrund.sonne.frei > bisher.hintergrund.sonne.frei ? probe : bisher));
    assert.ok(
      dort.some((probe) => amHimmelZuSehen(probe.hintergrund.sonne)),
      `${wort}: ${weg} ist es Tag, aber die Sonne ist an keiner Stelle ganz im Fenster und frei zu sehen (${woGestirn(beste, "sonne")})`,
    );
  }
  const hinterDemSchild = proben.filter(({ hintergrund: { sonne, uhr } }) => sonne.an && uhr.an && schneiden(sonne, uhr));
  assert.deepEqual(
    hinterDemSchild.slice(0, ZEIGEN).map((probe) => `${woGestirn(probe, "sonne")}; Uhr bis ${Math.round(probe.hintergrund.uhr.unten)} px`),
    [],
    `${wort}: Die Sonne steht hinter dem Schild mit Uhrzeit und Ortsname oder Satz`,
  );
}

function pruefeMondInDerNacht(proben, wort) {
  const nachts = proben.filter((probe) => sichtbarBei(probe, SCHLUSS));
  assert.ok(nachts.length > 0, `${wort}: Der Schlusssatz der Geschichte steht beim Scrollen nie ganz sichtbar auf der Bühne`);
  const ohneMond = nachts.filter((probe) => !amHimmelZuSehen(probe.hintergrund.mond));
  assert.deepEqual(ohneMond.slice(0, ZEIGEN).map((probe) => woGestirn(probe, "mond")), [], `${wort}: Am Schluss ist es Nacht, aber der Mond steht nicht ganz im Fenster frei am Himmel`);
  const ohneSterne = nachts.filter((probe) => probe.hintergrund.sterne < STERNE_MINDESTENS);
  assert.deepEqual(ohneSterne.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: ${probe.hintergrund.sterne} Sterne`), [], `${wort}: Am Schluss ist es Nacht, aber es sind keine ${STERNE_MINDESTENS} Sterne zu sehen`);
  const nochSonne = nachts.filter((probe) => probe.hintergrund.sonne.an);
  assert.deepEqual(nochSonne.slice(0, ZEIGEN).map((probe) => woGestirn(probe, "sonne")), [], `${wort}: Am Schluss ist es Nacht, aber die Sonne ist nicht untergegangen`);
}

function imGespraechIn(proben, raum, wort) {
  const dort = proben.filter((probe) => raum.blasen.some((blase) => sichtbarBei(probe, blase)));
  assert.ok(dort.length > 0, `${wort}: Am Ort ${raum.name} ist beim Scrollen nie eine Blase zu sehen - die Prüfung misst dann nichts`);
  return dort;
}

function pruefeRaeumeOhneHimmel(proben, wort) {
  const offeneIn = (raum) => imGespraechIn(proben, raum, wort).filter((probe) => probe.hintergrund.obenOffen.length > 0);
  const beschreibe = (raum, probe) => {
    const { obenOffen } = probe.hintergrund;
    const [{ links, oben }] = obenOffen;
    const draussen = [...new Set(obenOffen.map(({ was }) => was))].join(", ");
    return `${raum.name}, ${wo(probe)}: ${draussen} an ${obenOffen.length} Messpunkten, z. B. ${Math.round(links)} px von links, ${Math.round(oben)} px von oben`;
  };
  assert.deepEqual(
    RAEUME.flatMap((raum) => {
      const offen = offeneIn(raum).slice(0, ZEIGEN_JE_RAUM);
      return offen.map((probe) => beschreibe(raum, probe));
    }),
    [],
    `${wort}: Der Raum reicht nicht bis zum oberen Bildrand. Während dort gesprochen wird, ist im oberen Drittel des Fensters draußen zu sehen statt Wand oder Dach`,
  );
}

function pruefeInschriftGanzZuLesen(proben, wort) {
  const senat = RAEUME.find((raum) => raum.teil === "ort-senat");
  const dort = imGespraechIn(proben, senat, wort);
  assert.ok(dort.every((probe) => probe.hintergrund.inschrift), `${wort}: Im Senat fehlt die Inschrift „${INSCHRIFT_IM_SENAT}“`);
  const ganz = ({ hintergrund: { inschrift, uhr } }) => {
    const imFenster = inschrift.links >= -TOLERANZ_PX && inschrift.rechts <= inschrift.fenster + TOLERANZ_PX && inschrift.oben >= -TOLERANZ_PX;
    return imFenster && !(uhr.an && schneiden(inschrift, uhr));
  };
  const [{ hintergrund: { inschrift: { fenster: breite } } }] = dort;
  const lagen = dort.map(({ hintergrund: { inschrift } }) => `von ${Math.round(inschrift.links)} bis ${Math.round(inschrift.rechts)} px`);
  const verschiedene = [...new Set(lagen)];
  const beispiele = verschiedene.slice(0, ZEIGEN).join("; ");
  assert.ok(
    dort.some(ganz),
    `${wort}: Die Inschrift „${INSCHRIFT_IM_SENAT}“ ist im Senat nie ganz zu lesen, das Fenster schneidet sie ab oder das Schild der Uhr verdeckt sie: ${beispiele} bei ${breite} px Breite`,
  );
}

async function raeumeSonneUndMond(tab, fassung) {
  const pruefe = (proben, wort) => {
    pruefeRaeumeOhneHimmel(proben, wort);
    pruefeInschriftGanzZuLesen(proben, wort);
    pruefeSonneAmTag(proben, wort);
    pruefeMondInDerNacht(proben, wort);
  };
  pruefe(geprueft(await lauf(tab, hintergrundOptionen(fassung, "himmel"))), "Vorwärts");
  pruefe(geprueft(await lauf(tab, hintergrundOptionen(fassung, "himmel", { rueckwaerts: true }))), "Rückwärts");
}

async function himmelUeberDemDachAmDesktop(tab, fassung) {
  const zu = [];
  for (const groesse of [fassung.groesse, TABLET_QUER]) {
    await tab.resize(groesse);
    const proben = geprueft(await lauf(tab, hintergrundOptionen(fassung, "oben", { schritt: DACH_SCHRITT_PX })));
    for (const raum of RAEUME) {
      const obersteReihe = ({ hintergrund: { obenOffen } }) => obenOffen.filter(({ reihe }) => reihe === 0).length / RASTER;
      const dort = imGespraechIn(proben, raum, `${groesse.width}×${groesse.height}`);
      zu.push(...dort.filter((probe) => obersteReihe(probe) < DACH_HIMMEL_MINDESTENS).map((probe) => `${groesse.width}×${groesse.height}, ${raum.name}, ${wo(probe)}: Himmel auf ${Math.round(obersteReihe(probe) * PROZENT)} % der Breite`));
    }
  }
  assert.deepEqual(zu.slice(0, ZEIGEN), [], "Am Desktop endet jeder Raum an seinem Dach, darüber ist Himmel. Hier reicht die Wand bis an den oberen Fensterrand");
}

async function ferneStadtUeberDenDaechern(tab, fassung) {
  const proben = geprueft(await lauf(tab, hintergrundOptionen(fassung, "stadt")));
  const anteil = (probe) => probe.hintergrund.stadt;
  const beste = STADT_ORTE.map((ort) => ({ ort, bester: Math.max(...amOrt(proben, ort, "Vorwärts").map(anteil)) }));
  assert.deepEqual(
    beste.filter(({ bester }) => bester < STADT_MINDESTENS).map(({ ort, bester }) => `${ort.name}: höchstens ${(bester * PROZENT).toFixed(1)} % der oberen Fensterhälfte`),
    [],
    `An diesen Orten schaut keine ferne Stadt über die Dächer, sie füllt nie ${STADT_MINDESTENS * PROZENT} % der oberen Fensterhälfte`,
  );
}

async function bodenBisZumRand(tab, fassung) {
  const proben = geprueft(await lauf(tab, hintergrundOptionen(fassung, "boden")));
  const imGespraech = proben.filter((probe) => probe.sichtbar.some((blase) => BLASEN.includes(blase.id)));
  assert.ok(imGespraech.length > 0, "Beim Scrollen ist nie eine Blase zu sehen - die Prüfung misst dann nichts");
  const ohneRand = imGespraech.filter((probe) => probe.hintergrund.boden === null);
  assert.deepEqual(ohneRand.slice(0, ZEIGEN).map(wo), [], "Die Bühne hat unter der Fensterkante keinen Rand, in dem das Bild weitergeht");
  const offen = imGespraech.filter((probe) => probe.hintergrund.boden.length > 0);
  const luecken = ({ hintergrund: { boden } }) => boden.slice(0, ZEIGEN).join("; ");
  assert.deepEqual(
    offen.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: ${luecken(probe)}`),
    [],
    "Unter dem Boden ist Himmel zu sehen. Safari auf dem iPhone zeigt diesen Rand hinter seiner Adressleiste",
  );
}

const ORT_MAL_FENSTER_HOCHKANT = 1.15;
const TABLET_HOCHKANT = Object.freeze({ width: 768, height: 1024 });
const TABLET_QUER = Object.freeze({ width: 1024, height: 768 });
const DREH_SCHRITTE = 8;
const DREH_STELLEN = Object.freeze([...Array(DREH_SCHRITTE + 1).keys()].map((nummer) => nummer / DREH_SCHRITTE));
const DREH_TEILE = Object.freeze([...ORTE.map((ort) => ort.teil), "sonne", "mond", "uhr", "fluegel", HERMES_FENSTER, GASTMAHL_KARTE, ...TELEFONE]);

async function hochkantGroesserAlsQuer(tab, fassung) {
  const proben = geprueft(await lauf(tab, zoomOptionen(fassung)));
  const erzaehlt = proben.filter((probe) => probe.sichtbar.length > 0);
  assert.ok(erzaehlt.length > 0, "Beim Scrollen ist nie ein Satz der Geschichte zu sehen - die Prüfung misst dann nichts");
  const mal = (probe) => probe.zoom.breite / probe.zoom.fenster;
  const zuKlein = erzaehlt.filter((probe) => mal(probe) < ORT_MAL_FENSTER_HOCHKANT);
  assert.deepEqual(
    zuKlein.slice(0, ZEIGEN).map((probe) => `${wo(probe)}: ein Ort ist ${probe.zoom.breite} px breit, ${mal(probe).toFixed(MAL_STELLEN)}-mal das Fenster (${probe.zoom.fenster} px)`),
    [],
    `Im hochkant stehenden Fenster zeigt die Desktop-Fassung den Ausschnitt des Querformats: Der ganze Ort steht klein am unteren Rand. Wie in der Vorlage ist er dort mindestens ${ORT_MAL_FENSTER_HOCHKANT}-mal so breit wie das Fenster, und die Kamera zeigt den Teil, in dem gerade etwas geschieht`,
  );
}

async function lagenDerTeile({ fassung, stellen, teile: gesucht, ruheMs, fristMs }, messeDazu = () => ({})) {
  const section = document.querySelector(`[data-geschichte="${fassung}"]`);
  const warte = () => new Promise((fertig) => setTimeout(fertig, ruheMs));
  const messe = () =>
    gesucht.map((name) => {
      const el = section.querySelector(`[data-teil="${name}"]`);
      if (!el) return { name, fehlt: true };
      const box = el.getBoundingClientRect();
      return { name, sichtbar: el.checkVisibility({ opacityProperty: true, visibilityProperty: true }), lage: [box.left, box.top, box.width, box.height].map(Math.round) };
    });
  const bisAllesSteht = async () => {
    const ende = performance.now() + fristMs;
    let vorher = null;
    let jetzt = messe();
    while (JSON.stringify(vorher) !== JSON.stringify(jetzt) && performance.now() < ende) {
      await warte();
      vorher = jetzt;
      jetzt = messe();
    }
    return jetzt;
  };
  const gemessen = [];
  for (const anteil of stellen) {
    const box = section.getBoundingClientRect();
    const teil = (name) => section.querySelector(`[data-teil="${name}"]`);
    scrollTo({ top: box.top + scrollY + teil("vorn").offsetTop + anteil * (box.height - teil("buehne").offsetHeight), behavior: "instant" });
    gemessen.push({ anteil, teile: await bisAllesSteht(), ...messeDazu(section) });
  }
  return gemessen;
}

function andereLage(gedreht, frisch) {
  return gedreht.flatMap(({ anteil, teile: jetzt }, nummer) =>
    jetzt.flatMap((teil, stelle) => {
      const soll = frisch[nummer].teile[stelle];
      const gleich = teil.sichtbar === soll.sichtbar && (!teil.sichtbar || teil.lage.every((mass, seite) => Math.abs(mass - soll.lage[seite]) <= TOLERANZ_PX));
      const zeige = ({ sichtbar, lage }) => (sichtbar ? `links ${lage[0]}, oben ${lage[1]}, ${lage[2]}×${lage[3]} px` : "nicht zu sehen");
      return gleich ? [] : [`nach ${Math.round(anteil * PROZENT)} % der Geschichte, ${teil.name}: gedreht ${zeige(teil)}; frisch geladen ${zeige(soll)}`];
    }),
  );
}

async function drehenOhneNeuladen(tab, fassung) {
  const optionen = { fassung: fassung.name, stellen: DREH_STELLEN, teile: DREH_TEILE, ruheMs: RUHE_MS, fristMs: DEADLINE_MS };
  const messen = async () => {
    const lagen = await tab.evaluate(`(${lagenDerTeile})(${JSON.stringify(optionen)})`);
    const [{ teile: amAnfang }] = lagen;
    const fehlen = amAnfang.filter((teil) => teil.fehlt).map((teil) => teil.name);
    assert.deepEqual(fehlen, [], "Diese Teile fehlen auf der Bühne");
    return lagen;
  };
  const ortMalFenster = ([{ teile: amAnfang }], { width }) => {
    const [, , breite] = amAnfang.find((teil) => teil.name === ZOOM_ORT).lage;
    return breite / width;
  };

  const hochkant = await messen();
  const ladungen = tab.loads();
  await tab.resize(TABLET_QUER);
  const querGedreht = await messen();
  await tab.resize(TABLET_HOCHKANT);
  const zurueckgedreht = await messen();
  assert.equal(tab.loads(), ladungen, "Beim Drehen lädt die Seite neu");

  await tab.resize(TABLET_QUER);
  await oeffne(tab);
  const querFrisch = await messen();
  assert.deepEqual(andereLage(querGedreht, querFrisch).slice(0, ZEIGEN), [], "Von hochkant auf quer gedreht steht das Bild anders da als in einer Seite, die gleich quer geladen wurde");
  assert.deepEqual(andereLage(zurueckgedreht, hochkant).slice(0, ZEIGEN), [], "Quer und wieder zurück auf hochkant gedreht steht das Bild anders da als vorher");
  const [malHochkant, malQuer] = [ortMalFenster(hochkant, TABLET_HOCHKANT), ortMalFenster(querGedreht, TABLET_QUER)];
  assert.ok(
    malHochkant >= ORT_MAL_FENSTER_HOCHKANT && Math.abs(malQuer - 1) <= ZOOM_TOLERANZ,
    `Beim Drehen wechselt der Ausschnitt nicht: Hochkant ist ein Ort ${malHochkant.toFixed(MAL_STELLEN)}-mal so breit wie das Fenster (nötig mindestens ${ORT_MAL_FENSTER_HOCHKANT}), quer ${malQuer.toFixed(MAL_STELLEN)}-mal (nötig 1, der ganze Ort)`,
  );
}

const AM_ANFANG = 0;
const LOSGESCROLLT = 0.0105;
const SCHLUSS_AB = 0.966;
const SCHLUSS_MITTE = 0.979;
const SCHLUSS_ENDE = 0.999;
const HALTESTELLEN_SCHLUSS = Object.freeze([SCHLUSS_AB, SCHLUSS_MITTE, SCHLUSS_ENDE]);
const UNTERWEGS = Object.freeze({
  morgen: 0.062, schlafzimmer: 0.08, satz1: 0.163, nachSatz1: 0.21, ersterWeg: 0.27, satz2: 0.36, satz3: 0.509, zweiterWeg: 0.55, senat: 0.6, satz4: 0.69, dritterWeg: 0.78, garten: 0.87,
});
const HALTESTELLEN = Object.freeze([AM_ANFANG, LOSGESCROLLT, ...Object.values(UNTERWEGS), ...HALTESTELLEN_SCHLUSS]);
const SAETZE = Object.freeze(["tag.satz1", "tag.satz2", "tag.satz3", "tag.satz4"]);
const ORTSNAMEN = Object.freeze(["tag.ortMorgen", "tag.ortZimmer", "tag.rom", "tag.taverne", "tag.ortSenat", "tag.ortGarten"]);
const AM_HANDY_IMMER_VOM_SATZ_ERSETZT = "tag.taverne";
const UHRZEIT = "uhrzeit";
const SCROLLEN = "tag.scrollen";
const NAME_IM_TITEL = "Julius Caesar";
const KONTRAST_GROSS = 3;
const GROSS_AB_PX = 24;
const ROT_MAL = 2;
const KLEINSTE_SCHRIFT_PX = 12;
const HALTESTELLEN_TABLET_QUER = Object.freeze([AM_ANFANG, UNTERWEGS.satz1, UNTERWEGS.satz2, UNTERWEGS.satz4, UNTERWEGS.garten, ...HALTESTELLEN_SCHLUSS]);
const BUCHSTABEN_BAND = Object.freeze({ oben: 0.15, unten: 0.85, obereMitte: 0.35, untereMitte: 0.65 });
const GARTEN_KOEPFE = Object.freeze(["figur-kleopatra", "figur-caesar"]);
const ANRUF_TELEFONE = 2;

function buchstabenIn(el, band) {
  const lauf = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const bereich = document.createRange();
  const buchstaben = [];
  while (lauf.nextNode()) {
    const knoten = lauf.currentNode;
    for (let stelle = 0; stelle < knoten.length; stelle += 1) {
      if (/\s/u.test(knoten.data[stelle])) continue;
      bereich.setStart(knoten, stelle);
      bereich.setEnd(knoten, stelle + 1);
      const box = bereich.getBoundingClientRect();
      const hoehe = (anteil) => box.top + box.height * anteil;
      buchstaben.push({ el: knoten.parentElement, links: box.left, rechts: box.right, oben: hoehe(band.oben), unten: hoehe(band.unten), mitten: [band.obereMitte, band.untereMitte].map(hoehe) });
    }
  }
  return buchstaben;
}

function farbleser() {
  const VOLL = 255;
  const HEX = 16;
  const stift = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const kanaeleVon = (farbe) => {
    stift.clearRect(0, 0, 1, 1);
    stift.fillStyle = farbe;
    stift.fillRect(0, 0, 1, 1);
    const punkt = stift.getImageData(0, 0, 1, 1);
    return [...punkt.data];
  };
  const hexZiffern = (kanal) => (HEX * HEX + Math.round(kanal)).toString(HEX).slice(1);
  const alsHex = (kanaele) => `#${kanaele.map(hexZiffern).join("")}`;
  const deckungVon = ([, , , deckung]) => deckung / VOLL;
  return { kanaeleVon, alsHex, deckungVon };
}

function hintergruende(section, mess) {
  const HALB = 0.5;
  const { wirksam, malt } = mess.malerei();
  const { kanaeleVon, alsHex, deckungVon } = mess.farbleser();
  const deckend = (farben) => {
    const gemalt = farben.filter((farbe) => farbe !== "none").map(kanaeleVon);
    return gemalt.filter((kanaele) => deckungVon(kanaele) >= HALB).map(([rot, gruen, blau]) => alsHex([rot, gruen, blau]));
  };
  const farbenVon = (el) => {
    const stil = getComputedStyle(el);
    if (el instanceof HTMLElement) {
      const verlauf = deckend(stil.backgroundImage.match(/(?:rgba?|color|oklch|oklab)\([^)]*\)/gu) ?? []);
      return verlauf.length > 0 ? verlauf : deckend([stil.backgroundColor]);
    }
    const flaeche = stil.fill === "none" ? stil.stroke : stil.fill;
    const muster = /^url\("?#([^")]+)"?\)/u.exec(flaeche)?.[1];
    if (!muster) return deckend([flaeche]);
    const formen = [...(document.getElementById(muster)?.querySelectorAll("*") ?? [])];
    return deckend(formen.map((form) => getComputedStyle(form)[form.matches("stop") ? "stopColor" : "fill"]));
  };
  const zaehlt = (el) => !(el instanceof HTMLImageElement) && !el.closest('[data-teil="sterne"], [data-teil="mond"]') && malt(el) * wirksam(el) >= HALB;
  const dahinter = (zeichen, oben) => {
    const stapel = document.elementsFromPoint((zeichen.links + zeichen.rechts) * HALB, oben);
    return stapel.slice(Math.max(0, stapel.indexOf(zeichen.el))).find((el) => section.contains(el) && zaehlt(el) && farbenVon(el).length > 0) ?? null;
  };
  return { farbenVon, dahinter };
}

function lesbarkeitMessen(section, optionen, mess) {
  const { texte, band, koepfe, mindestDeckkraft, toleranz } = optionen;
  const { wirksam, mitTreffernTrotzKlickSperre } = mess.malerei();
  const { kanaeleVon, alsHex } = mess.farbleser();
  const { farbenVon, dahinter } = mess.hintergruende(section, mess);
  const teil = (name) => section.querySelector(`[data-teil="${name}"]`);
  const vorn = teil("vorn");
  const kasten = (el) => {
    const box = el.getBoundingClientRect();
    return { links: box.left, oben: box.top, rechts: box.right, unten: box.bottom };
  };
  const zuSehen = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && wirksam(el) >= mindestDeckkraft && el.getBoundingClientRect().width > 1;
  const wennZuSehen = (name) => (zuSehen(teil(name)) ? kasten(teil(name)) : null);
  const imFenster = (box) => box.links >= -toleranz && box.oben >= -toleranz && box.rechts <= innerWidth + toleranz && box.unten <= innerHeight + toleranz;

  const farbpaare = (buchstaben) => {
    const paare = buchstaben.flatMap((zeichen) => {
      const stil = getComputedStyle(zeichen.el);
      const [rot, gruen, blau, deckung] = kanaeleVon(stil.color);
      const schrift = alsHex([rot, gruen, blau, deckung * wirksam(zeichen.el)]);
      return zeichen.mitten.flatMap((oben) => {
        const hinten = dahinter(zeichen, oben);
        const auf = hinten?.closest("[data-teil]")?.dataset.teil;
        return (hinten ? farbenVon(hinten) : []).map((grund) => ({ schrift, grund, groesse: parseFloat(stil.fontSize), auf }));
      });
    });
    return [...new Map(paare.map((paar) => [JSON.stringify(paar), paar])).values()];
  };

  const papierUnter = (zeichen) => {
    const papier = dahinter(zeichen, zeichen.mitten[0]);
    return papier && papier !== vorn && vorn.contains(papier) ? kasten(papier) : null;
  };

  const messeText = ({ id, text }) => {
    const kandidaten = text ? [...vorn.querySelectorAll("*")].filter((el) => el.textContent.replace(/\s+/gu, " ").trim() === text) : [teil(id)];
    const el = kandidaten.findLast(zuSehen);
    const buchstaben = el ? mess.buchstabenIn(el, band) : [];
    if (buchstaben.length === 0) return null;
    return {
      id,
      ganz: buchstaben.every(imFenster),
      imSchild: teil("uhr").contains(el),
      farbe: kanaeleVon(getComputedStyle(el).color),
      box: kasten(el),
      papier: papierUnter(buchstaben[0]),
      farbpaare: farbpaare(buchstaben),
    };
  };

  const messeSchluss = () => {
    const buchstaben = zuSehen(teil("schluss")) ? mess.buchstabenIn(teil("schluss"), band) : [];
    if (buchstaben.length === 0) return null;
    const { fluegel } = mess.boteMessen([section], { telefone: [], mindestDeckkraft }, mess);
    const imWeg = { gastmahl: wennZuSehen("gastmahl"), mond: wennZuSehen("mond"), fluegel: fluegel.sichtbar ? fluegel : null };
    return {
      buchstaben: buchstaben.map(({ links, rechts, oben, unten }) => ({ links, rechts, oben, unten })),
      draussen: buchstaben.filter((zeichen) => !imFenster(zeichen)).length,
      koepfe: koepfe.map((name) => ({ name, box: kasten(teil("ort-garten").querySelector(`[data-teil="${name}"]`)) })),
      imWeg: Object.entries(imWeg).flatMap(([name, box]) => (box ? [{ name, box }] : [])),
      farbpaare: farbpaare(buchstaben),
    };
  };

  return mitTreffernTrotzKlickSperre(() => ({
    texte: texte.map(messeText).filter(Boolean),
    schluss: messeSchluss(),
    schild: wennZuSehen("uhr"),
    karte: wennZuSehen("gastmahl"),
    sonne: wennZuSehen("sonne"),
  }));
}

async function anDenHaltestellen(tab, fassung, { sprache, stellen }) {
  const texte = [...ORTSNAMEN, ...SAETZE, SCROLLEN].map((schluessel) => ({ id: schluessel, text: wert(schluessel, sprache).join(" ") }));
  const optionen = { fassung: fassung.name, stellen, teile: DREH_TEILE, ruheMs: RUHE_MS, fristMs: DEADLINE_MS };
  const messung = {
    texte: [{ id: UHRZEIT }, { id: NAME_IM_TITEL, text: NAME_IM_TITEL }, ...texte],
    band: BUCHSTABEN_BAND,
    koepfe: GARTEN_KOEPFE,
    mindestDeckkraft: 0.9,
    toleranz: TOLERANZ_PX,
  };
  const mess = `{ malerei: ${malerei}, farbleser: ${farbleser}, hintergruende: ${hintergruende}, buchstabenIn: ${buchstabenIn}, boteMessen: ${boteMessen}, flyingWing: ${flyingWing}, eigenerFluegel: ${eigenerFluegel} }`;
  return tab.evaluate(`(${lagenDerTeile})(${JSON.stringify(optionen)}, (section) => (${lesbarkeitMessen})(section, ${JSON.stringify(messung)}, ${mess}))`);
}

function schlechtLesbar(name, farbpaare) {
  if (farbpaare.length === 0) return [`${name}: dahinter ist nichts Gemaltes zu finden, der Kontrast ist nicht zu messen`];
  const gemessen = farbpaare.map(({ schrift, grund, groesse, auf }) => ({
    kontrast: contrastOf({ backdrop: [], background: grund, color: schrift }), noetig: groesse >= GROSS_AB_PX ? KONTRAST_GROSS : AA_NORMAL_TEXT, groesse, auf: `${auf} ${grund}`,
  }));
  const zuSchwach = gemessen.filter(({ kontrast, noetig }) => kontrast < noetig).sort((eins, zwei) => eins.kontrast - zwei.kontrast);
  return zuSchwach.slice(0, 1).map(({ kontrast, noetig, groesse, auf }) => `${name} hat nur ${kontrast.toFixed(MAL_STELLEN)}:1 Kontrast auf ${auf}, nötig ${noetig}:1 bei ${groesse} px Schrift`);
}

function jeHaltestelle(halte, pruefe) {
  return halte.flatMap((halt) => pruefe(halt).map((fehler) => `nach ${(halt.anteil * PROZENT).toFixed(1)} % der Geschichte: ${fehler}`));
}

function fehlerImKontrast(halte, fassung) {
  const erwartet = [UHRZEIT, ...ORTSNAMEN.filter((name) => fassung.name !== "handy" || name !== AM_HANDY_IMMER_VOM_SATZ_ERSETZT), ...SAETZE];
  const gesehen = new Set(halte.flatMap((halt) => halt.texte.filter((text) => text.ganz).map((text) => text.id)));
  return [
    ...erwartet.filter((id) => !gesehen.has(id)).map((id) => `${id} steht an keiner Haltestelle ganz und deckend im Fenster`),
    ...jeHaltestelle(halte, (halt) => halt.texte.filter((text) => erwartet.includes(text.id)).flatMap((text) => schlechtLesbar(text.id, text.farbpaare))),
  ];
}

function fehlerAmSchlusssatz(halte) {
  if (!halte.some((halt) => halt.schluss)) return ["Der Schlusssatz steht an keiner Haltestelle da"];
  return jeHaltestelle(halte.filter((halt) => halt.schluss), ({ schluss }) => {
    const hindernisse = [...schluss.koepfe.map(({ name, box }) => ({ name: `Kopf von ${name}`, box: kopfKasten(box) })), ...schluss.imWeg];
    const getroffen = hindernisse.filter(({ box }) => schluss.buchstaben.some((zeichen) => schneiden(zeichen, box)));
    return [
      ...schlechtLesbar("Der Schlusssatz", schluss.farbpaare),
      ...(schluss.draussen > 0 ? [`${schluss.draussen} Buchstaben des Schlusssatzes liegen außerhalb des Fensters`] : []),
      ...getroffen.map(({ name }) => `Der Schlusssatz überschneidet sich mit: ${name}`),
    ];
  });
}

function fehlerAmSatz(halte, fassung) {
  const amHandy = (satz, halt) => {
    const daneben = halt.texte.filter((text) => ORTSNAMEN.includes(text.id));
    return [...(satz.imSchild ? [] : [`${satz.id} steht nicht im Schild der Uhr`]), ...daneben.map((ort) => `neben ${satz.id} steht noch der Ortsname ${ort.id}`)];
  };
  const amDesktop = (satz, { schild, karte }) => {
    if (satz.imSchild || !satz.papier) return [`${satz.id} steht nicht auf einem eigenen Papierstreifen`];
    const nachbarn = [["das Schild der Uhr", schild], ["die Gastmahl-Karte", karte]];
    return nachbarn.filter(([, box]) => box && schneiden(satz.papier, box)).map(([name]) => `der Papierstreifen mit ${satz.id} überschneidet ${name}`);
  };
  return jeHaltestelle(halte, (halt) => halt.texte.filter((text) => SAETZE.includes(text.id)).flatMap((satz) => (fassung.name === "handy" ? amHandy : amDesktop)(satz, halt)));
}

function fehlerAnDerSchriftgroesse(halte) {
  const kleineTexte = [...ORTSNAMEN, SCROLLEN];
  return jeHaltestelle(halte, ({ texte }) =>
    texte.filter(({ id }) => kleineTexte.includes(id)).flatMap(({ id, farbpaare }) => {
      const groesse = Math.min(...farbpaare.map((paar) => paar.groesse));
      return groesse < KLEINSTE_SCHRIFT_PX ? [`${id} ist nur ${groesse.toFixed(1)} px groß, nötig sind ${KLEINSTE_SCHRIFT_PX} px`] : [];
    }),
  );
}

function fehlerAnDerSonne(halte, fassung) {
  if (fassung.name !== "handy") return [];
  return jeHaltestelle(halte, ({ sonne, schild }) => (sonne && schild && schneiden(sonne, schild) ? ["Die Sonne steht hinter dem Schild der Uhr"] : []));
}

function fehlerAmTitel(halte, fassung) {
  const zeige = (stelle, id) => halte.find((halt) => halt.anteil === stelle).texte.find((text) => text.id === id && text.ganz);
  const name = zeige(AM_ANFANG, NAME_IM_TITEL);
  if (!name) return [`„${NAME_IM_TITEL}“ steht am Anfang nicht ganz im Fenster`];
  const [rot, gruen, blau] = name.farbe;
  const farbe = rot >= ROT_MAL * Math.max(gruen, blau) && rot > 0 ? [] : [`„${NAME_IM_TITEL}“ ist nicht rot, sondern rgb(${[rot, gruen, blau].join(",")})`];
  if (fassung.name === "handy") return farbe;
  const scrollen = zeige(AM_ANFANG, SCROLLEN);
  const unterDemTitel = scrollen && scrollen.box.oben >= name.box.unten - TOLERANZ_PX;
  return [
    ...farbe,
    ...(unterDemTitel ? [] : ["Unter dem Titel steht am Anfang kein Hinweis „Scrollen“"]),
    ...(zeige(LOSGESCROLLT, SCROLLEN) ? ["„Scrollen“ steht nach dem Losscrollen immer noch da"] : []),
  ];
}

async function lesbarUndFrei(tab, fassung) {
  const fehler = [];
  const merke = (wo, liste) => fehler.push(...liste.map((eintrag) => `${wo}: ${eintrag}`));
  for (const sprache of ["en", "de"]) {
    if (sprache === "de") await aufDeutsch(tab);
    const halte = await anDenHaltestellen(tab, fassung, { sprache, stellen: HALTESTELLEN });
    for (const suche of [fehlerAmTitel, fehlerImKontrast, fehlerAnDerSchriftgroesse, fehlerAmSatz, fehlerAnDerSonne, fehlerAmSchlusssatz]) merke(sprache, suche(halte, fassung));
    if (fassung.name === "desktop" && !fassung.hoch) {
      await tab.resize(TABLET_QUER);
      const amTablet = await anDenHaltestellen(tab, fassung, { sprache, stellen: HALTESTELLEN_TABLET_QUER });
      for (const suche of [fehlerAnDerSchriftgroesse, fehlerAmSatz, fehlerAmSchlusssatz]) merke(`${sprache}, ${TABLET_QUER.width}×${TABLET_QUER.height}`, suche(amTablet, fassung));
      await tab.resize(fassung.groesse);
    }
  }
  assert.deepEqual(fehler, [], "Titel, Uhr, Ortsname, Satz oder Schlusssatz der Geschichte sind schlecht zu lesen oder stehen falsch");
}

function sperrbilderMessen({ fassung, datum, band }, { buchstabenIn: buchstabenVon }) {
  const section = document.querySelector(`[data-geschichte="${fassung}"]`);
  const text = (el) => el.textContent.replace(/\s+/gu, " ").trim();
  const huelle = (el) => {
    const buchstaben = buchstabenVon(el, band);
    const seite = (name, wahl) => wahl(...buchstaben.map((zeichen) => zeichen[name]));
    return { links: seite("links", Math.min), rechts: seite("rechts", Math.max), oben: seite("oben", Math.min), unten: seite("unten", Math.max) };
  };
  return [...section.querySelectorAll("[data-teil]")].flatMap((telefon) => {
    const eigene = [...telefon.querySelectorAll("*")].filter((el) => el.parentElement.closest("[data-teil]") === telefon);
    const datumsZeile = eigene.findLast((el) => text(el) === datum);
    const uhren = eigene.filter((el) => el.children.length === 0 && /^\d{2}:\d{2}$/u.test(text(el)));
    return datumsZeile ? [{ telefon: telefon.dataset.teil, datum: huelle(datumsZeile), uhren: uhren.map(huelle) }] : [];
  });
}

async function datumNebenDerUhrzeit(tab, fassung) {
  const fehler = [];
  const lage = ({ oben, unten }) => `${Math.round(oben)} bis ${Math.round(unten)} px`;
  for (const sprache of ["en", "de"]) {
    if (sprache === "de") await aufDeutsch(tab);
    const optionen = { fassung: fassung.name, datum: wert("tag.datum", sprache).join(" "), band: BUCHSTABEN_BAND };
    const telefone = await tab.evaluate(`(${sperrbilderMessen})(${JSON.stringify(optionen)}, { buchstabenIn: ${buchstabenIn} })`);
    const mitUhr = telefone.filter(({ uhren }) => uhren.length > 0);
    assert.ok(mitUhr.length >= ANRUF_TELEFONE, `Auf ${sprache} haben nur ${mitUhr.length} Telefone ein Sperrbild mit Datum und Uhrzeit - die Prüfung misst dann zu wenig`);
    fehler.push(...mitUhr.flatMap(({ telefon: name, datum, uhren }) => uhren.filter((uhr) => schneiden(datum, uhr)).map((uhr) => `${sprache}, ${name}: Datum von ${lage(datum)}, Uhrzeit von ${lage(uhr)}`)));
  }
  assert.deepEqual(fehler, [], "Auf dem Sperrbild der Telefone liegt das Datum auf der Uhrzeit");
}

function laeuftIn(fall, fassung) {
  if (fassung.hoch) return Boolean(fall.hoch);
  if (fall.nur && fall.nur !== fassung.name) return false;
  return !fassung.klein || Boolean(fall.klein);
}

const FAELLE = Object.freeze([
  { name: "vorwärts erscheinen die Blasen in der Reihenfolge des Tages, die Bühne steht fest, rückwärts kommen sie umgekehrt zurück", klein: true, hoch: true, ablauf: vorwaertsUndZurueck },
  {
    name: "„weniger Bewegung“: an jedem Halt steht die Bühne still, nichts läuft, und jeder Satz ist einmal ganz zu sehen",
    vorher: { methode: "Emulation.setEmulatedMedia", werte: { features: [{ name: "prefers-reduced-motion", value: "reduce" }] } },
    ablauf: wenigerBewegung,
  },
  { name: "ein Vorleseprogramm liest die Geschichte als Text in der Reihenfolge des Tages, nach „DE“ auf Deutsch, nichts doppelt", ablauf: vorlesenBeideSprachen },
  { name: "„DE“ stellt die sichtbare Blase ohne Neuladen auf Deutsch um", ablauf: blaseWechseltSprache },
  { name: "„Skip“ springt vorwärts ans Ende der Geschichte und rückwärts an ihren Anfang, sein Pfeil zeigt dorthin, und er lässt sich mit der Tastatur und am Handy mit dem Daumen bedienen", klein: true, hoch: true, ablauf: ueberspringen },
  { name: "ohne JavaScript stehen alle Sätze sichtbar als Text da, die Bühne ist nicht zu sehen", ohneSkript: true, ablauf: ohneJavaScript },
  {
    name: "die Welt fährt mit: sie wandert vorwärts nach links und rückwärts nach rechts, steht an Schlafzimmer, Taverne, Senat und Garten still und zeigt den Ort, dessen Name steht; der Himmel wird vom Morgenrot zum Tag und am Ende zur Nacht mit Mond und Sternen, rückwärts wieder Tag; Bilder nur aus dem Ordner der Geschichte",
    nur: "desktop",
    ablauf: dieWelt,
  },
  {
    name: "„weniger Bewegung“: an Schlafzimmer, Taverne, Senat und Garten stehen Flammen, Dampf und Wasser still, ohne die Einstellung bewegen sie sich",
    vorher: { methode: "Emulation.setEmulatedMedia", werte: { features: [{ name: "prefers-reduced-motion", value: "reduce" }] } },
    ablauf: stillOhneBewegung,
  },
  {
    name: "Hermes ruft den Koch an: sein Telefon klingelt mit Decline/Accept, dann verbunden, das Hermes-Fenster wählt mit dem Auftrag, ist im Gespräch und zeigt das Ergebnis; im Senat klingelt Kleopatra und Hermes spricht für Caesar; der Tagesplan hat das Gastmahl, die Gastmahl-Karte geht von 40 auf 52 Gäste und auf alles erledigt; rückwärts gehen die Stände zurück",
    hoch: true,
    ablauf: telefoneUndPlan,
  },
  { name: "während an einem Ort gesprochen oder telefoniert wird, sind seine Telefone und der Tagesplan ganz im Fenster und von seinen Figuren das Gesicht", nur: "handy", klein: true, ablauf: figurenImFenster },
  {
    name: "der Bote: während Hermes den Koch anruft und während Kleopatra Caesar anruft, sitzt der Flügel oben auf dem Telefon des Anrufs, dazwischen fliegt er beim Scrollen, vorwärts und rückwärts",
    hoch: true,
    ablauf: derBote,
  },
  {
    name: "„weniger Bewegung“: der Flügel steht an jedem Halt still",
    vorher: { methode: "Emulation.setEmulatedMedia", werte: { features: [{ name: "prefers-reduced-motion", value: "reduce" }] } },
    ablauf: boteStehtStill,
  },
  { name: "die <html>-Klassen fahrt-an, fahrt-durch und fahrt-zu folgen dem Abschnitt: vor, in und nach der Geschichte, vorwärts und rückwärts", ablauf: klassenDerFahrt },
  {
    name: "im Hochformat füllt die Bühne das ganze Fenster bis zur Unterkante, steht fest und ragt nicht seitlich hinaus, solange die Geschichte läuft, vorwärts und rückwärts",
    nur: "handy",
    klein: true,
    ablauf: buehneFuelltDasFenster,
  },
  { name: "während jemand spricht, liegt sein Gesicht im Fenster, die Spitze seiner Blase zeigt zu ihm (stehen zwei übereinander, hat sie die untere), und keine Blase verdeckt seinen Kopf, am Desktop im Querformat auch keinen anderen, auf Englisch und Deutsch", klein: true, hoch: true, ablauf: blasenUndKoepfe },
  { name: "die Welt ist am Anfang der Geschichte groß wie in der Vorlage: das Schlafzimmer ist mindestens doppelt so breit wie das Fenster", nur: "handy", klein: true, ablauf: weltSoGrossWieInDerVorlage },
  {
    name: "die Kamera zoomt an den Halten hinein: ans Fenster des Schlafzimmers, bevor a1 erscheint, in den Senat während c1–c3 und in den Garten während d1–d4, vorwärts und rückwärts",
    nur: "handy",
    klein: true,
    ablauf: kameraZoomtAnDenHalten,
  },
  { name: "die Kamera zoomt nicht, die Welt behält beim Scrollen ihre Größe, vorwärts und rückwärts", nur: "desktop", ablauf: desktopOhneZoom },
  { name: "solange das Hermes-Fenster in der Taverne offen ist, liegt es nicht über dem Telefon des Kochs, vorwärts und rückwärts", nur: "handy", klein: true, ablauf: fensterNebenDemKoch },
  { name: "die Gastmahl-Karte hängt nie über einer Sprechblase, vorwärts und rückwärts", nur: "handy", klein: true, ablauf: karteNebenDenBlasen },
  {
    name: "während in Schlafzimmer, Taverne oder Senat gesprochen wird, füllt der Raum das Bild bis zum oberen Rand, und die Inschrift im Senat ist ganz zu lesen; auf den Wegen dazwischen steht die Sonne frei am Himmel und nie hinter Uhrzeit und Ortsname, am Schluss stehen Mond und Sterne da, vorwärts und rückwärts",
    nur: "handy",
    klein: true,
    ablauf: raeumeSonneUndMond,
  },
  { name: "im Garten schaut die ferne Stadt in der oberen Fensterhälfte über die Dächer", nur: "handy", klein: true, ablauf: ferneStadtUeberDenDaechern },
  { name: "während gesprochen wird, reicht der Boden bis unter die Unterkante des Fensters, darunter ist kein Himmel", nur: "handy", klein: true, ablauf: bodenBisZumRand },
  { name: "der Hinweis „weiter“ steht nur am Anfang der Geschichte, vor der ersten Blase, und kommt rückwärts dort wieder", nur: "handy", klein: true, ablauf: weiterNurAmAnfang },
  { name: "weder die Gastmahl-Karte noch das Hermes-Fenster hängt je über einer Sprechblase, vorwärts und rückwärts", nur: "hochkant", hoch: true, ablauf: karteUndFensterNebenDenBlasen },
  { name: "im hochkant stehenden Fenster ist die Welt größer als im Querformat, die Kamera zeigt einen Ausschnitt statt des ganzen Ortes", nur: "hochkant", hoch: true, ablauf: hochkantGroesserAlsQuer },
  { name: "über Schlafzimmer, Taverne und Senat ist am Desktop Himmel zu sehen, der Raum endet an seinem Dach, bei 768×1024 und bei 1024×768", nur: "hochkant", hoch: true, ablauf: himmelUeberDemDachAmDesktop },
  { name: "dreht man das Fenster von 768×1024 auf 1024×768 und zurück, wechselt der Ausschnitt ohne Neuladen, und das Bild ist dasselbe wie frisch geladen", nur: "hochkant", hoch: true, ablauf: drehenOhneNeuladen },
  {
    name: "„Julius Caesar“ ist rot, Uhrzeit, Ortsname, Satz und Schlusssatz sind überall gut zu lesen, der Satz steht im Schild (Handy) oder auf eigenem Papier (Desktop), und nichts liegt über dem Schlusssatz, auf Englisch und Deutsch",
    klein: true,
    hoch: true,
    ablauf: lesbarUndFrei,
  },
  { name: "auf dem Sperrbild der Telefone steht das Datum neben der Uhrzeit, nicht darauf, auf Englisch und Deutsch", klein: true, hoch: true, ablauf: datumNebenDerUhrzeit },
]);

describe("Die Geschichte auf /neu/ im Browser", { skip: SKIP, concurrency: 3 }, () => {
  let server;
  let browser;

  before(async () => {
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
  });

  test("der Titel „A day in the life of Julius Caesar“ hat bei 768, 1280 und 1920 px dieselbe Schriftart und Schriftstärke wie am Handy", async () => {
    const tab = await browser.openTab(HANDY);
    try {
      await titelBehaeltSchrift(tab);
    } finally {
      await tab.close();
    }
  });

  for (const fassung of FASSUNGEN) {
    test(`${fassung.groesse.width} px (${fassung.name}): die Bilder der Geschichte haben schon vor dem Laden ihre endgültige Größe, nichts springt bei langsamer Verbindung`, async () => {
      const tab = await browser.openTab(fassung.groesse);
      try {
        await bilderBehaltenGroesse(tab, fassung);
      } finally {
        await tab.close();
      }
    });

    for (const fall of FAELLE.filter((kandidat) => laeuftIn(kandidat, fassung))) {
      test(`${fassung.groesse.width} px (${fassung.name}): ${fall.name}, ohne CSP-Verstoß, fremde Anfrage und Überlauf`, async () => {
        const tab = await browser.openTab(fassung.groesse);
        try {
          if (fall.vorher) await tab.cdp(fall.vorher.methode, fall.vorher.werte);
          await oeffne(tab, fall);
          await fall.ablauf(tab, fassung);
          await assertClean(tab);
        } finally {
          await tab.close();
        }
      });
    }
  }
});
