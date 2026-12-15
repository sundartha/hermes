import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteBis } from "../pg-helpers.js";
import { anrufAnlegen, beobachtung, frageGeschlossen, HTTP_OK, lebendeInstanz, mitDatenbank, neueInstanzMitKennung, schemaAnlegen, starteTelnyxAttrappe, zeile, ZEITGRENZE_MS } from "./hilfe-7305-uebernahme.js";

test("Wiederanbindung: ein Statusereignis zu einem fremden Anruf, den B ueber reattachActiveCall anbindet, aendert die Kennung des Besitzers nicht", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    const a = await neueInstanzMitKennung(t, { db, sql, attrappe, aenderungen, env: { SKIP_TWILIO_SIGNATURE_CHECK: "true" } });
    await anrufAnlegen(sql, { id: "call_wiederanbindung", besitzer: a.kennung });
    const b = await neueInstanzMitKennung(t, { db, sql, attrappe, aenderungen, env: { SKIP_TWILIO_SIGNATURE_CHECK: "true" } });
    const antwort = await abrufMitFrist(`${b.instanz.localUrl}/voice/status?callId=call_wiederanbindung`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "CallStatus=in-progress&CallSid=CA_call_wiederanbindung",
    });
    assert.equal(antwort.status, HTTP_OK);
    await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), () => b.instanz.stdout.includes('"callId":"call_wiederanbindung"'));
    assert.equal((await zeile(sql, "call_wiederanbindung")).instanz, a.kennung);
  }),
);

test("Uebernahme: scheitert die Eintragung, steht der Fehler im Log, und B versucht es im naechsten Takt erneut", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    const { a, b } = await lebendeInstanz(t, { db, sql, attrappe, aenderungen });
    await sql.query(`
      CREATE FUNCTION sperre_instanz() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.instanz IS DISTINCT FROM OLD.instanz THEN RAISE EXCEPTION 'instanz gesperrt'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER sperre_instanz BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION sperre_instanz()`);
    await anrufAnlegen(sql, { id: "call_eintragung_scheitert", besitzer: a.kennung, rueckfrage: true });
    await a.instanz.stop();
    await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), () => b.instanz.stdout.includes("[boot] Uebernahme fehlgeschlagen call=call_eintragung_scheitert: instanz gesperrt"));
    const vorher = await zeile(sql, "call_eintragung_scheitert");
    assert.equal(vorher.instanz, a.kennung);
    assert.equal(frageGeschlossen(vorher), false);
    await sql.query(`DROP TRIGGER sperre_instanz ON call`);
    await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), async () => (await zeile(sql, "call_eintragung_scheitert")).instanz === b.kennung);
  }),
);
