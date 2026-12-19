import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { isoVor } from "../_iel-inbound-harness.js";
import { seedCall, seedState } from "../helpers.js";
import { legeMandantAn, makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";
import { starteAttrappe } from "../anrufe/attrappen-server.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MS_JE_MINUTE = 60_000;
const MANDANT = "tenant_ende_bucht";
const ANGENOMMEN = "2026-12-01T10:00:00.000Z";
const UNLESBAR = "kein-zeitpunkt";
const EIN_ENDE_SPAETER = "2026-12-01T10:30:00.000Z";

const EREIGNISSE_SQL = `SELECT id, kind, call_id, quantity::int AS quantity, cost_cents::int AS cost_cents,
  occurred_at, stripe_meter_sent FROM usage_event WHERE call_id = $1 ORDER BY id`;
const ANRUF_SQL = "SELECT status, answered_at, ended_at, billed_at FROM call WHERE id = $1";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";

const EREIGNIS_STOERUNG = [
  `CREATE FUNCTION ereignis_abgelehnt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Nutzungsereignis abgelehnt'; END $$`,
  "CREATE TRIGGER ereignis_abgelehnt BEFORE INSERT ON usage_event FOR EACH ROW EXECUTE FUNCTION ereignis_abgelehnt()",
];
const EREIGNIS_HEILUNG = "DROP TRIGGER ereignis_abgelehnt ON usage_event";

const nachSekunden = (iso, sekunden) => new Date(Date.parse(iso) + sekunden * 1000).toISOString();

const minutenEreignis = ({ callId, angenommen, minuten }) => ({
  id: `ue_voice_${callId}`,
  kind: "voice_minute",
  call_id: callId,
  quantity: minuten,
  cost_cents: 0,
  occurred_at: angenommen,
  stripe_meter_sent: false,
});

const spiegelEreignis = ({ callId, angenommen, minuten }) => ({
  id: `ue_voice_${callId}`,
  tenantId: MANDANT,
  callId,
  kind: "voice_minute",
  quantity: minuten,
  costCents: 0,
  occurredAt: angenommen,
  stripeMeterSent: false,
});

async function speicherMitMandant() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  await store.drainFlushes();
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  const lies = async (sql, werte) => (await db.query(sql, werte)).rows;
  return {
    store,
    db,
    ereignisse: (callId) => lies(EREIGNISSE_SQL, [callId]),
    anruf: async (callId) => (await lies(ANRUF_SQL, [callId]))[0],
    spiegel: (callId) => {
      const { usageEvents } = store.load();
      return usageEvents
        .filter((ereignis) => ereignis.callId === callId)
        .map(({ id, tenantId, kind, quantity, costCents, occurredAt, stripeMeterSent }) => ({
          id,
          tenantId,
          callId,
          kind,
          quantity,
          costCents,
          occurredAt,
          stripeMeterSent,
        }));
    },
  };
}

async function laufenderAnruf(speicher, { angenommen = ANGENOMMEN } = {}) {
  const call = speicher.store.createCall({
    direction: "outbound",
    from: "+4915112345678",
    to: "+4915199999999",
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
  });
  if (angenommen) call.answeredAt = angenommen;
  await speicher.store.persistCall(call.id);
  await speicher.store.drainFlushes();
  return call.id;
}

const ENDE_WEGE = [
  {
    name: "setCallEndedAt",
    beende: (store, callId, ende) => store.setCallEndedAt(callId, "completed", ende),
  },
  {
    name: "beendeAnrufEinmal",
    beende: (store, callId, ende) =>
      store.beendeAnrufEinmal(callId, {
        status: "failed",
        grund: "max-duration-cap",
        endedAt: ende,
      }),
  },
  {
    name: "beendeAnrufMitGrund",
    beende: (store, callId, ende) =>
      store.beendeAnrufMitGrund(callId, "completed", { endedAt: ende, grund: "budget-exhausted" }),
  },
];

