import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { warteBis } from "../pg-helpers.js";
import { anrufAnlegen, beobachtung, EINMAL, frageGeschlossen, HOECHSTDAUER_GRUND, HTTP_OK, lebendeInstanz, mitDatenbank, neueInstanzMitKennung, schemaAnlegen, starteTelnyxAttrappe, zeile, ZEITGRENZE_MS } from "./hilfe-7305-uebernahme.js";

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

const NEUER_KUNDE = "t_nach_start_von_b";
const HOECHSTDAUER_S = 3600;
const LAEUFT_SCHON_S = 2400;
const HOECHSTDAUER_ENDE_SQL = `SELECT f.faellig_um AS geplant, c.answered_at::timestamptz + c.max_duration_s * interval '1 second' AS erwartet
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer' WHERE c.id = $1`;

async function statusereignisAnBFuerNeuenKunden(t, { db, sql }, { id, ...anruf }) {
  const attrappe = await starteTelnyxAttrappe(t);
  const aenderungen = await schemaAnlegen(t, { db, attrappe });
  const { instanz } = await neueInstanzMitKennung(t, { db, sql, attrappe, aenderungen, env: { SKIP_TWILIO_SIGNATURE_CHECK: "true" } });
  const { stripePlanSlug, stripeCurrentPeriodStart } = kontingentSaat();
  await sql.query("INSERT INTO tenant (id, status, kyc_level, stripe_plan_slug, stripe_current_period_start) VALUES ($1, 'active', 'card', $2, $3)", [
    NEUER_KUNDE,
    stripePlanSlug,
    stripeCurrentPeriodStart,
  ]);
  await anrufAnlegen(sql, { id, besitzer: "andere-instanz", mandant: NEUER_KUNDE, ...anruf });
  await instanz.uhr.anhalten();
  const antwort = await abrufMitFrist(`${instanz.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `CallStatus=in-progress&CallSid=CA_${id}`,
  });
  assert.equal(antwort.status, HTTP_OK);
  const beendetWegenHoechstdauer = async () => {
    const beendetUndAufgelegt = async () => {
      const stand = await zeile(sql, id);
      return stand.status !== "active" && attrappe.auflegen(`CA_${id}`) > 0 && stand;
    };
    const ende = await warteAuf(
      () => `B beendet ${id} an der Hoechstdauer und legt auf`,
      (signal) => warteBis({ signal }, beobachtung({ aenderungen, attrappe }, instanz), beendetUndAufgelegt),
      t.signal,
    );
    assert.equal(ende.failure_reason, HOECHSTDAUER_GRUND);
    assert.equal(attrappe.auflegen(`CA_${id}`), EINMAL, "B legt beim Anbieter genau einmal auf");
  };
  return { instanz, attrappe, beendetWegenHoechstdauer };
}

test("Wiederanbindung: ist der Anruf eines Kunden, der nach dem Start von B entstanden ist, ueber der Hoechstdauer, legt B beim Statusereignis auf und beendet ihn", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async (umgebung) => {
    const { beendetWegenHoechstdauer } = await statusereignisAnBFuerNeuenKunden(t, umgebung, { id: "call_neuer_kunde_abgelaufen", maxDauerS: 60, laeuftSeitS: 600 });
    await beendetWegenHoechstdauer();
  }),
);

test("Wiederanbindung: hat der Anruf eines Kunden, der nach dem Start von B entstanden ist, beim Statusereignis schon den groessten Teil seiner Zeit hinter sich, beendet B ihn erst bei Hoechstdauer", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async (umgebung) => {
    const id = "call_neuer_kunde_laufend";
    const { sql } = umgebung;
    const { instanz, attrappe, beendetWegenHoechstdauer } = await statusereignisAnBFuerNeuenKunden(t, umgebung, { id, maxDauerS: HOECHSTDAUER_S, laeuftSeitS: LAEUFT_SCHON_S });
    await instanz.hintergrund.abwarten();
    const { rows } = await sql.query(HOECHSTDAUER_ENDE_SQL, [id]);
    assert.deepEqual(rows[0].geplant, rows[0].erwartet, "das Ende ist fuer Abheben plus Hoechstdauer geplant");
    assert.equal((await zeile(sql, id)).status, "active", "vor der Hoechstdauer laeuft das Gespraech weiter");
    assert.equal(attrappe.auflegen(`CA_${id}`), 0, "vor der Hoechstdauer legt B nicht auf");
    await setzeFrist((text, werte) => sql.query(text, werte), { callId: id, art: "hoechstdauer", inZeit: "0 seconds" });
    await beendetWegenHoechstdauer();
  }),
);
