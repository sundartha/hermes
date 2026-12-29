import assert from "node:assert/strict";
import { test } from "node:test";

import { mitschreibenderRunner, zugriffeDerAbfragen } from "../gemeinsam/abfrageplan.js";
import { makePgStore, neueHermesDatenbank } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 180_000 };
const ANRUFE_SAEEN = `INSERT INTO call (id, tenant_id, twilio_sid, stream_token, elevenlabs_conversation_id, from_e164, to_e164, direction, status, started_at)
  SELECT 'anruf-' || n, 'kunde-' || (n % 20), 'anbieter-' || n, 'strom-' || n, 'gespraech-' || n, '+4930' || (10000000 + n), '+4989' || (10000000 + n), 'outbound',
    CASE WHEN n <= 500 THEN 'active' ELSE 'completed' END, '2026-12-22T12:00:00.000Z'
  FROM generate_series(1, 20000) AS n`;

const SUCHEN = [
  {
    suche: "der laufende Anruf zu einem Token",
    lesen: (store) => store.aktiveAnrufeMitSchluessel("streamToken", "strom-7"),
    gefunden: (anrufe) => assert.deepEqual(anrufe.map(({ id }) => id), ["anruf-7"]),
    indizes: ["call_stream_token_idx"],
  },
  {
    suche: "der laufende Anruf zu einer Gesprächskennung",
    lesen: (store) => store.aktiveAnrufeMitSchluessel("konversation", "gespraech-7"),
    gefunden: (anrufe) => assert.deepEqual(anrufe.map(({ id }) => id), ["anruf-7"]),
    indizes: ["call_elevenlabs_conversation_id_idx"],
  },
  {
    suche: "ein anderer Anruf mit derselben Gesprächskennung",
    lesen: (store) => store.anderesAnrufMitKonversation("anruf-8", "gespraech-7"),
    gefunden: (belegt) => assert.equal(belegt, true),
    indizes: ["call_elevenlabs_conversation_id_idx"],
  },
  {
    suche: "ein laufender Anruf mit einer bestimmten Nummer",
    lesen: (store) => store.numberHasActiveCall("+498910000007"),
    gefunden: (belegt) => assert.equal(belegt, true),
    indizes: ["call_aktiv_from_e164_idx", "call_aktiv_to_e164_idx"],
  },
  {
    suche: "der Anruf zu einer Anruf-Id",
    lesen: (store) => store.leseCall("anruf-7"),
    gefunden: (anruf) => assert.equal(anruf?.id, "anruf-7"),
    indizes: ["call_pkey", "call_twilio_sid_idx"],
  },
  {
    suche: "der Anruf zu einer Anbieterkennung",
    lesen: (store) => store.leseCall("anbieter-7"),
    gefunden: (anruf) => assert.equal(anruf?.id, "anruf-7"),
    indizes: ["call_pkey", "call_twilio_sid_idx"],
  },
  {
    suche: "der Anruf eines Kunden zu einer Anbieterkennung",
    lesen: (store) => store.leseCall("anbieter-7", { mandant: "kunde-7" }),
    gefunden: (anruf) => assert.equal(anruf?.id, "anruf-7"),
    indizes: ["call_pkey", "call_twilio_sid_idx"],
  },
  {
    suche: "die Ansicht eines Anrufs für seinen Kunden zu einer Anbieterkennung",
    lesen: (store) => store.anrufFuerAnsicht("anbieter-7", { mandant: "kunde-7" }),
    gefunden: (anruf) => assert.equal(anruf?.id, "anruf-7"),
    indizes: ["call_pkey", "call_twilio_sid_idx"],
  },
];

test("Bei 20.000 Anrufen findet Hermes jeden gesuchten Anruf über den passenden Index, ohne alle Anrufe zu lesen", ZEITGRENZE, async (t) => {
  const db = await neueHermesDatenbank();
  await db.query("INSERT INTO tenant (id, status) SELECT 'kunde-' || n, 'active' FROM generate_series(0, 19) AS n");
  await db.query(ANRUFE_SAEEN);
  await db.query("DELETE FROM anruf_schluessel");
  await db.query("ANALYZE call");
  const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
  const store = makePgStore(runner);

  for (const { suche, lesen, gefunden, indizes } of SUCHEN)
    await t.test(`Gesucht: ${suche}`, async () => {
      const { ergebnis, abfragen } = await gesendeteAbfragen(() => lesen(store));
      gefunden(ergebnis);
      const zugriffe = await zugriffeDerAbfragen(db, abfragen, "call");
      const zugriffeDerSuche = zugriffe.slice(0, indizes.length).map(({ index }) => index);
      assert.deepEqual(zugriffeDerSuche.toSorted(), indizes, "Indizes der Suche");
    });
});
