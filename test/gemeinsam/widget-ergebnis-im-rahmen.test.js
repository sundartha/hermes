import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { CALL_ID, DONE_BINDING, SZENARIEN, bedieneAnruffolge, spieleAnruffolge } from "./widget-anruffolge-attrappe.mjs";
import { connect, launch } from "./widget-ladezeit-messen.mjs";

const SKIP = findChrome() ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const chrome = findChrome();
const OPTIONS = { skip: SKIP, timeout: 120000 };
const BREITEN = [280, 360, 598];
const SPRACHEN = ["de", "fr", "en"];
const TEMPO = 0.05;
const LANGSAME_ANTWORT_MS = 400;
const UHR_TOLERANZ_MS = 5;
const RAND_TOLERANZ = 0.5;
const SUMMARY_ZEICHEN = 600;
const SATZ_ZEICHEN = 200;
const WORT_ZEICHEN = 40;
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
  const sichtbar = (el) => el.style.display !== "none";
  const zeilen = {};
  for (const el of doc.querySelectorAll("[data-row]")) {
    const key = el.getAttribute("data-row");
    const wert = el.querySelector(".row-v, [data-mcp], [data-objective-display], [data-next-steps]");
    const beschriftung = el.querySelector(".row-k") || el.firstElementChild;
    zeilen[key] = { sichtbar: sichtbar(el), zeile: kasten(el), wert: wert ? kasten(wert) : null, beschriftung: beschriftung ? kasten(beschriftung) : null, abgeschnitten: wert ? wert.scrollWidth > wert.clientWidth : false };
  }
  const dauerEl = doc.querySelector("[data-duration-display]");
  const dauerZeile = dauerEl.closest(".row, .pill");
  const dauerBeschriftung = dauerZeile.querySelector(".row-k");
  const dauerStil = doc.defaultView.getComputedStyle(dauerZeile);
  const dauer = { wert: kasten(dauerEl), zeile: kasten(dauerZeile), beschriftung: dauerBeschriftung ? kasten(dauerBeschriftung) : null, abstand: parseFloat(dauerStil.columnGap), innen: parseFloat(dauerStil.paddingRight), abgeschnitten: dauerEl.scrollWidth > dauerEl.clientWidth };
  const texte = {};
  for (const el of doc.querySelectorAll("[data-mcp]")) texte[el.getAttribute("data-mcp")] = el.textContent;
  texte.next_steps = doc.querySelector("[data-next-steps]").textContent;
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
    await send("Runtime.enable", {}, sessionId);
    await send("Runtime.addBinding", { name: DONE_BINDING }, sessionId);
    const done = nextBinding();
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/` }, sessionId);
    await done;
    const { result } = await send("Runtime.evaluate", { expression: MESSUNG, returnByValue: true }, sessionId);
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
    if (!zeile.sichtbar || !zeile.wert) continue;
    if (zeile.wert.rechts > messung.karte.rechts + RAND_TOLERANZ) befunde.push(`${wo}: ${key} ragt rechts über die Karte`);
    if (zeile.abgeschnitten) befunde.push(`${wo}: ${key} ist abgeschnitten`);
  }
  const { dauer, karte } = messung;
  if (dauer.wert.rechts > karte.rechts + RAND_TOLERANZ) befunde.push(`${wo}: Dauer ragt rechts über die Karte`);
  if (dauer.abgeschnitten) befunde.push(`${wo}: Dauer ist abgeschnitten`);
  return befunde;
}

function dauerBefunde(messung, wo) {
  const { wert, zeile, beschriftung, abstand, innen } = messung.dauer;
  const befunde = [];
  if (!beschriftung) {
    if (wert.links < zeile.links - RAND_TOLERANZ || wert.rechts > zeile.rechts + RAND_TOLERANZ) befunde.push(`${wo}: Dauer liegt nicht in der Pille`);
    return befunde;
  }
  if (wert.links < beschriftung.rechts + abstand - RAND_TOLERANZ) befunde.push(`${wo}: Dauer steht nicht rechts neben der Beschriftung`);
  if (Math.abs(wert.rechts - (zeile.rechts - innen)) > RAND_TOLERANZ) befunde.push(`${wo}: Dauer nicht bündig an der rechten Innenkante`);
  if (!(wert.oben < beschriftung.unten && wert.unten > beschriftung.oben)) befunde.push(`${wo}: Dauer steht nicht in der Zeile der Beschriftung`);
  return befunde;
}

function wortBefunde(messung, sprache, wo) {
  const { texte } = messung;
  const wort = WORT[sprache];
  return ["result_summary", "next_steps"]
    .filter((schluessel) => !texte[schluessel].includes(wort))
    .map((schluessel) => `${wo}: ${schluessel} enthält das lange Wort nicht vollständig`);
}

function lageBefunde(messung, wo) {
  const befunde = [];
  const { summary, next_steps: schritte } = messung.zeilen;
  if (summary.wert.links < summary.beschriftung.rechts - RAND_TOLERANZ) befunde.push(`${wo}: summary steht nicht neben der Beschriftung`);
  if (schritte.wert.oben < schritte.beschriftung.unten - RAND_TOLERANZ) befunde.push(`${wo}: next_steps steht nicht unter der Beschriftung`);
  return befunde;
}

test("Lange Ergebnistexte bleiben in jeder Sprache und Breite im Rahmen, lange Werte stehen unter ihrer Beschriftung", OPTIONS, async () => {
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

test("Ergebnis des Anrufs steht über den nächsten Schritten", OPTIONS, async () => {
  const { call } = await ausgelieferteWidgets();
  for (const sprache of SPRACHEN) {
    const messung = await messeErgebnis(call, szenario(sprache, BREITEN[1], { result_summary: "Zusammenfassung", outcome: "Ergebnis", next_steps: [{ who: "assistant", what: "Rückruf", until: null }] }));
    assert.ok(messung.zeilen.summary.sichtbar, `${sprache}: Ergebnis sichtbar`);
    assert.ok(messung.zeilen.next_steps.sichtbar, `${sprache}: Nächste Schritte sichtbar`);
    const { next_steps: schritte, summary } = messung.zeilen;
    assert.ok(summary.zeile.oben < schritte.zeile.oben, `${sprache}: Ergebnis zuerst`);
  }
});

test("Ist das Ergebnis gleich der Zusammenfassung, erscheint der Satz nur einmal", OPTIONS, async () => {
  const { call } = await ausgelieferteWidgets();
  const gleich = await messeErgebnis(call, szenario("de", BREITEN[1], { result_summary: "Termin am Donnerstag", outcome: " Termin am Donnerstag " }));
  assert.equal(gleich.zeilen.outcome, undefined);
  assert.equal(gleich.zeilen.summary.sichtbar, true);
  const verschieden = await messeErgebnis(call, szenario("de", BREITEN[1], { result_summary: "Termin am Donnerstag um 10 Uhr", outcome: "Termin am Donnerstag" }));
  assert.equal(verschieden.zeilen.summary.sichtbar, true);
});

test("Die Wörter für den Umbruchtest haben je Sprache genau 40 Zeichen", () => {
  for (const sprache of SPRACHEN) assert.equal([...WORT[sprache]].length, WORT_ZEICHEN, sprache);
});

test("Kontrolle der Attrappe: Antwortet der Host erst nach 400 ms, meldet sie fertig erst, wenn die Karte Ergebnistext und Status zeigt", OPTIONS, async () => {
  const { call } = await ausgelieferteWidgets();
  const { karte, protokoll } = await spieleAnruffolge(chrome, call, { szenario: "fehler_de", tempo: TEMPO, antwortVerzugMs: LANGSAME_ANTWORT_MS });
  assert.equal(karte.ergebnis, SZENARIEN.fehler_de.ergebnis.result_summary);
  assert.equal(karte.status, "failed");
  const anfrage = protokoll.find(({ werkzeug }) => werkzeug === "get_call_result");
  const antwort = protokoll.find(({ von, methode, id }) => von === "host" && methode === "antwort" && id === anfrage.id);
  assert.ok(antwort.t_ms - anfrage.t_ms >= LANGSAME_ANTWORT_MS - UHR_TOLERANZ_MS, "der Host hat wirklich langsam geantwortet");
});
