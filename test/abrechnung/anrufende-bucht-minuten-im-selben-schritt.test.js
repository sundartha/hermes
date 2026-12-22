import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { isoVor } from "../_iel-inbound-harness.js";
import { seedCall, seedState } from "../helpers.js";
import { TELNYX_GAP10_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import {
  legeMandantAn,
  makePgStoreMitSperre,
  makePgTestStore,
  starteHermesAufPglite,
  warteBis,
} from "../pg-helpers.js";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { mitDatenbankVorDemStart } from "../anrufe/zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MS_JE_MINUTE = 60_000;
const MANDANT = "tenant_ende_bucht";
const ANGENOMMEN = "2026-12-01T10:00:00.000Z";
const UNLESBAR = "kein-zeitpunkt";
const OHNE_ZONE_ANGENOMMEN = "2026-12-01T10:00:00.000";
const OHNE_ZONE_ENDE = "2026-12-01T10:01:01.000";
const EIN_ENDE_SPAETER = "2026-12-01T10:30:00.000Z";

const EREIGNISSE_SQL = `SELECT id, kind, call_id, quantity::int AS quantity, cost_cents::int AS cost_cents,
  occurred_at, stripe_meter_sent FROM usage_event WHERE call_id = $1 ORDER BY id`;
const ANRUF_SQL = "SELECT status, answered_at, ended_at, billed_at FROM call WHERE id = $1";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const VORHANDENER_ANRUF = "call_ende_bucht_schon_vorhanden";
const VORHANDENE_BEENDETE_ZEILE_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
    started_at, answered_at, ended_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_schon_vorhanden', 'outbound', 'completed', '+4915112345678', '+4915199999999', 'Test',
    $3, $3, $4, 600, 'telnyx')`;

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

function spiegelVon(store, callId) {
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
}

async function speicherMitMandant() {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  await store.drainFlushes();
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  const lies = async (sql, werte) => (await db.query(sql, werte)).rows;
  return {
    store,
    db,
    runner,
    ereignisse: (callId) => lies(EREIGNISSE_SQL, [callId]),
    anruf: async (callId) => (await lies(ANRUF_SQL, [callId]))[0],
    spiegel: (callId) => spiegelVon(store, callId),
  };
}

async function zweiteInstanz(speicher) {
  const zweite = makePgStoreMitSperre(speicher.runner);
  await zweite.init();
  await speicher.db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  return zweite;
}

async function schonBeendetAngelegterAnruf(speicher, { angenommen, ende, id }) {
  const call = speicher.store.createCall({
    id,
    direction: "outbound",
    from: "+4915112345678",
    to: "+4915199999999",
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
  });
  Object.assign(call, { status: "completed", answeredAt: angenommen, endedAt: ende });
  await assert.doesNotReject(
    speicher.store.persistCall(call.id),
    "ein schon beendeter Anruf lässt sich in die Datenbank einfügen",
  );
  await speicher.store.drainFlushes();
  return call.id;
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

describe("Die Menge beim Ende ist auf volle Minuten aufgerundet und stimmt mit der Datenbank überein", () => {
  const MINUTENGRENZE = [
    {
      name: "Bruchteile unter einer Millisekunde zählen nicht: 60 s und 0,8 ms sind 1 Minute",
      angenommen: "2026-12-01T10:00:00.000100Z",
      ende: "2026-12-01T10:01:00.000900Z",
      minuten: 1,
    },
    {
      name: "knapp unter einer Minute mit Mikrosekunden sind 1 Minute",
      angenommen: "2026-12-01T10:00:00.000900Z",
      ende: "2026-12-01T10:01:00.000100Z",
      minuten: 1,
    },
    {
      name: "eine Millisekunde über einer Minute sind 2 Minuten",
      angenommen: "2026-12-01T10:00:00.000999Z",
      ende: "2026-12-01T10:01:00.001000Z",
      minuten: 2,
    },
  ];
  for (const { name, angenommen, ende, minuten } of MINUTENGRENZE) {
    test(`An der Minutengrenze ist die Menge auf volle Minuten aufgerundet: ${name}`, async () => {
      const speicher = await speicherMitMandant();
      const callId = await laufenderAnruf(speicher, { angenommen });

      await speicher.store.setCallEndedAt(callId, "completed", ende);

      assert.deepEqual(
        (await speicher.ereignisse(callId)).map((zeile) => zeile.quantity),
        [minuten],
        `Abheben ${angenommen}, Ende ${ende}: ${minuten} Minuten, auf volle Minuten aufgerundet`,
      );
    });
  }

  test("Beendet eine zweite Instanz den schon beendeten Anruf mit anderem Ende, bleibt die Menge der Datenbank und ihr Spiegel bekommt kein Ereignis", async () => {
    const speicher = await speicherMitMandant();
    const callId = await laufenderAnruf(speicher);
    const zweite = await zweiteInstanz(speicher);
    await speicher.store.setCallEndedAt(callId, "completed", nachSekunden(ANGENOMMEN, 61));

    await zweite.setCallEndedAt(callId, "completed", nachSekunden(ANGENOMMEN, 300));
    await zweite.drainFlushes();

    const erwartet = { callId, angenommen: ANGENOMMEN, minuten: 2 };
    assert.deepEqual(
      await speicher.ereignisse(callId),
      [minutenEreignis(erwartet)],
      "das zweite Ende ändert die Menge aus dem ersten Ende nicht",
    );
    assert.deepEqual(
      spiegelVon(zweite, callId),
      [],
      "das zweite Ende hat nichts gebucht, also übernimmt der Spiegel der zweiten Instanz auch nichts",
    );
  });
});

describe("Ein Ende ohne buchbare Dauer wird gespeichert, ohne ein Ereignis zu schreiben", () => {
  const FAELLE = [
    { name: "ohne gespeicherte Abhebezeit", angenommen: null, ende: nachSekunden(ANGENOMMEN, 61) },
    { name: "ohne Dauer (Abheben = Ende)", angenommen: ANGENOMMEN, ende: ANGENOMMEN },
    { name: "mit nicht lesbarem Ende", angenommen: ANGENOMMEN, ende: UNLESBAR },
    { name: "mit Ende ohne Zonenangabe", angenommen: ANGENOMMEN, ende: OHNE_ZONE_ENDE },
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

  const ABHEBEZEITEN_IN_DER_ZEILE = [
    { name: "nicht lesbarer Abhebezeit", angenommen: UNLESBAR },
    { name: "Abhebezeit ohne Zonenangabe", angenommen: OHNE_ZONE_ANGENOMMEN },
  ];
  for (const { name, angenommen } of ABHEBEZEITEN_IN_DER_ZEILE) {
    test(`Anruf mit ${name} in der Zeile: das Ende ist gespeichert und es gibt kein Ereignis`, async () => {
      const speicher = await speicherMitMandant();
      const callId = await laufenderAnruf(speicher);
      await speicher.db.query("UPDATE call SET answered_at = $2 WHERE id = $1", [callId, angenommen]);
      const ende = nachSekunden(ANGENOMMEN, 61);

      await speicher.store.setCallEndedAt(callId, "completed", ende);

      assert.deepEqual(await speicher.ereignisse(callId), []);
      const zeile = await speicher.anruf(callId);
      assert.deepEqual({ status: zeile.status, ende: zeile.ended_at }, { status: "completed", ende });
    });
  }
});

describe("Ein Anruf, der schon beendet in die Datenbank eingefügt wird, ist mit dem Einfügen gebucht", () => {
  test("61 s Gespräch: nach dem Einfügen steht genau ein Ereignis ue_voice_<id> mit 2 Minuten in Tabelle und Spiegel, ein weiteres Ende ändert es nicht", async () => {
    const speicher = await speicherMitMandant();
    const ende = nachSekunden(ANGENOMMEN, 61);

    const callId = await schonBeendetAngelegterAnruf(speicher, { angenommen: ANGENOMMEN, ende });

    const erwartet = { callId, angenommen: ANGENOMMEN, minuten: 2 };
    assert.deepEqual(
      await speicher.anruf(callId),
      { status: "completed", answered_at: ANGENOMMEN, ended_at: ende, billed_at: null },
      "Vorbedingung: die Zeile ist beendet eingefügt, der Abschluss lief noch nicht",
    );
    assert.deepEqual(
      await speicher.ereignisse(callId),
      [minutenEreignis(erwartet)],
      "ein beendet eingefügter Anruf hat sein Ereignis voice_minute",
    );
    assert.deepEqual(speicher.spiegel(callId), [spiegelEreignis(erwartet)]);

    await speicher.store.setCallEndedAt(callId, "completed", EIN_ENDE_SPAETER);

    assert.deepEqual(await speicher.ereignisse(callId), [minutenEreignis(erwartet)]);
    assert.deepEqual(speicher.spiegel(callId), [spiegelEreignis(erwartet)]);
  });

  test("Ohne Abhebezeit wird der beendete Anruf eingefügt, ohne ein Ereignis zu schreiben", async () => {
    const speicher = await speicherMitMandant();

    const callId = await schonBeendetAngelegterAnruf(speicher, {
      angenommen: null,
      ende: nachSekunden(ANGENOMMEN, 61),
    });

    assert.equal((await speicher.anruf(callId)).status, "completed");
    assert.deepEqual(await speicher.ereignisse(callId), []);
    assert.deepEqual(speicher.spiegel(callId), []);
  });

  test("Lehnt die Datenbank das Ereignis beim Einfügen ab, scheitert das Anlegen mit Fehler, und es gibt weder Zeile noch Ereignis für den Anruf", async () => {
    const speicher = await speicherMitMandant();
    for (const anweisung of EREIGNIS_STOERUNG) await speicher.db.exec(anweisung);
    const call = speicher.store.createCall({
      direction: "outbound",
      from: "+4915112345678",
      to: "+4915199999999",
      goal: "Test",
      tenantId: MANDANT,
      provider: "telnyx",
    });
    Object.assign(call, {
      status: "completed",
      answeredAt: ANGENOMMEN,
      endedAt: nachSekunden(ANGENOMMEN, 61),
    });

    await assert.rejects(
      speicher.store.persistCall(call.id),
      "scheitert das Ereignis beim Anlegen eines beendeten Anrufs, scheitert das Anlegen mit Fehler",
    );
    await speicher.store.drainFlushes();

    assert.equal(
      await speicher.anruf(call.id),
      undefined,
      "es gibt keine Zeile für den Anruf, weder beendet ohne Ereignis noch aktiv ohne echtes Ende",
    );
    assert.deepEqual(await speicher.ereignisse(call.id), []);
    assert.deepEqual(speicher.spiegel(call.id), []);
  });

  test("Steht die beendete Zeile ohne Ereignis schon in der Datenbank, schreibt das Anlegen desselben Anrufs kein Ereignis, weder in die Tabelle noch in den Spiegel", async () => {
    const speicher = await speicherMitMandant();
    const ende = nachSekunden(ANGENOMMEN, 61);
    await speicher.db.query(VORHANDENE_BEENDETE_ZEILE_SQL, [VORHANDENER_ANRUF, MANDANT, ANGENOMMEN, ende]);

    await schonBeendetAngelegterAnruf(speicher, { angenommen: ANGENOMMEN, ende, id: VORHANDENER_ANRUF });

    assert.deepEqual(
      await speicher.anruf(VORHANDENER_ANRUF),
      { status: "completed", answered_at: ANGENOMMEN, ended_at: ende, billed_at: null },
      "die vorhandene Zeile bleibt, wie sie war",
    );
    assert.deepEqual(
      await speicher.ereignisse(VORHANDENER_ANRUF),
      [],
      "wurde die Zeile wegen des Konflikts nicht eingefügt, schreibt das Anlegen kein Ereignis",
    );
    assert.deepEqual(speicher.spiegel(VORHANDENER_ANRUF), [], "und übernimmt keins in den Spiegel");
  });

  test("Scheitert nach dem Einfügen nur die Übernahme in den Spiegel, gilt das Anlegen als gelungen, und Zeile und Ereignis bleiben in der Datenbank", async () => {
    const speicher = await speicherMitMandant();
    Object.freeze(speicher.store.load().usageEvents);
    const ende = nachSekunden(ANGENOMMEN, 61);

    const callId = await schonBeendetAngelegterAnruf(speicher, { angenommen: ANGENOMMEN, ende });

    assert.deepEqual(await speicher.anruf(callId), {
      status: "completed",
      answered_at: ANGENOMMEN,
      ended_at: ende,
      billed_at: null,
    });
    assert.deepEqual(
      await speicher.ereignisse(callId),
      [minutenEreignis({ callId, angenommen: ANGENOMMEN, minuten: 2 })],
      "das Ereignis bleibt in der Datenbank, auch wenn der Spiegel es nicht übernehmen konnte",
    );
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
const STATUS_ABSCHLUSS_GESTOERT = "call_ende_status_abschluss_gestoert";
const AUFLEGEN_API = "call_ende_auflegen_api";
const HOECHSTDAUER_S = 60;
const LANGE_FRIST_S = 3600;
const ABGELAUFEN_SEIT = "2026-12-18T09:00:00.000Z";
const HTTP_FEHLER = 500;
const ZWEI_MINUTEN = 2;

const ABSCHLUSS_GESTOERT = [
  `CREATE FUNCTION abschluss_abgelehnt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Abschluss abgelehnt'; END $$`,
  `CREATE TRIGGER abschluss_abgelehnt BEFORE UPDATE ON call FOR EACH ROW
    WHEN (NEW.id = '${STATUS_ABSCHLUSS_GESTOERT}' AND NEW.billed_at IS NOT NULL AND OLD.billed_at IS NULL)
    EXECUTE FUNCTION abschluss_abgelehnt()`,
].map((text) => ({ text, werte: [] }));


