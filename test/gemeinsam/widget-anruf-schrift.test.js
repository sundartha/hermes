import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTE = (await ausgelieferteWidgets()).call;
const SPACE_GROTESK_DER_WEBSITE = readFileSync(new URL("../../apps/web/public/assets/fonts/V8mDoQDjQSkFtoMM3T6r8E7mPbF4C_k3HqU.woff2", import.meta.url)).toString("base64");

async function schriftJeText(doc, vergleichsschrift, texte) {
  const { FontFace, performance } = doc.defaultView;
  const vergleich = new FontFace("Vergleich", `url(data:font/woff2;base64,${vergleichsschrift})`, { weight: "400 600" });
  doc.fonts.add(await vergleich.load());
  const breite = (el) => {
    const bereich = doc.createRange();
    bereich.selectNodeContents(el);
    return bereich.getBoundingClientRect().width;
  };
  const breiteIn = (el, schrift) => {
    el.style.setProperty("font-family", schrift);
    const gemessen = breite(el);
    el.style.removeProperty("font-family");
    return gemessen;
  };
  const schriftVon = (text) => {
    const el = [...doc.querySelectorAll(".w *")].find((knoten) => knoten.childElementCount === 0 && knoten.checkVisibility() && knoten.textContent.trim() === text);
    if (!el) return "Text fehlt auf der Karte";
    const [gezeigt, spaceGrotesk, system] = [breite(el), breiteIn(el, "Vergleich"), breiteIn(el, "system-ui, sans-serif")];
    if (gezeigt === spaceGrotesk && gezeigt !== system) return "Space Grotesk";
    return gezeigt === system ? "Systemschrift" : `andere Schrift, ${gezeigt} px breit`;
  };
  return {
    schriften: Object.fromEntries(texte.map((text) => [text, schriftVon(text)])),
    vonAussenGeladen: performance.getEntriesByType("resource").map(({ name }) => name).filter((name) => !name.startsWith("data:")),
  };
}

async function zeigeAuftrag(objective, texte) {
  const werkzeugergebnis = { structuredContent: { call_id: "c1", to: "+492115550142", recipient_name: "Praxis Weber", objective, status: "dialing", answered_at: null, duration_s: 0 }, _meta: {} };
  const messung = `(doc) => (${schriftJeText})(doc, ${JSON.stringify(SPACE_GROTESK_DER_WEBSITE)}, ${JSON.stringify(texte)})`;
  const [gesehen] = await zeigeKarten(chrome, [{ html: KARTE, breite: 440, werkzeugergebnis }], messung);
  return gesehen;
}

test("Im Chat stehen Auftrag, Nummer und Knopf der Anrufkarte in Space Grotesk wie auf der Website, ohne dass die Karte etwas von außen lädt", IM_BROWSER, async () => {
  assert.deepEqual(await zeigeAuftrag("Termin für Müller am Freitag", ["Termin für Müller am Freitag", "+49 211 555 01 42", "Cancel call"]), {
    schriften: { "Termin für Müller am Freitag": "Space Grotesk", "+49 211 555 01 42": "Space Grotesk", "Cancel call": "Space Grotesk" },
    vonAussenGeladen: [],
  });
});

test("Ein Auftrag in kyrillischer Schrift erscheint auf der Anrufkarte in der Systemschrift", IM_BROWSER, async () => {
  const { schriften } = await zeigeAuftrag("Записаться", ["Записаться"]);
  assert.deepEqual(schriften, { "Записаться": "Systemschrift" });
});
