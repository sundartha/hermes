import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser, warteBis } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { withFetch } = await import("../helpers.js");
const speicherDb = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(speicherDb);
await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { elevenlabsOutbound } = await import("../../src/elevenlabs/registry.ts");
const { beendeAnruf, erzeugeTexte, makeSpeicherTexteErzeugt } = await import("../../src/anrufe/eingang.ts");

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

async function polle(t, transcript, analysis = null) {
  nummer += 1;
  const mandant = `${MANDANT_PRAEFIX}_${nummer}`;
  await speicherDb.query(`SELECT set_config('app.current_tenant', $1, false)`, [mandant]);
  await speicherDb.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [mandant]);
  const pgStore = makePgStoreMitSperre(runnerFuer(speicherDb));
  await pgStore.init();
  const store = { ...pgStore, releaseOutboundReserve: async () => {}, recordUsageEventBestaetigt: async () => {} };
  const call = store.createCall({ direction: "outbound", from: "+4930555006184", to: "+4915112346184", goal: "Test", tenantId: mandant });
  call.elevenlabsConversationId = `conv_eltags_${nummer}`;
  await store.persistCall(call.id);
  await store.markAnswered(call.id);
  const fixture = { conversation_id: call.elevenlabsConversationId, status: "done", transcript, metadata: { call_duration_secs: 5 }, analysis };
  let beendet = false;
  const abrechnung = new EventEmitter();
  const el = elevenlabsOutbound().makeElevenLabsOutbound({
    texte: erzeugeTexte(makeSpeicherTexteErzeugt()),
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: { apiKey: "test-key", apiBase: "https://el.test", resultPollMs: 5 } }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall,
    billThunk: () => () => {
      beendet = true;
      abrechnung.emit("aenderung");
    },
    finishCall: () => {},
  });
  await withFetch(
    async () => ({ ok: true, status: HTTP_OK, json: async () => fixture }),
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [abrechnung] }, () => beendet);
    },
  );
  const gespeichert = await store.leseCall(call.id);
  return {
    zaehlung: gespeichert.elDetectorCounts,
    gespeicherteTexte: [...gespeichert.transcript.map((eintrag) => eintrag.text), gespeichert.summary].filter(Boolean),
  };
}

const KLAMMER_AUSDRUCK = /\[[^\]]*\]/;
const GESPRAECH_MIT_BETONUNG = [
  { role: "agent", message: "Guten Tag. [warmly] Ich rufe an." },
  { role: "user", message: "Ja bitte." },
];
const KURZFASSUNG_MIT_BETONUNG = { transcript_summary: "[warmly] Der Termin ist bestaetigt." };

test("spricht der Agent eine Betonungsmarke aus, zaehlt der Anruf sie einmal, und im gespeicherten Gespraech steht sie nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { zaehlung, gespeicherteTexte } = await polle(t, GESPRAECH_MIT_BETONUNG, KURZFASSUNG_MIT_BETONUNG);
  assert.equal(zaehlung.elTags, 1);
  assert.equal(gespeicherteTexte.length, GESPRAECH_MIT_BETONUNG.length, "gespeichert sind die Zeilen des Gespraechs, nicht die Kurzfassung von ElevenLabs");
  for (const text of gespeicherteTexte) assert.doesNotMatch(text, KLAMMER_AUSDRUCK);
});

test("Klammern der Gegenseite zaehlen nicht als Betonungsmarken des Agenten, der Zaehler bleibt 0", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { zaehlung } = await polle(t, [
    { role: "agent", message: "Guten Tag, ich rufe an." },
    { role: "user", message: "[lacht] ja klar" },
  ]);
  assert.equal(zaehlung.elTags, 0);
});
