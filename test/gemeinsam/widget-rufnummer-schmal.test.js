import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 300000 };
const WIDGETS = await ausgelieferteWidgets();
const BREITEN = [320, 420];
const SPRACHE = "en";
const NUMMER = "+492115550142";
const GEGLIEDERT = "+49 211 555 01 42";
const GROESSTE_SCHRIFT_PX = 58;
const MINDESTFUELLUNG = 0.7;

const GLIEDERUNG = [
  ["+492115550142", "+49 211 555 01 42"],
  ["+14155550100", "+1 415 555 01 00"],
  ["+79161234567", "+7 916 123 45 67"],
  ["+352661234567", "+352 661 234 567"],
  ["+0123456789", "+0123456789"],
  ["+4930555", "+4930555"],
];

function werkzeuge() {
  const handler = new Map();
  registerTools(
    { registerTool: (name, _konfig, fn) => handler.set(name, fn), registerResource() {} },
    mitTexterzeugung({ identity: null, scopedTenant: "tenant-rufnummer", language: SPRACHE }),
  );
  return handler;
}

async function mitGateway(antwort, fn) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(antwort));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${String(server.address().port)}`;
  try {
    return await fn();
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    server.closeAllConnections();
    await new Promise((fertig) => server.close(fertig));
  }
}

async function werkzeugergebnis(werkzeug, gatewayAntwort, argumente = {}) {
  const ergebnis = await mitGateway(gatewayAntwort, () => werkzeuge().get(werkzeug)({ language: SPRACHE, ...argumente }));
  assert.notEqual(ergebnis.isError, true, `${werkzeug} antwortet ohne Fehler: ${JSON.stringify(ergebnis.content)}`);
  return { content: ergebnis.content, structuredContent: ergebnis.structuredContent, _meta: { ...ergebnis._meta, "hermes/locale": SPRACHE } };
}

const statusMit = (nummer) =>
  werkzeugergebnis("get_agent_status", {
    agent: { number: nummer, owner: "Antonio" },
    usage: { calls: 19, planUsagePercent: 42, callsThisMonth: 3 },
    settings: { allowSummaries: true, allowPersonalData: false, allowBankData: false },
    ...STATUSFELDER,
  });

const eigeneNummer = (nummer) => werkzeugergebnis("get_agent_number", { agent: { number: nummer, owner: "Antonio", numberStatusText: "" } });

const listeMit = (gegenstelle) =>
  werkzeugergebnis("list_calls", {
    calls: [
      {
        id: "call_rufnummer_1",
        direction: "outbound",
        to: gegenstelle,
        from: "+4930123456",
        status: "completed",
        startedAt: "2026-11-21T10:00:00Z",
        summary: "Termin bestätigt.",
        transcript: [],
      },
    ],
  });

const anrufMit = (nummer) =>
  werkzeugergebnis(
    "get_call_status",
    { id: "call_rufnummer_1", status: "dialing", to: nummer, objective: "Termin vereinbaren.", transcript: [] },
    { call_id: "call_rufnummer_1" },
  );

const KARTEN = {
  "agent-status": { ergebnis: statusMit, stelle: '.zeile:has(> [data-i18n="Number"]) > :last-child' },
  "my-number": { ergebnis: eigeneNummer, stelle: ".nummer" },
  calls: { ergebnis: listeMit, stelle: '[data-field="counterparty"]' },
  call: { ergebnis: anrufMit, stelle: "[data-number-display]" },
};

const SICHTBARE_GRUPPEN_MIT_ABSTAND_ODER_ZEILENWECHSEL = (stelle) => `(doc) => {
  for (const a of doc.getAnimations()) if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish();
  const fenster = doc.defaultView;
  const ort = doc.querySelector(${JSON.stringify(stelle)});
  const karte = doc.querySelector(".w").getBoundingClientRect();
  const knopf = doc.querySelector("[data-cancel]");
  if (!ort) return { gefunden: false };
  const zeichen = [];
  const gang = doc.createTreeWalker(ort, NodeFilter.SHOW_TEXT);
  for (let text = gang.nextNode(); text; text = gang.nextNode()) {
    for (let i = 0; i < text.data.length; i++) {
      if (/\\s/.test(text.data[i])) continue;
      const r = doc.createRange();
      r.setStart(text, i);
      r.setEnd(text, i + 1);
      const k = [...r.getClientRects()].find((x) => x.width > 0);
      if (!k) continue;
      zeichen.push({ c: text.data[i], links: k.left, rechts: k.right, oben: Math.round(k.top), unten: k.bottom, groesse: parseFloat(fenster.getComputedStyle(text.parentElement).fontSize) });
    }
  }
  const gruppen = [];
  let vorher = null;
  for (const z of zeichen) {
    if (!vorher || z.oben !== vorher.oben || z.links - vorher.rechts > 1.5) gruppen.push("");
    gruppen[gruppen.length - 1] += z.c;
    vorher = z;
  }
  const kasten = ort.getBoundingClientRect();
  const eltern = ort.parentElement;
  const elternStil = fenster.getComputedStyle(eltern);
  const elternKasten = eltern.getBoundingClientRect();
  const innenBreite = elternKasten.width - parseFloat(elternStil.paddingLeft) - parseFloat(elternStil.paddingRight);
  const k = knopf && fenster.getComputedStyle(knopf).display !== "none" ? knopf.getBoundingClientRect() : null;
  return {
    gefunden: true,
    text: ort.textContent.replace(/\\s+/g, " ").trim(),
    gruppen,
    zeilen: new Set(zeichen.map((z) => z.oben)).size,
    links: zeichen.length ? Math.min(...zeichen.map((z) => z.links)) : 0,
    rechts: zeichen.length ? Math.max(...zeichen.map((z) => z.rechts)) : 0,
    oben: zeichen.length ? Math.min(...zeichen.map((z) => z.oben)) : 0,
    unten: zeichen.length ? Math.max(...zeichen.map((z) => z.unten)) : 0,
    schrift: zeichen.length ? Math.max(...zeichen.map((z) => z.groesse)) : 0,
    kasten: { links: kasten.left, rechts: kasten.right },
    innenBreite,
    karte: { links: karte.left, rechts: karte.right },
    knopf: k && { links: k.left, oben: k.top, unten: k.bottom },
  };
}`;

async function zeigeNummer(kartenId, wert) {
  const { ergebnis, stelle } = KARTEN[kartenId];
  const werkzeug = await ergebnis(wert);
  const faelle = BREITEN.map((breite) => ({ html: WIDGETS[kartenId], breite, theme: "light", geraet: "light", werkzeugergebnis: werkzeug }));
  const gemessen = await zeigeKarten(chrome, faelle, SICHTBARE_GRUPPEN_MIT_ABSTAND_ODER_ZEILENWECHSEL(stelle));
  return faelle.map((fall, i) => ({ fall: `${kartenId} ${String(fall.breite)} px, ${wert}`, ...gemessen[i] }));
}

function befundeEinzeilig(gemessen, erwartet) {
  return gemessen.flatMap((m) => {
    if (!m.gefunden) return [`${m.fall}: die Stelle der Nummer fehlt`];
    const aus = [];
    if (m.gruppen.join(" ") !== erwartet) aus.push(`${m.fall}: sichtbar gegliedert als „${m.gruppen.join(" | ")}“, erwartet „${erwartet.split(" ").join(" | ")}“`);
    if (m.zeilen !== 1) aus.push(`${m.fall}: die Nummer steht auf ${String(m.zeilen)} Zeilen`);
    if (m.rechts > m.karte.rechts + 1 || m.links < m.karte.links - 1) aus.push(`${m.fall}: die Nummer reicht von ${String(Math.round(m.links))} bis ${String(Math.round(m.rechts))} px, die Karte von ${String(Math.round(m.karte.links))} bis ${String(Math.round(m.karte.rechts))} px`);
    return aus;
  });
}

test(`#8785 H4 K1: liefert get_agent_status number ${NUMMER}, zeigt die Statuskarte bei 320 und 420 px „${GEGLIEDERT}“ in einer Zeile innerhalb der Karte`, OPTIONS, async () => {
  assert.deepEqual(befundeEinzeilig(await zeigeNummer("agent-status", NUMMER), GEGLIEDERT), []);
});