describe("Das Speicher-Ende eines abgehobenen Anrufs bucht seine Minuten in derselben Anweisung", () => {
  for (const { name, beende } of ENDE_WEGE) {
    test(`${name}: 61 s Gespräch stehen mit dem Ende als genau ein Ereignis ue_voice_<id> mit 2 Minuten in Tabelle und Spiegel`, async () => {
      const speicher = await speicherMitMandant();
      const callId = await laufenderAnruf(speicher);

      await beende(speicher.store, callId, nachSekunden(ANGENOMMEN, 61));

      const erwartet = { callId, angenommen: ANGENOMMEN, minuten: 2 };
      assert.notEqual((await speicher.anruf(callId)).status, "active");
      assert.deepEqual(
        await speicher.ereignisse(callId),
        [minutenEreignis(erwartet)],
        "das Ende schreibt im selben Schritt das Ereignis voice_minute, ohne auf den Abschluss zu warten",
      );
      assert.deepEqual(
        speicher.spiegel(callId),
        [spiegelEreignis(erwartet)],
        "das Ereignis steht mit dem Ende auch im Spiegel",
      );
      assert.equal(
        (await speicher.anruf(callId)).billed_at,
        null,
        "billed_at bleibt dem Abschluss vorbehalten",
      );
    });
  }

  test("endCallRecord: das Ende zur aktuellen Zeit bucht die aufgerundete Dauer zwischen gespeichertem Abheben und gespeichertem Ende", async () => {
    const speicher = await speicherMitMandant();
    const angenommen = isoVor(61);
    const callId = await laufenderAnruf(speicher, { angenommen });

    await speicher.store.endCallRecord(callId, "completed");

    const zeile = await speicher.anruf(callId);
    const minuten = Math.ceil(
      (Date.parse(zeile.ended_at) - Date.parse(zeile.answered_at)) / MS_JE_MINUTE,
    );
    assert.deepEqual(await speicher.ereignisse(callId), [
      minutenEreignis({ callId, angenommen, minuten }),
    ]);
  });

  const DAUERN = [
    { sekunden: 1, minuten: 1 },
    { sekunden: 60, minuten: 1 },
    { sekunden: 61, minuten: 2 },
    { sekunden: 300, minuten: 5 },
  ];
  for (const { sekunden, minuten } of DAUERN) {
    test(`${sekunden} s Gespräch werden beim Ende auf ${minuten} volle Minuten aufgerundet`, async () => {
      const speicher = await speicherMitMandant();
      const callId = await laufenderAnruf(speicher);

      await speicher.store.setCallEndedAt(callId, "completed", nachSekunden(ANGENOMMEN, sekunden));

      assert.deepEqual(
        (await speicher.ereignisse(callId)).map((zeile) => zeile.quantity),
        [minuten],
      );
    });
  }

  test("Ein zweites Ende desselben Anrufs bucht nichts dazu und ändert weder Menge noch Ende", async () => {
    const speicher = await speicherMitMandant();
    const callId = await laufenderAnruf(speicher);
    const ende = nachSekunden(ANGENOMMEN, 61);
    await speicher.store.setCallEndedAt(callId, "completed", ende);

    await speicher.store.setCallEndedAt(callId, "failed", EIN_ENDE_SPAETER);
    await speicher.store.beendeAnrufEinmal(callId, {
      status: "failed",
      grund: "max-duration-cap",
      endedAt: EIN_ENDE_SPAETER,
    });

    const erwartet = { callId, angenommen: ANGENOMMEN, minuten: 2 };
    assert.deepEqual(await speicher.ereignisse(callId), [minutenEreignis(erwartet)]);
    assert.deepEqual(speicher.spiegel(callId), [spiegelEreignis(erwartet)]);
    assert.deepEqual(
      {
        status: (await speicher.anruf(callId)).status,
        ende: (await speicher.anruf(callId)).ended_at,
      },
      { status: "completed", ende },
    );
  });

  test("Das spätere Erfassen derselben Kennung durch den Abschluss legt kein zweites Ereignis an und ändert die Menge nicht", async () => {
    const speicher = await speicherMitMandant();
    const callId = await laufenderAnruf(speicher);
    await speicher.store.setCallEndedAt(callId, "completed", nachSekunden(ANGENOMMEN, 61));

    speicher.store.recordUsageEvent({
      id: `ue_voice_${callId}`,
      tenantId: MANDANT,
      callId,
      kind: "voice_minute",
      quantity: 7,
      costCents: 0,
      occurredAt: ANGENOMMEN,
    });
    await speicher.store.drainFlushes();

    const erwartet = { callId, angenommen: ANGENOMMEN, minuten: 2 };
    assert.deepEqual(await speicher.ereignisse(callId), [minutenEreignis(erwartet)]);
    assert.deepEqual(speicher.spiegel(callId), [spiegelEreignis(erwartet)]);
  });
});