async function starteServerMitWaechter() {
  const anbieter = await starteAttrappe((req, res) => {
    req.resume();
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: { result: "ok" } }));
  });
  const modell = await starteAttrappe((req, res) => {
    req.resume();
    res.writeHead(HTTP_FEHLER, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        type: "error",
        error: { type: "api_error", message: "Zusammenfassung gestört" },
      }),
    );
  });
  const laufend = (id, abgehobenVorS, weiteres = {}) =>
    seedCall({
      id,
      provider: "telnyx",
      startedAt: isoVor(abgehobenVorS),
      answeredAt: isoVor(abgehobenVorS),
      maxDurationS: LANGE_FRIST_S,
      ...weiteres,
    });
  const srv = await starteHermesAufPglite({
    env: {
      FAKE_ORIGINATE: "true",
      FRISTEN_TAKT_MS: "40",
      TELNYX_API_BASE: anbieter.url,
      TELNYX_API_KEY: "test",
      ANTHROPIC_BASE_URL: modell.url,
    },
    seed: seedState({
      calls: [
        laufend(STATUS_MELDUNG, 61),
        laufend(STATUS_ABSCHLUSS_GESTOERT, 61, {
          transcript: [
            { role: "agent", text: "Guten Tag, hier spricht ein KI-Assistent." },
            { role: "caller", text: "Freitag um sieben passt." },
          ],
        }),
        laufend(AUFLEGEN_API, 61),
      ],
    }),
    vorStart: [...WAECHTER, ...ABSCHLUSS_GESTOERT],
  });
  return { anbieter, modell, srv };
}