test("#8881 K3: liefert get_agent_status die lange Nummer +491512345678939, steht sie in der Statuskarte bei 320 und 420 px in einer Zeile innerhalb der Karte", OPTIONS, async () => {
  assert.deepEqual(befundeEinzeilig(await zeigeNummer("agent-status", "+491512345678939"), "+49 151 234 567 89 39"), []);
});

test(`#8785 H4 K2: liefert list_calls die Gegenstelle ${NUMMER}, steht in der Liste bei 320 und 420 px „${GEGLIEDERT}“ in einer Zeile`, OPTIONS, async () => {
  assert.deepEqual(befundeEinzeilig(await zeigeNummer("calls", NUMMER), GEGLIEDERT), []);
});

test("#8785 H4 K2: ein Name als Gegenstelle bleibt in der Liste wörtlich stehen, eine leere Gegenstelle heißt „Unknown number“", OPTIONS, async () => {
  const name = "Zahnarztpraxis Dr. Mustermann";
  for (const m of await zeigeNummer("calls", name)) assert.equal(m.text, name, `${m.fall}: der Name wird nicht umgeschrieben`);
  for (const m of await zeigeNummer("calls", "")) assert.equal(m.text, "Unknown number", `${m.fall}: leere Gegenstelle`);
});

test("#8881 K4: ein Name mit Nummer als Gegenstelle bleibt in der Anrufliste bei 320 und 420 px innerhalb der Karte und bricht bei 320 px um", OPTIONS, async () => {
  const gemessen = await zeigeNummer("calls", "Zahnarztpraxis Mustermann +49 211 5550142");
  for (const m of gemessen) {
    assert.ok(m.gefunden, `${m.fall}: die Gegenstelle fehlt`);
    assert.ok(m.links >= m.karte.links - 1 && m.rechts <= m.karte.rechts + 1, `${m.fall}: der Text reicht von ${String(Math.round(m.links))} bis ${String(Math.round(m.rechts))} px, die Karte von ${String(Math.round(m.karte.links))} bis ${String(Math.round(m.karte.rechts))} px`);
  }
  const [schmal] = gemessen;
  assert.ok(schmal.zeilen > 1, `${schmal.fall}: der Text steht auf ${String(schmal.zeilen)} Zeile statt umzubrechen`);
});

