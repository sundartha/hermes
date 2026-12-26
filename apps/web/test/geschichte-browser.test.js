import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { STRINGS } from "../src/lib/i18n.js";
import geschichte from "../src/lib/texte/geschichte.js";

const GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC = "https://app.sundartha.com";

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
const SKIP_KEY = "tag.skip";
const zustand = (id, raum, schluessel) => Object.freeze({ id, in: raum, schluessel });
const KOCH_KLINGELT = zustand("Telefon des Kochs klingelt (Decline/Accept)", "telefon-koch", ["tag.ablehnen", "tag.annehmen"]);
const KOCH_VERBUNDEN = zustand("Telefon des Kochs verbunden", "telefon-koch", ["tag.verbunden"]);
const FENSTER_WAEHLT = zustand("Hermes-Fenster wählt mit dem Auftrag", "hermes-fenster", ["tag.auftrag", "tag.waehlt"]);
const FENSTER_GESPRAECH = zustand("Hermes-Fenster im Gespräch", "hermes-fenster", ["tag.imGespraech"]);
const FENSTER_ERGEBNIS = zustand("Hermes-Fenster zeigt das Ergebnis", "hermes-fenster", ["tag.ergebnis"]);
const KLEO_KLINGELT = zustand("Kleopatras Anruf klingelt an Caesars Telefon", "telefon-kleopatra", ["tag.kleopatra", "tag.ablehnen", "tag.annehmen"]);
const KLEO_HERMES = zustand("Hermes nimmt Kleopatras Anruf an", "telefon-kleopatra", ["tag.sprichtFuerDich"]);
const PLAN_MAHL = zustand("Tagesplan: Gastmahl wird erledigt", "tagesplan", ["tag.planMahl", "tag.wirdErledigt"]);
const PLAN_MORGEN = zustand("Tagesplan am Desktop: Gruß und drei Karten", "tagesplan", ["tag.assistent", "tag.planMorgen", "tag.deinTag", "tag.planRede", "tag.planUhr14", "tag.planKleo", "tag.planHeuteAbend", "tag.planMahl40", "tag.wirdErledigt", "tag.hermesRuft"]);
const GASTMAHL_40 = zustand("Gastmahl-Karte 40 Gäste", "gastmahl", ["tag.um19mit40"]);
const GASTMAHL_52 = zustand("Gastmahl-Karte 52 Gäste", "gastmahl", ["tag.um19mit52"]);
const GASTMAHL_FERTIG = zustand("Gastmahl-Karte alles erledigt", "gastmahl", ["tag.allesErledigt"]);
const ZUSTAENDE = Object.freeze([
  KOCH_KLINGELT, KOCH_VERBUNDEN, FENSTER_WAEHLT, FENSTER_GESPRAECH, FENSTER_ERGEBNIS,
  KLEO_KLINGELT, KLEO_HERMES, PLAN_MAHL, PLAN_MORGEN, GASTMAHL_40, GASTMAHL_52, GASTMAHL_FERTIG,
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

test("Gebaute Startseite: die Geschichte nennt jeden ihrer Texte über data-i18n, und jeder Schlüssel der Seite hat einen englischen und deutschen Text", () => {
  const html = readFileSync(join(site.distDir, "index.html"), "utf8");
  const aufDerSeite = new Set(schluesselDerSeite(html));
  const geschichtsSchluessel = [...new Set([...VORLESEN.filter((eintrag) => eintrag.key).map((eintrag) => eintrag.key), SKIP_KEY])];
  const fehlen = geschichtsSchluessel.filter((schluessel) => !aufDerSeite.has(schluessel));
  assert.deepEqual(fehlen, [], `Diese Texte der Geschichte stehen nicht mit data-i18n in der Startseite: ${fehlen.join(", ")}`);
  for (const sprache of ["en", "de"]) {
    const ohneText = [...aufDerSeite].filter((schluessel) => {
      const eintrag = STRINGS[sprache][schluessel];
      return eintrag === undefined || normal(klartext(eintrag)) === "";
    });
    assert.deepEqual(ohneText, [], `Die Startseite nutzt Schlüssel ohne ${sprache}-Text: ${ohneText.join(", ")}`);
  }
});

test("Gebaute Startseite: Telefone, Hermes-Fenster, Tagesplan und Gastmahl-Karte nennen ihre Texte über data-i18n, damit „DE“ sie umstellt", () => {
  const html = readFileSync(join(site.distDir, "index.html"), "utf8");
  const aufDerSeite = new Set(schluesselDerSeite(html));
  const schluessel = [...new Set(ZUSTAENDE.flatMap((eintrag) => eintrag.schluessel))];
  for (const sprache of ["en", "de"]) for (const name of schluessel) wert(name, sprache);
  const fehlen = schluessel.filter((name) => !aufDerSeite.has(name));
  assert.deepEqual(fehlen, [], `Diese Texte von Telefonen, Hermes-Fenster und Tagesplan stehen nicht mit data-i18n in der Startseite: ${fehlen.join(", ")}`);
});

test("Gebaute Startseite: jede id steht nur einmal, damit keine Fassung auf Muster der anderen, versteckten Fassung zeigt", () => {
  const html = readFileSync(join(site.distDir, "index.html"), "utf8");
  const ids = [...html.matchAll(/\sid="([^"]+)"/gu)].map((treffer) => treffer[1]);
  const doppelt = [...new Set(ids.filter((id, nummer) => ids.indexOf(id) !== nummer))];
  assert.deepEqual(doppelt, [], `Diese ids stehen in der Startseite mehrfach: ${doppelt.join(", ")}`);
});