async function genauEinEreignisBeimEnde(srv, callId) {
  const [{ answered_at: angenommen, ended_at: ende }] = (await srv.sql(ANRUF_SQL, [callId])).rows;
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

describe("Auf jedem Weg, auf dem ein Anruf endet, steht beim Festschreiben des Endes schon sein Minuten-Ereignis", () => {
  let anbieter;
  let modell;
  let srv;

  before(async () => {
    ({ anbieter, modell, srv } = await starteServerMitWaechter());
  });

  after(async () => {
    await srv?.stop();
    await anbieter?.close();
    await modell?.close();
  });

  const zeile = async (callId) => (await srv.sql(ANRUF_SQL, [callId])).rows[0];
  const beendet = (t, callId) =>
    srv.warteBis(t, async () => (await zeile(callId))?.status !== "active");

  const statusCompleted = (callId) =>
    abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallStatus: "completed" }).toString(),
    });

  test(
    "Status-Meldung completed des Anbieters (ausgehend)",
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const antwort = await statusCompleted(STATUS_MELDUNG);
      assert.equal(antwort.status, HTTP_OK);
      await beendet(t, STATUS_MELDUNG);

      await genauEinEreignisBeimEnde(srv, STATUS_MELDUNG);
    },
  );

  test(
    "Status-Meldung completed nach 61 s Gespräch: scheitern danach Zusammenfassung und Abschluss, stehen die 2 Minuten trotzdem",
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      let zusammenfassungVersucht = false;
      const versucht = () => {
        zusammenfassungVersucht = true;
      };
      modell.ereignisse.on("aenderung", versucht);
      t.after(() => modell.ereignisse.off("aenderung", versucht));

      const antwort = await statusCompleted(STATUS_ABSCHLUSS_GESTOERT);
      assert.equal(antwort.status, HTTP_OK);
      await srv.warteBis(t, () => zusammenfassungVersucht, [modell.ereignisse]);

      await genauEinEreignisBeimEnde(srv, STATUS_ABSCHLUSS_GESTOERT);
      assert.deepEqual(
        (await srv.sql(EREIGNISSE_SQL, [STATUS_ABSCHLUSS_GESTOERT])).rows.map(
          (ereignis) => ereignis.quantity,
        ),
        [ZWEI_MINUTEN],
      );
      assert.equal(
        (await zeile(STATUS_ABSCHLUSS_GESTOERT)).billed_at,
        null,
        "der Abschluss ist gescheitert, die Minuten stehen allein durch das Ende",
      );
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

    await genauEinEreignisBeimEnde(srv, AUFLEGEN_API);
  });
});

