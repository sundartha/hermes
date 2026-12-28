import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { CALL_ID, DONE_BINDING, bedieneAnruffolge } from "./widget-anruffolge-attrappe.mjs";
import { connect, launch } from "./widget-ladezeit-messen.mjs";

const SKIP = findChrome() ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const chrome = findChrome();
const OPTIONS = { skip: SKIP, timeout: 120000 };
const BREITEN = [280, 360, 598];
const SPRACHEN = ["de", "fr", "en"];
const TEMPO = 0.05;
const RAND_TOLERANZ = 0.5;
const SUMMARY_ZEICHEN = 600;
const SATZ_ZEICHEN = 200;
const WORT = {
  de: "Haftpflichtversicherungsvertragsänderung",
  fr: "Désinstitutionnalisationsadministratives",
  en: "Antidisestablishmentarianismsubcontracts",
};

const FUELLWORT = { de: "Termin", fr: "rendez", en: "booked" };

function langerText(sprache, zeichen) {
  const wort = `${FUELLWORT[sprache]} `;
  return `${WORT[sprache]} ${wort.repeat(Math.ceil(zeichen / wort.length))}`.slice(0, zeichen);
}

function szenario(sprache, breite, ergebnis) {
  return {
    locale: sprache,
    inhaltssprache: sprache,
    erwartet: sprache,
    breite,
    waehlenS: 1,
    gespraechS: 1,
    zeilen: [],
    ergebnis: { status: "completed", failure_reason: null, objective_achieved: true, ...ergebnis },
  };
}

function langesErgebnis(sprache) {
  return {
    result_summary: langerText(sprache, SUMMARY_ZEICHEN),
    outcome: langerText(sprache, SATZ_ZEICHEN),
    next_steps: [{ who: "customer", what: langerText(sprache, SATZ_ZEICHEN), until: null }],
  };
}

const MESSUNG = `(() => {
  const doc = document.getElementById("f").contentDocument;
  const kasten = (el) => { const r = el.getBoundingClientRect(); return { links: r.left, rechts: r.right, oben: r.top, unten: r.bottom }; };
  const zeilen = {};
  const texte = {};
  const fach = doc.querySelector("[data-fach]");
  if (!fach) throw new Error("Die Karte hat kein Element [data-fach]");
  const schritte = doc.querySelector('[data-row="next_steps"]');
  const miss = (key, el, wert, beschriftung) => {
    zeilen[key] = { sichtbar: el.checkVisibility(), wert: kasten(wert), beschriftung: beschriftung ? kasten(beschriftung) : null, abgeschnitten: wert.scrollWidth > wert.clientWidth };
    texte[key] = wert.textContent;
  };
  miss("ergebnis", fach, fach, null);
  const knopf = doc.querySelector(".fuss button[aria-expanded]");
  if (!knopf) throw new Error("Unten rechts steht kein Knopf für die nächsten Schritte");
  knopf.click();
  miss("next_steps", schritte, schritte.querySelector("[data-next-steps]"), schritte.firstElementChild);
  const dauerEl = doc.querySelector("[data-duration-display]");
  const dauer = { wert: kasten(dauerEl), fuss: kasten(doc.querySelector(".fuss")), abgeschnitten: dauerEl.scrollWidth > dauerEl.clientWidth };
  return JSON.stringify({ dauer, texte, karte: kasten(doc.querySelector(".w") || doc.querySelector(".card")), seitenbreite: doc.documentElement.scrollWidth, rahmenbreite: document.getElementById("f").getBoundingClientRect().width, zeilen });
})()`;

async function messeErgebnis(html, szenarioWahl) {
  const konfig = { szenario: szenarioWahl, tempo: TEMPO, uhrNachAbgehoben: "weiter", callId: CALL_ID };
  const server = bedieneAnruffolge(html, konfig);
  const port = await server.listening;
  const browser = launch(chrome);
  let client;
  try {
    client = connect(await browser.endpoint);
    await client.opened;
    const { send, nextBinding } = client;
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send("Runtime.addBinding", { name: DONE_BINDING }, sessionId);
    const done = nextBinding();
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/` }, sessionId);
    await done;
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: MESSUNG, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception.description);
    return JSON.parse(result.value);
  } finally {
    await browser.stop(client && client.send);
    if (client) client.close();
    server.close();
  }
}

function randBefunde(messung, wo) {
  const befunde = [];
  if (messung.seitenbreite > messung.rahmenbreite) befunde.push(`${wo}: Seite ${messung.seitenbreite} breiter als Rahmen ${messung.rahmenbreite}`);
  for (const [key, zeile] of Object.entries(messung.zeilen)) {
    if (!zeile.sichtbar) befunde.push(`${wo}: ${key} ist nicht zu sehen`);
    if (zeile.wert.rechts > messung.karte.rechts + RAND_TOLERANZ) befunde.push(`${wo}: ${key} ragt rechts über die Karte`);
    if (zeile.abgeschnitten) befunde.push(`${wo}: ${key} ist abgeschnitten`);
  }
  const { dauer, karte } = messung;
  if (dauer.wert.rechts > karte.rechts + RAND_TOLERANZ) befunde.push(`${wo}: Dauer ragt rechts über die Karte`);
  if (dauer.abgeschnitten) befunde.push(`${wo}: Dauer ist abgeschnitten`);
  return befunde;
}

function dauerBefunde(messung, wo) {
  const { wert, fuss } = messung.dauer;
  const inDerBreite = wert.links >= fuss.links - RAND_TOLERANZ && wert.rechts <= fuss.rechts + RAND_TOLERANZ;
  const inDerZeile = wert.oben >= fuss.oben - RAND_TOLERANZ && wert.unten <= fuss.unten + RAND_TOLERANZ;
  return inDerBreite && inDerZeile ? [] : [`${wo}: Dauer liegt nicht in der Fußzeile der Karte`];
}

function wortBefunde(messung, sprache, wo) {
  const { texte } = messung;
  const wort = WORT[sprache];
  return ["ergebnis", "next_steps"]
    .filter((schluessel) => !texte[schluessel].includes(wort))
    .map((schluessel) => `${wo}: ${schluessel} enthält das lange Wort nicht vollständig`);
}

function lageBefunde(messung, wo) {
  const befunde = [];
  const { next_steps: schritte } = messung.zeilen;
  if (schritte.wert.oben < schritte.beschriftung.unten - RAND_TOLERANZ) befunde.push(`${wo}: next_steps steht nicht unter der Beschriftung`);
  return befunde;
}

test("Lange Ergebnistexte bleiben in jeder Sprache und Breite im Rahmen, die nächsten Schritte stehen nach dem Aufklappen unter ihrer Beschriftung", OPTIONS, async () => {
  const { call } = await ausgelieferteWidgets();
  const befunde = [];
  for (const sprache of SPRACHEN) {
    for (const breite of BREITEN) {
      const messung = await messeErgebnis(call, szenario(sprache, breite, langesErgebnis(sprache)));
      const wo = `${sprache} ${breite}px`;
      befunde.push(...randBefunde(messung, wo), ...lageBefunde(messung, wo), ...dauerBefunde(messung, wo), ...wortBefunde(messung, sprache, wo));
    }
  }
  assert.deepEqual(befunde, []);
});
