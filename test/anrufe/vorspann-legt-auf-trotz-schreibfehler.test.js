import assert from "node:assert/strict";
import { test } from "node:test";

import { elGewaehlt, meldeEreignis, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, legeAnruf, neueAnrufNummer } from "./el-bein-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const SPEICHERN_SCHEITERT_SQL = `CREATE FUNCTION vorspann_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NEW.aufgelegt IS DISTINCT FROM OLD.aufgelegt THEN RAISE EXCEPTION 'aufgelegt gesperrt'; END IF;
  IF NEW.stand IS DISTINCT FROM OLD.stand THEN RAISE EXCEPTION 'stand gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql`;
const BEI_JEDEM_SCHREIBEN_SQL = "CREATE TRIGGER vorspann_gesperrt BEFORE UPDATE ON vorspann_zustand FOR EACH ROW EXECUTE FUNCTION vorspann_gesperrt()";

test("Scheitert die Ansage und laesst sich der Stand des Anrufs nicht speichern, bekommt Telnyx 200, und Hermes legt den Angerufenen und die schon gewaehlte Leitung zu ElevenLabs trotzdem auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const mandanten = vorspannMandanten({ kennung: "schreibfehler", anzahl: 1, angaben: { ownerName: "Jonas Beispiel" } });
  const srv = await starteHermesAufTestdatenbank({ env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env }, seed: seedState(mandanten.saat) });
  t.after(() => srv.stop());
  const telnyx = srv.vorspannAttrappe;
  const callId = await legeAnruf(srv, neueAnrufNummer(0), mandanten.naechster());
  await srv.sql(SPEICHERN_SCHEITERT_SQL);
  await srv.sql(BEI_JEDEM_SCHREIBEN_SQL);
  telnyx.lehneWiedergabeAb(callId);

  const beantworteAnsage = telnyx.halteAntwortZurueck(`/v2/calls/${calleeVon(callId)}/actions/playback_start`);
  try {
    await meldeEreignis(srv, callId, { typ: "call.answered", bein: calleeVon(callId) });
    await elGewaehlt(srv, callId, t.signal);
  } finally {
    beantworteAnsage();
  }
  await srv.hintergrund.abwarten();

  assert.deepEqual(
    telnyx.pfade.filter((pfad) => pfad.endsWith("/actions/hangup")).sort(),
    [`/v2/calls/${calleeVon(callId)}/actions/hangup`, `/v2/calls/${elVon(callId)}/actions/hangup`].sort(),
    "der Angerufene haengt nicht in einer stillen Leitung, und die Leitung zu ElevenLabs bleibt nicht offen",
  );
});