const WACHE_GESTOERT = "call_ende_wache_gestoert";
const WACHE_BEIN = `bein_${WACHE_GESTOERT}`;
const WACHE_STOERUNG = [
  `CREATE FUNCTION ereignis_abgelehnt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Nutzungsereignis abgelehnt'; END $$`,
  "CREATE TRIGGER ereignis_abgelehnt BEFORE INSERT ON usage_event FOR EACH ROW EXECUTE FUNCTION ereignis_abgelehnt()",
  `UPDATE call SET call_control_id = '${WACHE_BEIN}' WHERE id = '${WACHE_GESTOERT}'`,
].map((text) => ({ text, werte: [] }));

test(
  "Lehnt die Datenbank das Ereignis ab, legt die Wache trotzdem auf, der Anruf bleibt aktiv, und nach der Heilung beendet und bucht ihn der Nachholweg genau einmal",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const aufgelegt = [];
    const anbieter = await starteAttrappe((req, res) => {
      if (req.url.includes(WACHE_BEIN) && req.url.includes("hangup")) aufgelegt.push(req.url);
      req.resume();
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { result: "ok" } }));
    });
    t.after(() => anbieter.close());
    const srv = await starteHermesAufPglite({
      env: { FRISTEN_TAKT_MS: "40", TELNYX_API_BASE: anbieter.url, TELNYX_API_KEY: "test" },
      seed: seedState({
        calls: [
          seedCall({
            id: WACHE_GESTOERT,
            provider: "telnyx",
            startedAt: ABGELAUFEN_SEIT,
            answeredAt: ABGELAUFEN_SEIT,
            maxDurationS: HOECHSTDAUER_S,
          }),
        ],
      }),
      vorStart: WACHE_STOERUNG,
    });
    t.after(() => srv.stop());
    const zeile = async () => (await srv.sql(ANRUF_SQL, [WACHE_GESTOERT])).rows[0];

    await srv.warteBis(t, () => aufgelegt.length > 0, [anbieter.ereignisse]);

    const gestoert = await zeile();
    assert.deepEqual(
      { status: gestoert.status, ende: gestoert.ended_at },
      { status: "active", ende: null },
      "ohne gespeichertes Ereignis ist auch das Ende nicht gespeichert, der Anruf zählt als laufend",
    );
    assert.deepEqual((await srv.sql(EREIGNISSE_SQL, [WACHE_GESTOERT])).rows, []);

    await srv.sql("DROP TRIGGER ereignis_abgelehnt ON usage_event");
    await srv.warteBis(t, async () => (await zeile()).status !== "active");

    assert.deepEqual((await srv.sql(EREIGNISSE_SQL, [WACHE_GESTOERT])).rows, [
      minutenEreignis({ callId: WACHE_GESTOERT, angenommen: ABGELAUFEN_SEIT, minuten: 1 }),
    ]);
  },
);