describe("Ein Ende ohne buchbare Dauer wird gespeichert, ohne ein Ereignis zu schreiben", () => {
  const FAELLE = [
    { name: "ohne gespeicherte Abhebezeit", angenommen: null, ende: nachSekunden(ANGENOMMEN, 61) },
    { name: "ohne Dauer (Abheben = Ende)", angenommen: ANGENOMMEN, ende: ANGENOMMEN },
    { name: "mit nicht lesbarem Ende", angenommen: ANGENOMMEN, ende: UNLESBAR },
  ];
  for (const { name, angenommen, ende } of FAELLE) {
    test(`Anruf ${name}: das Ende ist gespeichert und es gibt kein Ereignis`, async () => {
      const speicher = await speicherMitMandant();
      const callId = await laufenderAnruf(speicher, { angenommen });

      await speicher.store.setCallEndedAt(callId, "completed", ende);

      assert.deepEqual(await speicher.ereignisse(callId), []);
      assert.deepEqual(speicher.spiegel(callId), []);
      const zeile = await speicher.anruf(callId);
      assert.deepEqual(
        { status: zeile.status, ende: zeile.ended_at },
        { status: "completed", ende },
      );
    });
  }

  test("Anruf mit nicht lesbarer Abhebezeit in der Zeile: das Ende ist gespeichert und es gibt kein Ereignis", async () => {
    const speicher = await speicherMitMandant();
    const callId = await laufenderAnruf(speicher);
    await speicher.db.query("UPDATE call SET answered_at = $2 WHERE id = $1", [callId, UNLESBAR]);
    const ende = nachSekunden(ANGENOMMEN, 61);

    await speicher.store.setCallEndedAt(callId, "completed", ende);

    assert.deepEqual(await speicher.ereignisse(callId), []);
    const zeile = await speicher.anruf(callId);
    assert.deepEqual({ status: zeile.status, ende: zeile.ended_at }, { status: "completed", ende });
  });
});

test("Lehnt die Datenbank das Ereignis ab, wird auch das Ende nicht gespeichert; nach der Heilung bucht das nächste Ende genau ein Ereignis", async () => {
  const speicher = await speicherMitMandant();
  const callId = await laufenderAnruf(speicher);
  for (const anweisung of EREIGNIS_STOERUNG) await speicher.db.exec(anweisung);
  const ende = nachSekunden(ANGENOMMEN, 61);

  await Promise.resolve(speicher.store.setCallEndedAt(callId, "completed", ende)).catch(
    () => undefined,
  );

  const gestoert = await speicher.anruf(callId);
  assert.deepEqual(
    { status: gestoert.status, ende: gestoert.ended_at },
    { status: "active", ende: null },
    "ohne gespeichertes Ereignis bleibt der Anruf aktiv und zählt in den Restminuten als laufend",
  );
  assert.deepEqual(await speicher.ereignisse(callId), []);
  assert.deepEqual(speicher.spiegel(callId), []);

  await speicher.db.exec(EREIGNIS_HEILUNG);
  await speicher.store.setCallEndedAt(callId, "completed", ende);

  assert.deepEqual(await speicher.ereignisse(callId), [
    minutenEreignis({ callId, angenommen: ANGENOMMEN, minuten: 2 }),
  ]);
  assert.equal((await speicher.anruf(callId)).status, "completed");
});

const WAECHTER = [
  "CREATE TABLE ende_ohne_minute (call_id text NOT NULL)",
  `CREATE FUNCTION ende_ohne_minute_merken() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
  BEGIN
    IF NEW.answered_at IS NOT NULL AND NEW.ended_at > NEW.answered_at
      AND NOT EXISTS (SELECT 1 FROM usage_event WHERE id = 'ue_voice_' || NEW.id) THEN
      INSERT INTO ende_ohne_minute (call_id) VALUES (NEW.id);
    END IF;
    RETURN NULL;
  END $$`,
  `CREATE CONSTRAINT TRIGGER ende_ohne_minute AFTER UPDATE ON call DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.status = 'active' AND NEW.status <> 'active') EXECUTE FUNCTION ende_ohne_minute_merken()`,
  "UPDATE call SET call_control_id = 'bein_' || id",
].map((text) => ({ text, werte: [] }));
const OHNE_MINUTE_SQL = "SELECT call_id FROM ende_ohne_minute WHERE call_id = $1";

