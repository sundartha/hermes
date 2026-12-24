import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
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
const UEBERNAHME_FRIST_MS = 30_000;
const HOECHSTDAUER_S = 30;
const LAEUFT_SCHON_S = 20;
const GESPRAECHSDAUER_SQL = "SELECT EXTRACT(EPOCH FROM ended_at::timestamptz - answered_at::timestamptz)::float AS sekunden FROM call WHERE id = $1";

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
  const antwort = await abrufMitFrist(`${instanz.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `CallStatus=in-progress&CallSid=CA_${id}`,
  });
  assert.equal(antwort.status, HTTP_OK);
  return async function beendetWegenHoechstdauer() {
    const signal = AbortSignal.any([t.signal, AbortSignal.timeout(UEBERNAHME_FRIST_MS)]);
    const ende = await warteBis({ signal }, beobachtung({ aenderungen, attrappe }, instanz), async () => {
      const stand = await zeile(sql, id);
      return stand.status !== "active" && attrappe.auflegen(`CA_${id}`) > 0 && stand;
    }).catch((ursache) => {
      throw new Error(`B hat ${id} trotz erreichter Hoechstdauer nicht beendet und aufgelegt`, { cause: ursache });
    });
    assert.equal(ende.failure_reason, HOECHSTDAUER_GRUND);
    assert.equal(attrappe.auflegen(`CA_${id}`), EINMAL, "B legt beim Anbieter genau einmal auf");
  };
}

test("Wiederanbindung: ist der Anruf eines Kunden, der nach dem Start von B entstanden ist, ueber der Hoechstdauer, legt B beim Statusereignis auf und beendet ihn", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async (umgebung) => {
    const beendetWegenHoechstdauer = await statusereignisAnBFuerNeuenKunden(t, umgebung, { id: "call_neuer_kunde_abgelaufen", maxDauerS: 60, laeuftSeitS: 600 });
    await beendetWegenHoechstdauer();
  }),
);

test("Wiederanbindung: hat der Anruf eines Kunden, der nach dem Start von B entstanden ist, beim Statusereignis schon den groessten Teil seiner Zeit hinter sich, beendet B ihn erst bei Hoechstdauer", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async (umgebung) => {
    const id = "call_neuer_kunde_laufend";
    const beendetWegenHoechstdauer = await statusereignisAnBFuerNeuenKunden(t, umgebung, { id, maxDauerS: HOECHSTDAUER_S, laeuftSeitS: LAEUFT_SCHON_S });
    await beendetWegenHoechstdauer();
    const { rows } = await umgebung.sql.query(GESPRAECHSDAUER_SQL, [id]);
    assert.ok(rows[0].sekunden >= HOECHSTDAUER_S, `das Gespraech endete nach ${rows[0].sekunden} s, vor der Hoechstdauer`);
  }),
);