const STATUS_GESTOERT = "call_ende_status_gestoert";
const STATUS_BEIN = `bein_${STATUS_GESTOERT}`;
const STATUS_FEHLER_LOG = "[error] error: Nutzungsereignis abgelehnt";
const STATUS_STOERUNG = [
  ...EREIGNIS_STOERUNG,
  `UPDATE call SET call_control_id = '${STATUS_BEIN}' WHERE id = '${STATUS_GESTOERT}'`,
].map((text) => ({ text, werte: [] }));
const HOECHSTDAUER_FAELLIG_SQL = "UPDATE call SET frist_hoechstdauer_at = now() - interval '1 second' WHERE id = $1";
const MELDUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM notification WHERE call_id = $1";

test(
  "Lehnt die Datenbank das Ereignis bei der Status-Meldung completed ab, bleibt der Anruf aktiv; nach der Heilung beendet ihn der Fristen-Takt mit seinem eigenen Zeitpunkt, legt auf, bucht genau ein Ereignis und schließt ihn ab",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const aufgelegt = [];
    const anbieter = await starteAttrappe((req, res) => {
      if (req.url.includes(STATUS_BEIN) && req.url.includes("hangup")) aufgelegt.push(req.url);
      req.resume();
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { result: "ok" } }));
    });
    t.after(() => anbieter.close());
    const abgehoben = isoVor(61);
    const srv = await starteHermesAufPglite({
      env: { FRISTEN_TAKT_MS: "40", TELNYX_API_BASE: anbieter.url, TELNYX_API_KEY: "test" },
      seed: seedState({
        calls: [
          seedCall({
            id: STATUS_GESTOERT,
            provider: "telnyx",
            startedAt: abgehoben,
            answeredAt: abgehoben,
            maxDurationS: LANGE_FRIST_S,
          }),
        ],
      }),
      vorStart: STATUS_STOERUNG,
    });
    t.after(() => srv.stop());
    const zeile = async () => (await srv.sql(ANRUF_SQL, [STATUS_GESTOERT])).rows[0];
    const meldungen = async () => {
      const [{ anzahl }] = (await srv.sql(MELDUNGEN_SQL, [STATUS_GESTOERT])).rows;
      return anzahl;
    };

    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${STATUS_GESTOERT}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallStatus: "completed" }).toString(),
    });
    assert.equal(antwort.status, HTTP_OK);
    await srv.warteBis(
      t,
      async () => srv.stdout.includes(STATUS_FEHLER_LOG) || (await zeile()).status !== "active",
    );

    const gestoert = await zeile();
    assert.deepEqual(
      { status: gestoert.status, ende: gestoert.ended_at, abgerechnet: gestoert.billed_at },
      { status: "active", ende: null, abgerechnet: null },
      "ohne gespeichertes Ereignis ist auch das Ende der Status-Meldung nicht gespeichert",
    );
    assert.deepEqual((await srv.sql(EREIGNISSE_SQL, [STATUS_GESTOERT])).rows, []);
    assert.equal(await meldungen(), 0, "ohne gespeichertes Ende läuft kein Abschluss");
    assert.deepEqual(aufgelegt, [], "die Status-Meldung selbst legt nicht auf");

    const geheiltAb = isoVor(0);
    await srv.sql(EREIGNIS_HEILUNG);
    await srv.sql(HOECHSTDAUER_FAELLIG_SQL, [STATUS_GESTOERT]);
    await srv.warteBis(t, async () => Boolean((await zeile()).billed_at) && (await meldungen()) > 0);

    const { status, answered_at: angenommen, ended_at: ende } = await zeile();
    assert.notEqual(status, "active");
    assert.equal(angenommen, abgehoben);
    assert.ok(
      ende >= geheiltAb,
      `es gilt der Zeitpunkt des gelungenen Endes, nicht der der gescheiterten Status-Meldung (Ende ${ende}, geheilt ab ${geheiltAb})`,
    );
    assert.ok(
      ende <= nachSekunden(abgehoben, LANGE_FRIST_S),
      `das Ende liegt nicht nach Abheben plus Höchstdauer (Ende ${ende})`,
    );
    const minuten = Math.ceil((Date.parse(ende) - Date.parse(angenommen)) / MS_JE_MINUTE);
    assert.deepEqual((await srv.sql(EREIGNISSE_SQL, [STATUS_GESTOERT])).rows, [
      minutenEreignis({ callId: STATUS_GESTOERT, angenommen, minuten }),
    ]);
    assert.ok(aufgelegt.length > 0, "die Wache legt beim Anbieter auf");
  },
);

