import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser, warteBis } = await import("../pg-helpers.js");
const { poolAufPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { withFetch } = await import("../helpers.js");
const speicherDb = await pgliteAlsRolleOhneSuperuser();
poolAufPglite(speicherDb);
await import("../../src/store.js").then(oeffneSpeicherAn);
const { elevenlabsOutbound } = await import("../../src/elevenlabs/registry.ts");
const { beendeAnruf, ergebnisSchreiben, erzeugeTexte } = await import("../../src/anrufe/eingang.ts");

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MANDANT_PRAEFIX = "t_eltags_6184";
let nummer = 0;

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const terminateAndBillCall = async ({ persistEnd, bill }) => {
  await persistEnd();
  await bill();
};

async function polle(t, transcript) {
  nummer += 1;
  const mandant = `${MANDANT_PRAEFIX}_${nummer}`;
  await speicherDb.query(`SELECT set_config('app.current_tenant', $1, false)`, [mandant]);
  await speicherDb.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [mandant]);
  const pgStore = makePgStoreMitSperre(runnerFuer(speicherDb));
  await pgStore.init();
  const store = { ...pgStore, leitungsplaetze: { freigeben: () => {} }, releaseOutboundReserve: async () => {}, recordUsageEventBestaetigt: async () => {} };
  const call = store.createCall({ direction: "outbound", from: "+4930555006184", to: "+4915112346184", goal: "Test", tenantId: mandant });
  call.elevenlabsConversationId = `conv_eltags_${nummer}`;
  await store.persistCall(call.id);
  await store.markAnswered(call.id);
  const fixture = { conversation_id: call.elevenlabsConversationId, status: "done", transcript, metadata: { call_duration_secs: 5 }, analysis: null };
  let beendet = false;
  const abrechnung = new EventEmitter();
  const el = elevenlabsOutbound().makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: { apiKey: "test-key", apiBase: "https://el.test", resultPollMs: 5 } }),
    beendeAnruf,
    ergebnisSchreiben,
    terminateAndBillCall,
    billThunk: () => () => {
      beendet = true;
      abrechnung.emit("aenderung");
    },
    finishCall: () => {},
  });
  const zeilen = [];
  const original = console.error;
  console.error = (...teile) => zeilen.push(teile.map(String).join(" "));
  try {
    await withFetch(
      async () => ({ ok: true, status: HTTP_OK, json: async () => fixture }),
      async () => {
        await el.abfrageDurchLauf(call.id);
        await warteBis(t, { quellen: [abrechnung] }, () => beendet);
      },
    );
  } finally {
    console.error = original;
  }
  return { zeilen: zeilen.filter((zeile) => zeile.startsWith("[el-tags]")), zaehlung: (await store.leseCall(call.id)).elDetectorCounts };
}

test("ein einziger gesprochener Klammer-Ausdruck des Agenten wird gezaehlt und als [el-tags]-Zeile gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { zeilen, zaehlung } = await polle(t, [
    { role: "agent", message: "Guten Tag. [calm] Ich rufe an." },
    { role: "user", message: "Ja bitte." },
  ]);
  assert.equal(zeilen.length, 1);
  assert.match(zeilen[0], /treffer=1\b/);
  assert.ok(zeilen[0].includes("marken=[calm]"));
  assert.equal(zaehlung.elTags, 1);
});

test("Klammern der Gegenseite und Gespraech ohne Klammern werden nicht gemeldet, der Zaehler bleibt 0", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { zeilen, zaehlung } = await polle(t, [
    { role: "agent", message: "Guten Tag, ich rufe an." },
    { role: "user", message: "[lacht] ja klar" },
  ]);
  assert.deepEqual(zeilen, []);
  assert.equal(zaehlung.elTags, 0);
});