const STATUS_MELDUNG = "call_ende_status_meldung";
const AUFLEGEN_API = "call_ende_auflegen_api";
const FRISTEN_TAKT = "call_ende_fristen_takt";
const HOECHSTDAUER_S = 60;
const LANGE_FRIST_S = 3600;
const ABGELAUFEN_SEIT = "2026-12-18T09:00:00.000Z";

describe("Auf jedem Weg, auf dem ein Anruf endet, steht beim Festschreiben des Endes schon sein Minuten-Ereignis", () => {
  let anbieter;
  let srv;

  before(async () => {
    anbieter = await starteAttrappe((req, res) => {
      req.resume();
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { result: "ok" } }));
    });
    const laufend = (id, abgehobenVorS) =>
      seedCall({
        id,
        provider: "telnyx",
        startedAt: isoVor(abgehobenVorS),
        answeredAt: isoVor(abgehobenVorS),
        maxDurationS: LANGE_FRIST_S,
      });
    srv = await starteHermesAufPglite({
      env: {
        FAKE_ORIGINATE: "true",
        FRISTEN_TAKT_MS: "40",
        TELNYX_API_BASE: anbieter.url,
        TELNYX_API_KEY: "test",
      },
      seed: seedState({
        calls: [
          laufend(STATUS_MELDUNG, 61),
          laufend(AUFLEGEN_API, 61),
          seedCall({
            id: FRISTEN_TAKT,
            provider: "telnyx",
            startedAt: ABGELAUFEN_SEIT,
            answeredAt: ABGELAUFEN_SEIT,
            maxDurationS: HOECHSTDAUER_S,
          }),
        ],
      }),
      vorStart: WAECHTER,
    });
  });

  after(async () => {
    await srv?.stop();
    await anbieter?.close();
  });

  const zeile = async (callId) => (await srv.sql(ANRUF_SQL, [callId])).rows[0];
  const beendet = (t, callId) =>
    srv.warteBis(t, async () => (await zeile(callId)).status !== "active");

  async function genauEinEreignisZumEnde(callId) {
    const { answered_at: angenommen, ended_at: ende } = await zeile(callId);
    const minuten = Math.ceil((Date.parse(ende) - Date.parse(angenommen)) / MS_JE_MINUTE);
    assert.deepEqual(
      (await srv.sql(OHNE_MINUTE_SQL, [callId])).rows,
      [],
      "beim Festschreiben des Endes fehlte das Ereignis voice_minute",
    );
    assert.deepEqual((await srv.sql(EREIGNISSE_SQL, [callId])).rows, [
      minutenEreignis({ callId, angenommen, minuten }),
    ]);
  }

  test(
    "Status-Meldung completed des Anbieters (ausgehend)",
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${STATUS_MELDUNG}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ CallStatus: "completed" }).toString(),
      });
      assert.equal(antwort.status, HTTP_OK);
      await beendet(t, STATUS_MELDUNG);

      await genauEinEreignisZumEnde(STATUS_MELDUNG);
    },
  );

  test("Auflegen über die API", { timeout: ZEITGRENZE_MS }, async (t) => {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${AUFLEGEN_API}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.deepEqual(await antwort.json(), { status: "cancelled" });
    await beendet(t, AUFLEGEN_API);

    await genauEinEreignisZumEnde(AUFLEGEN_API);
  });

  test(
    "Fristen-Takt beendet einen abgelaufenen Anruf, den eine andere Instanz gestartet hat",
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      await beendet(t, FRISTEN_TAKT);

      await genauEinEreignisZumEnde(FRISTEN_TAKT);
      const { answered_at: angenommen } = await zeile(FRISTEN_TAKT);
      assert.deepEqual(
        (await srv.sql(EREIGNISSE_SQL, [FRISTEN_TAKT])).rows.map((ereignis) => ereignis.quantity),
        [1],
        `${angenommen}: 60 s Höchstdauer sind genau 1 Minute`,
      );
    },
  );
});