const FRISTEN_TAKT = "call_ende_fristen_takt";
const FRISTEN_TAKT_MS = 200;
const ABGELAUFEN_SQL = `UPDATE call SET started_at = $2, answered_at = $2, max_duration_s = $3, call_control_id = 'bein_' || id
  WHERE id = $1`;
const ABGELAUFENE_FRIST_SQL = `UPDATE anruf_frist SET faellig_um = $2::timestamptz + make_interval(secs => $3)
  WHERE call_id = $1 AND art = 'hoechstdauer'`;
const GRUND_SQL = "SELECT failure_reason FROM call WHERE id = $1";

test(
  "Fristen-Takt auf einer zweiten Instanz: der abgelaufene Anruf, den die erste Instanz geführt hat, steht mit seinem Ende genau einmal gebucht",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const anbieter = await starteAttrappe((req, res) => {
      req.resume();
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { result: "ok" } }));
    });
    t.after(() => anbieter.close());
    const env = {
      FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
      TELNYX_API_BASE: anbieter.url,
      TELNYX_API_KEY: TELNYX_GAP10_SCHLUESSEL,
    };
    await mitDatenbankVorDemStart(t, { anrufe: [FRISTEN_TAKT], env, aenderungen: true }, async ({ sql, starte, aenderungen }) => {
      const erste = await starte();
      await erste.stop();
      const zweite = await starte();
      for (const anweisung of WAECHTER) await sql(anweisung.text);
      await sql(ABGELAUFEN_SQL, [FRISTEN_TAKT, ABGELAUFEN_SEIT, HOECHSTDAUER_S]);
      const frist = await sql(ABGELAUFENE_FRIST_SQL, [FRISTEN_TAKT, ABGELAUFEN_SEIT, HOECHSTDAUER_S]);
      assert.equal(frist.rowCount, 1, "Testaufbau: der abgehobene Anruf hat seine Hoechstdauer-Frist");

      await warteBis(t, { quellen: [aenderungen, zweite.ereignisse] }, async () => {
        const [zeile] = (await sql(ANRUF_SQL, [FRISTEN_TAKT])).rows;
        return zeile.status !== "active";
      });

      const [{ failure_reason: grund }] = (await sql(GRUND_SQL, [FRISTEN_TAKT])).rows;
      assert.equal(grund, "max-duration-cap", "beendet hat die Höchstdauer-Frist des Fristen-Takts");
      assert.deepEqual(
        (await sql(OHNE_MINUTE_SQL, [FRISTEN_TAKT])).rows,
        [],
        "beim Festschreiben des Endes fehlte das Ereignis voice_minute",
      );
      assert.deepEqual(
        (await sql(EREIGNISSE_SQL, [FRISTEN_TAKT])).rows,
        [minutenEreignis({ callId: FRISTEN_TAKT, angenommen: ABGELAUFEN_SEIT, minuten: 1 })],
        "60 s Höchstdauer sind genau 1 Minute, gebucht mit dem Ende",
      );
    });
  },
);
