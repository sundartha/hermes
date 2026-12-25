import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";
import geschichte from "../src/lib/texte/geschichte.js";

const GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC = "https://app.sundartha.com";
const HOME = "/neu/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const FASSUNGEN = Object.freeze([
  { name: "handy", groesse: { width: 390, height: 844 }, chat: true },
  { name: "desktop", groesse: { width: 1280, height: 800 }, chat: false },
]);
const HANDY = FASSUNGEN[0].groesse;
const BREITER = Object.freeze([{ width: 768, height: 1024 }, FASSUNGEN[1].groesse, { width: 1920, height: 1080 }]);
const SCHRITT_PX = 40;
const TOLERANZ_PX = 1;
const RUHE_MS = 300;
const NACHLAUF_MS = 1500;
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

function imSeitenSkript(optionen) {
  const normalText = (text) => text.replace(/\s+/gu, " ").trim();
  const bild = () => new Promise((fertig) => requestAnimationFrame(() => fertig()));
  const warte = (ms) => new Promise((fertig) => setTimeout(fertig, ms));
  const section = document.querySelector(`[data-fassung="${optionen.fassung}"] section`);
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
    const kandidaten = buehnen.flatMap((buehne) => [...buehne.querySelectorAll("*")]).filter((el) => el instanceof HTMLElement);
    const gefunden = [];
    for (const blase of optionen.blasen) {
      const treffer = blase.texte.map((text) => kandidaten.find((el) => normalText(el.innerText) === text && ganzSichtbar(el)));
      if (treffer.every(Boolean)) {
        const buehne = buehnen.find((kandidat) => kandidat.contains(treffer[0]));
        gefunden.push({ id: blase.id, oben: Math.min(...treffer.map((el) => el.getBoundingClientRect().top)), buehneOben: buehne.getBoundingClientRect().top });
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
    return buehnen.flatMap((buehne) => buehne.getAnimations({ subtree: true })).filter((animation) => animation.playState === "running").length;
  }

  async function probe(stelle) {
    scrollTo({ top: stelle, behavior: "instant" });
    for (let bilder = 0; bilder < optionen.bilder; bilder += 1) await bild();
    const sichtbar = sichtbareTexte();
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
    await warte(optionen.nachlaufMs);
    proben.push(await probe(ziel));
    return { proben, ende };
  }

  if (!section) return { fehlt: "keine Section in der Fassung" };
  if (buehnen.length === 0) return { fehlt: "keine Bühne mit aria-hidden in der Section" };
  return fahre();
}

function lauf(tab, optionen) {
  const voll = {
    schritt: SCHRITT_PX,
    toleranz: TOLERANZ_PX,
    mindestDeckkraft: 0.9,
    bilder: 3,
    ruheMs: RUHE_MS,
    nachlaufMs: NACHLAUF_MS,
    zeigen: ZEIGEN,
    ...optionen,
  };
  return tab.evaluate(`(${imSeitenSkript})(${JSON.stringify(voll)})`);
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

function pruefeBuehneSteht(proben) {
  const verrutscht = proben.flatMap((probe) =>
    probe.sichtbar.filter((blase) => Math.abs(blase.buehneOben) > TOLERANZ_PX).map((blase) => `${wo(probe)}: Bühne oben bei ${blase.buehneOben} px`),
  );
  assert.deepEqual(verrutscht.slice(0, ZEIGEN), [], "Die Bühne bleibt nicht oben im Fenster stehen, während die Geschichte läuft");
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
    const section = document.querySelector('[data-fassung="${fassung}"] section');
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
    const section = document.querySelector('[data-fassung="${fassung}"] section');
    const knopf = section && [...section.querySelectorAll("button")].find((el) => el.checkVisibility() && el.innerText.replace(/\\s+/g, " ").trim() === ${JSON.stringify(label)});
    knopf?.click();
    return Boolean(knopf);
  })()`);
  assert.ok(gedrueckt, `In der Geschichte gibt es keinen sichtbaren Knopf „${label}“`);
  await warteBisRuhig(tab);
  return tab.evaluate(`(() => {
    const box = document.querySelector('[data-fassung="${fassung}"] section').getBoundingClientRect();
    return { oben: box.top, unten: box.bottom, fenster: innerHeight, y: scrollY, ganzUnten: scrollY + innerHeight >= document.documentElement.scrollHeight - ${TOLERANZ_PX} };
  })()`);
}

function hatRolle(knoten, rolle) {
  return !knoten.ignored && knoten.role?.value === rolle;
}

async function vorgelesen(tab, fassung) {
  await tab.cdp("Accessibility.enable");
  const { root } = await tab.cdp("DOM.getDocument", { depth: 0 });
  const { nodeId } = await tab.cdp("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-fassung="${fassung}"] section` });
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

