import assert from "node:assert/strict";
import { test } from "node:test";

import * as auftragsModul from "../../src/elevenlabs/anrufstart-auftrag.ts";
import { seedState } from "../helpers.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/testdatenbank-bestand.js";
import { kundeKommtVomTestSelbst } from "../helpers/mandant-aufloesen.js";

const { ANRUFSTART_AUSGANG, ANRUFSTART_GRUND, makeAnrufstartAuftrag } = auftragsModul;

const ANGELEGT_MS = Date.parse("2026-11-18T10:00:00.000Z");
const CALL_ID = "call_marker_1";
const MANDANT = "t_marker";

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

const call = {
  id: CALL_ID,
  tenantId: MANDANT,
  to: "+4915112340077",
  status: "active",
  startedAt: new Date(ANGELEGT_MS).toISOString(),
};

await saeeBestand(db, seedState({ tenants: [{ id: MANDANT, status: "active" }], calls: [{ ...call, direction: "outbound" }] }));

function aufbau({ markerFehler = null } = {}) {
  const spur = [];
  const marker = speicher.anrufstartMarker;
  const auftrag = makeAnrufstartAuftrag({
    store: {
      leseCall: async () => call,
      load: () => ({ calls: [call] }),
      anderesAnrufMitKonversation: async () => false,
      anrufstartMarker: markerFehler
        ? {
            setze: async () => {
              throw markerFehler;
            },
            lies: marker.lies,
          }
        : marker,
    },
    starte: async () => spur.push("starte"),
    anbieterGespraeche: { liste: async () => ({ conversations: [], has_more: false }), hole: async () => null },
    haltAnrufStartFest: () => spur.push("festgehalten"),
    beendeStartUnklar: async () => spur.push("unklar"),
    sperren: { eingefroren: () => false, pausiert: () => false, abgebrochen: () => false },
    beendeOhneWahl: async (callId, grund) => spur.push(`ohne-wahl:${callId}:${grund}`),
    armeTimer: () => spur.push("timer"),
    mandantenToken: () => "token",
    jetztMs: () => ANGELEGT_MS,
  });
  return { spur, auftrag };
}

test("Marker-Fehler: der benannte Grund ist marker-nicht-gesetzt", () => {
  assert.deepEqual(ANRUFSTART_GRUND, { MARKER_FEHLT: "marker-nicht-gesetzt" });
});

test("Marker-Fehler: scheitert das Setzen des Markers, endet der Anruf ohne Wahl und der Fehler bleibt sichtbar", async () => {
  const bau = aufbau({ markerFehler: new Error("Datenbank antwortet nicht") });
  await assert.rejects(bau.auftrag({ payload: { callId: CALL_ID } }), /Datenbank antwortet nicht/);
  assert.deepEqual(bau.spur, [`ohne-wahl:${CALL_ID}:${"marker-nicht-gesetzt"}`]);
});

test("Marker-Fehler: ohne Fehler wird der Marker gesetzt und genau einmal gewaehlt", async () => {
  const bau = aufbau();
  assert.equal(await bau.auftrag({ payload: { callId: CALL_ID } }), ANRUFSTART_AUSGANG.GESTARTET);
  assert.deepEqual(bau.spur, ["starte", "timer"]);
});

const HTTP_UNAVAILABLE = 503;
const ANBIETER_VOLL = "anbieter_voll";
const DIENSTE_OHNE_BELANG = [
  "callFinish lifecycle provisioning ttsStore directiveSynth voiceRender messaging",
  "elevenLabsOutbound inboundBridges consultDelivery durableAuditFor",
].flatMap((zeile) => zeile.split(" "));

const leererDienst = new Proxy(function leererDienst() {}, {
  get: (_ziel, name) => (name === "then" ? undefined : leererDienst),
  apply: () => leererDienst,
});

async function appAufTestdatenbank(t, abhaengigkeiten) {
  const { buildApp } = await import("../../src/app.js");
  const { mitTexterzeugung } = await import("../helpers/texterzeugung.js");
  const { mitAbrechnungsverfolgung } = await import("../helpers/abrechnungsverfolgung.js");
  const { app } = await buildApp(
    mitAbrechnungsverfolgung(
      mitTexterzeugung({
        ...Object.fromEntries(DIENSTE_OHNE_BELANG.map((name) => [name, leererDienst])),
        ...abhaengigkeiten,
      }),
    ),
  );
  const server = await new Promise((fertig) => {
    const lauscht = app.listen(0, "127.0.0.1", () => fertig(lauscht));
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}
const festerKontext = {
  name: "fester-kontext",
  run: (ctx) => {
    Object.assign(ctx, {
      requestedBy: "owner",
      tenantId: MANDANT,
      mandate: null,
      context: null,
      fromNumber: "+4930123456",
      outboundProvider: "telnyx",
      numberRecord: null,
      reserveCents: 0,
      maxDur: 60,
    });
    return null;
  },
};

test("Anrufstart ohne Orchestrator: bei voller Plattform antwortet POST /api/calls 503 und der Anruf endet ohne Wahl mit not-placed:warteschlange", async (t) => {
  const { abrufMitFrist } = await import("../gemeinsam/antwortfrist.mjs");
  const { config } = await import("../../src/config.ts");
  const gewaehlt = [];
  const gruende = [];
  const store = {
    ...speicher,
    beendeAnrufEinmal: async (callId, ende) => {
      gruende.push(ende.grund);
      return speicher.beendeAnrufEinmal(callId, ende);
    },
    leitungsplaetze: { ...speicher.leitungsplaetze, pruefenAusgehend: async () => ANBIETER_VOLL },
  };
  const basis = await appAufTestdatenbank(t, {
    config,
    store,
    audit: () => {},
    provisioning: undefined,
    outboundGates: [festerKontext],
    callQuotaDenial: () => null,
    requestTenant: () => MANDANT,
    requireTenant: () => MANDANT,
    mandantAufloesen: kundeKommtVomTestSelbst,
    vorspannAblauf: { pruefe: async () => ({}), waehle: async (a) => gewaehlt.push(a) },
  });
  const antwort = await abrufMitFrist(`${basis}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: "+4915112340077", objective: "Tisch fuer zwei reservieren", opening_sentence: "Es geht um Folgendes: Tisch fuer zwei reservieren." }),
  });
  assert.equal(antwort.status, HTTP_UNAVAILABLE);
  assert.deepEqual(gruende, ["not-placed:warteschlange"]);
  assert.deepEqual(gewaehlt, []);
});