for (const [roh, erwartet] of [
  [NUMMER, GEGLIEDERT],
  ["+493012345678", "+49 301 234 56 78"],
]) {
  test(`#8785 H4 K3: liefert get_call_status to ${roh}, zeigt die Anrufkarte unten „${erwartet}“ in einer Zeile links neben dem Knopf`, OPTIONS, async () => {
    const gemessen = await zeigeNummer("call", roh);
    const befunde = befundeEinzeilig(gemessen, erwartet);
    for (const m of gemessen) {
      if (!m.gefunden) continue;
      if (!m.knopf) {
        befunde.push(`${m.fall}: der Knopf „Cancel call“ ist nicht zu sehen`);
        continue;
      }
      const nebeneinander = m.oben < m.knopf.unten && m.knopf.oben < m.unten && m.rechts <= m.knopf.links + 0.5;
      if (!nebeneinander) befunde.push(`${m.fall}: Nummer ${JSON.stringify({ rechts: Math.round(m.rechts), oben: m.oben, unten: Math.round(m.unten) })}, Knopf ${JSON.stringify({ links: Math.round(m.knopf.links), oben: Math.round(m.knopf.oben), unten: Math.round(m.knopf.unten) })} – nicht in einer Zeile links daneben`);
    }
    assert.deepEqual(befunde, []);
  });
}

for (const roh of [NUMMER, "+491512345678939"]) {
  test(`#8785 H4 K4: liefert get_agent_number ${roh}, steht die große Nummer bei 320 und 420 px in einer Zeile in der Karte, höchstens ${String(GROESSTE_SCHRIFT_PX)} px groß und nicht kleiner als nötig`, OPTIONS, async () => {
    const gemessen = await zeigeNummer("my-number", roh);
    const befunde = gemessen.flatMap((m) => {
      if (!m.gefunden) return [`${m.fall}: die große Nummer fehlt`];
      const aus = [];
      if (m.zeilen !== 1) aus.push(`${m.fall}: die große Nummer steht auf ${String(m.zeilen)} Zeilen`);
      if (m.rechts > m.karte.rechts + 1 || m.links < m.karte.links - 1) aus.push(`${m.fall}: die Nummer endet bei ${String(Math.round(m.rechts))} px, die Karte bei ${String(Math.round(m.karte.rechts))} px`);
      if (m.schrift > GROESSTE_SCHRIFT_PX) aus.push(`${m.fall}: Schrift ${String(m.schrift)} px, höchstens ${String(GROESSTE_SCHRIFT_PX)} px`);
      const fuellung = (m.rechts - m.links) / m.innenBreite;
      if (m.schrift < GROESSTE_SCHRIFT_PX && fuellung < MINDESTFUELLUNG) aus.push(`${m.fall}: Schrift ${String(m.schrift)} px, die Nummer füllt nur ${String(Math.round(fuellung * 100))} % der Breite – kleiner als nötig`);
      return aus;
    });
    assert.deepEqual(befunde, []);
  });
}

test("#8785 H4 K5: dieselbe Nummer ist in Statuskarte, Nummernkarte, Anrufliste und Anrufkarte bei 320 und 420 px gleich gegliedert", OPTIONS, async () => {
  const abweichend = [];
  for (const kartenId of Object.keys(KARTEN)) {
    for (const [roh, erwartet] of GLIEDERUNG) {
      for (const m of await zeigeNummer(kartenId, roh)) {
        const gesehen = m.gefunden ? m.gruppen.join(" ") : "(fehlt)";
        if (gesehen !== erwartet) abweichend.push(`${m.fall}: „${gesehen}“, erwartet „${erwartet}“`);
      }
    }
  }
  assert.deepEqual(abweichend, [], "jede Karte gliedert eine Nummer gleich");
});
