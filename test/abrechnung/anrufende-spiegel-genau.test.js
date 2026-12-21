import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MS_JE_MINUTE = 60_000;
const MANDANT = "tenant_spiegel_genau";
const ANGENOMMEN = "2026-12-01T10:00:00.000Z";
const ENDE_NACH_61_S = "2026-12-01T10:01:01.000Z";
const VORHANDENER_ANRUF = "call_spiegel_genau_schon_vorhanden";

const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const EREIGNISSE_SQL = `SELECT id, quantity::int AS quantity FROM usage_event WHERE call_id = $1 ORDER BY id`;
const ANRUF_SQL = "SELECT answered_at, ended_at FROM call WHERE id = $1";
const VORHANDENE_BEENDETE_ZEILE_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
    started_at, answered_at, ended_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_spiegel_genau', 'outbound', 'completed', '+4915112345678', '+4915199999999', 'Test',
    $3, $3, $4, 600, 'telnyx')`;

async function speicherMitMandant() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  await store.drainFlushes();
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  return { store, db };
}

function neuerAnruf(store, { id, angenommen } = {}) {
  const call = store.createCall({
    ...(id ? { id } : {}),
    direction: "outbound",
    from: "+4915112345678",
    to: "+4915199999999",
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
  });
  if (angenommen) call.answeredAt = angenommen;
  return call;
}

async function laufenderAnruf(store, optionen) {
  const call = neuerAnruf(store, optionen);
  await store.persistCall(call.id);
  await store.drainFlushes();
  return call.id;
}

function spiegelVon(store, callId) {
  const { usageEvents } = store.load();
  return usageEvents.filter((ereignis) => ereignis.callId === callId).map(({ id, quantity }) => ({ id, quantity }));
}

const ereignisseOhneKennung = (store) => store.load().usageEvents.filter((ereignis) => !ereignis.id);

describe("endCallRecord übernimmt die gebuchte Minute sofort in den Spiegel", () => {
  test("Anruf abgehoben vor 61 s, endCallRecord: Tabelle und Spiegel haben dasselbe eine Ereignis ue_voice_<id>", async () => {
    const { store, db } = await speicherMitMandant();
    const callId = await laufenderAnruf(store, { angenommen: isoVor(61) });

    await store.endCallRecord(callId, "completed");

    const [zeile] = (await db.query(ANRUF_SQL, [callId])).rows;
    const minuten = Math.ceil((Date.parse(zeile.ended_at) - Date.parse(zeile.answered_at)) / MS_JE_MINUTE);
    const erwartet = [{ id: `ue_voice_${callId}`, quantity: minuten }];
    assert.deepEqual((await db.query(EREIGNISSE_SQL, [callId])).rows, erwartet);
    assert.deepEqual(
      spiegelVon(store, callId),
      erwartet,
      "das von endCallRecord gebuchte Ereignis steht ohne Nachladen auch im Spiegel",
    );
  });
});

describe("Das Anlegen eines Anrufs ohne Buchung fügt dem Spiegel nichts hinzu", () => {
  test("Erster laufender Anruf in einem frischen Speicher: gleiche Anzahl Ereignisse und keins ohne Kennung", async () => {
    const { store } = await speicherMitMandant();
    const vorher = store.load().usageEvents.length;

    await laufenderAnruf(store);

    assert.deepEqual(ereignisseOhneKennung(store), [], "im Spiegel steht kein Ereignis ohne Kennung");
    assert.equal(
      store.load().usageEvents.length,
      vorher,
      "das Anlegen eines laufenden Anrufs fügt dem Spiegel kein Ereignis hinzu",
    );
  });

  test("Anruf, dessen beendete Zeile ohne Ereignis schon in der Datenbank steht: kein Ereignis ohne Kennung im Spiegel", async () => {
    const { store, db } = await speicherMitMandant();
    await db.query(VORHANDENE_BEENDETE_ZEILE_SQL, [VORHANDENER_ANRUF, MANDANT, ANGENOMMEN, ENDE_NACH_61_S]);

    await laufenderAnruf(store, { id: VORHANDENER_ANRUF });

    assert.deepEqual(
      ereignisseOhneKennung(store),
      [],
      "das Anlegen einer schon vorhandenen Zeile übernimmt kein Ereignis in den Spiegel",
    );
  });
});

describe("Ein Schreiben ohne Buchung meldet keinen Fehler", () => {
  const SCHREIBEN = [
    {
      name: "Ende ohne Abhebezeit",
      vorbereiten: (store) => laufenderAnruf(store),
      schreibe: (store, callId) => store.setCallEndedAt(callId, "completed", ENDE_NACH_61_S),
    },
    {
      name: "zweites Ende desselben Anrufs",
      vorbereiten: async (store) => {
        const callId = await laufenderAnruf(store, { angenommen: ANGENOMMEN });
        await store.setCallEndedAt(callId, "completed", ENDE_NACH_61_S);
        return callId;
      },
      schreibe: (store, callId) =>
        store.beendeAnrufEinmal(callId, { status: "failed", grund: "max-duration-cap", endedAt: ENDE_NACH_61_S }),
    },
    {
      name: "markBilled",
      vorbereiten: (store) => laufenderAnruf(store, { angenommen: ANGENOMMEN }),
      schreibe: (store, callId) => store.markBilled(callId),
    },
  ];
  for (const { name, vorbereiten, schreibe } of SCHREIBEN) {
    test(`${name}: console.error wird nicht aufgerufen`, async (t) => {
      const { store } = await speicherMitMandant();
      const callId = await vorbereiten(store);
      const fehlerzeilen = t.mock.method(console, "error");

      await schreibe(store, callId);
      await store.drainFlushes();

      assert.equal(
        fehlerzeilen.mock.calls.length,
        0,
        "ein Schreiben ohne gebuchtes Ereignis übernimmt nichts in den Spiegel und meldet deshalb keinen Fehler",
      );
    });
  }
});