async function vorwaertsUndZurueck(tab, fassung) {
  const blasen = blasenTexte("en");
  const vor = geprueft(await lauf(tab, { fassung: fassung.name, blasen }));
  assert.deepEqual(ersteSichtung(vor), REIHENFOLGE, "Vorwärts erscheinen die Blasen nicht in der Reihenfolge des Tages (erstmals ganz im Fenster)");
  pruefeBuehneSteht(vor);
  pruefeNieZugleich(vor);
  if (fassung.chat) pruefeChat(vor);
  const luecke = await lueckeNachDerSection(tab, fassung.name);
  assert.ok(luecke, "Nach der Geschichte kommt kein Inhalt mehr");
  assert.ok(Math.abs(luecke.luecke) <= TOLERANZ_PX, `Zwischen der Geschichte und ${luecke.name} liegen ${luecke.luecke} px`);

  const zurueck = geprueft(await lauf(tab, { fassung: fassung.name, blasen, rueckwaerts: true }));
  assert.deepEqual(ersteSichtung(zurueck, -1), [...REIHENFOLGE].reverse(), "Rückwärts kommen die Blasen nicht in umgekehrter Reihenfolge zurück");
  pruefeBuehneSteht(zurueck);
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

async function ueberspringen(tab, fassung) {
  const blasen = blasenTexte("en");
  geprueft(await lauf(tab, { fassung: fassung.name, blasen, stopBei: "a2" }));
  const vorwaerts = await drueckeSkip(tab, fassung.name);
  assert.ok(
    vorwaerts.unten <= TOLERANZ_PX || vorwaerts.ganzUnten,
    `Vorwärts gedrückt liegt die Unterkante der Geschichte bei ${vorwaerts.unten} px im Fenster (scrollY ${vorwaerts.y}) statt darüber`,
  );
  const ende = await tab.evaluate(`(${seiteBisUnten})()`);
  geprueft(await lauf(tab, { fassung: fassung.name, blasen, rueckwaerts: true, von: ende, stopBei: "c5" }));
  const rueckwaerts = await drueckeSkip(tab, fassung.name);
  assert.ok(
    rueckwaerts.oben >= rueckwaerts.fenster - TOLERANZ_PX || rueckwaerts.y === 0,
    `Rückwärts gedrückt liegt die Oberkante der Geschichte bei ${rueckwaerts.oben} px (Fenster ${rueckwaerts.fenster} px, scrollY ${rueckwaerts.y}) statt darunter`,
  );
}

function ohneSkriptGesehen(optionen) {
  const normalText = (text) => text.replace(/\s+/gu, " ").trim();
  const section = document.querySelector(`[data-fassung="${optionen.fassung}"] section`);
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
  const teile = [...document.querySelectorAll('[data-fassung] section [aria-hidden="true"] *')].filter((el) => el instanceof HTMLElement && el.checkVisibility());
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

const FAELLE = Object.freeze([
  { name: "vorwärts erscheinen die Blasen in der Reihenfolge des Tages, die Bühne steht fest, rückwärts kommen sie umgekehrt zurück", ablauf: vorwaertsUndZurueck },
  {
    name: "„weniger Bewegung“: an jedem Halt steht die Bühne still, nichts läuft, und jeder Satz ist einmal ganz zu sehen",
    vorher: { methode: "Emulation.setEmulatedMedia", werte: { features: [{ name: "prefers-reduced-motion", value: "reduce" }] } },
    ablauf: wenigerBewegung,
  },
  { name: "ein Vorleseprogramm liest die Geschichte als Text in der Reihenfolge des Tages, nach „DE“ auf Deutsch, nichts doppelt", ablauf: vorlesenBeideSprachen },
  { name: "„DE“ stellt die sichtbare Blase ohne Neuladen auf Deutsch um", ablauf: blaseWechseltSprache },
  { name: "„Skip“ springt vorwärts ans Ende der Geschichte und rückwärts an ihren Anfang", ablauf: ueberspringen },
  { name: "ohne JavaScript stehen alle Sätze sichtbar als Text da, die Bühne ist nicht zu sehen", ohneSkript: true, ablauf: ohneJavaScript },
]);

describe("Die Geschichte auf /neu/ im Browser", { skip: SKIP }, () => {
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
    for (const fall of FAELLE) {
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
