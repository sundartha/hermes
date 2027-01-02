import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { beinLegtAuf, gespraechVerbinden, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, legeAnruf, neueAnrufNummer, starteAnruf } from "./el-bein-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const WAHL_PFAD = "/v2/calls";
const ANRUF_ZUM_ZIEL_SQL = "SELECT id FROM call WHERE to_e164 = $1";
const ANRUF_LOESCHEN_SQL = "DELETE FROM call WHERE id = $1";
const ANZAHL_SQL = "SELECT count(*)::int AS anzahl FROM call WHERE id = $1";
const ANRUF_VERSCHWINDET_SQL = `CREATE FUNCTION anruf_verschwindet() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
  BEGIN DELETE FROM call WHERE id = OLD.call_id; RETURN NULL; END $$`;
const SOBALD_DAS_ENDE_BEGINNT_SQL = "CREATE TRIGGER anruf_verschwindet AFTER DELETE ON vorspann_zustand FOR EACH ROW EXECUTE FUNCTION anruf_verschwindet()";
const TRIGGER_WEG_SQL = "DROP FUNCTION IF EXISTS anruf_verschwindet() CASCADE";

let srv;
let mandanten;

before(async () => {
  mandanten = vorspannMandanten({ kennung: "verschwunden", anzahl: 3, angaben: { ownerName: "Jonas Beispiel" } });
  srv = await starteHermesAufTestdatenbank({ env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env }, seed: seedState(mandanten.saat) });
}, START);

after(() => srv?.stop());

const AUFLEGEN_PFAD = /^\/v2\/calls\/([^/]+)\/actions\/hangup$/;

const aufgelegteBeine = (callId) =>
  srv.vorspannAttrappe.pfade.flatMap((pfad) => {
    const bein = AUFLEGEN_PFAD.exec(pfad)?.[1];
    return bein?.includes(callId) ? [bein] : [];
  });

async function gespeicherteAnrufe(callId) {
  const { rows: [{ anzahl }] } = await srv.sql(ANZAHL_SQL, [callId]);
  return anzahl;
}

test("Verschwindet der Anruf aus der Datenbank, während Telnyx die Wahl annimmt, legt Hermes das gewählte Bein auf", GRENZE, async (t) => {
  const telnyx = srv.vorspannAttrappe;
  const ziel = neueAnrufNummer(0);
  const wahl = telnyx.halteZurueck((pfad) => pfad === WAHL_PFAD);
  const anruf = starteAnruf(srv, ziel, mandanten.naechster());
  let callId;
  try {
    await srv.warteBis(t, () => wahl.angekommen.length === 1, [telnyx.ereignisse]);
    const { rows: [gespeichert] } = await srv.sql(ANRUF_ZUM_ZIEL_SQL, [ziel]);
    callId = gespeichert.id;
    await srv.sql(ANRUF_LOESCHEN_SQL, [callId]);
  } finally {
    wahl.gibFrei();
  }
  await anruf;
  await srv.hintergrund.abwarten();

  assert.deepEqual(aufgelegteBeine(callId), [calleeVon(callId)], "aufgelegte Beine");
});

for (const { wer, nummer, vomElBein, anderesBein } of [
  { wer: "der Angerufene", nummer: 1, vomElBein: false, anderesBein: elVon },
  { wer: "ElevenLabs", nummer: 2, vomElBein: true, anderesBein: calleeVon },
])
  test(`Legt ${wer} im verbundenen Gespräch auf und verschwindet der Anruf dabei aus der Datenbank, legt Hermes das andere Bein auf`, GRENZE, async (t) => {
    const callId = await legeAnruf(srv, neueAnrufNummer(nummer), mandanten.naechster());
    await gespraechVerbinden(srv, callId, t.signal);
    t.after(() => srv.sql(TRIGGER_WEG_SQL));
    await srv.sql(ANRUF_VERSCHWINDET_SQL);
    await srv.sql(SOBALD_DAS_ENDE_BEGINNT_SQL);

    await beinLegtAuf(srv, callId, { vomElBein });
    await srv.hintergrund.abwarten();

    assert.equal(await gespeicherteAnrufe(callId), 0, "Vorbedingung: der Anruf ist beim Auflegen verschwunden");
    assert.deepEqual(aufgelegteBeine(callId), [anderesBein(callId)], "aufgelegte Beine");
  });
