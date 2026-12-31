import assert from "node:assert/strict";
import { before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { gemeinsamerStart } from "../gemeinsam/gemeinsamer-start.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { warteBis } from "../pg-helpers.js";
import { anrufAnlegen, beobachtung, EINMAL, frageGeschlossen, HOECHSTDAUER_GRUND, HTTP_OK, mitDatenbank, neueInstanzMitKennung, schemaAnlegen, starteTelnyxAttrappe, zeile, ZEITGRENZE_MS } from "./hilfe-7305-uebernahme.js";

const GRENZE = Object.freeze({ timeout: ZEITGRENZE_MS });
const LEBENSZEICHEN_SQL = `INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now() - $2 * interval '1 second')
  ON CONFLICT (kennung) DO UPDATE SET gemeldet_um = EXCLUDED.gemeldet_um`;

let b;
before(async (t) => {
  b = await gemeinsamerStart(t, (kontext, lauf) =>
    mitDatenbank(kontext, async ({ db, sql }) => {
      const attrappe = await starteTelnyxAttrappe(kontext);
      const aenderungen = await schemaAnlegen(kontext, { db, attrappe });
      const env = { SKIP_TWILIO_SIGNATURE_CHECK: "true" };
      const { instanz, kennung } = await neueInstanzMitKennung(kontext, { db, sql, attrappe, aenderungen, env });
      await lauf({ instanz, kennung, sql, attrappe, beobachtet: beobachtung({ aenderungen, attrappe }, instanz) });
    }),
  );
}, GRENZE);

const lebt = (kennung) => b.sql.query(LEBENSZEICHEN_SQL, [kennung, -3600]);
const wert = async (abfrage) => {
  const { rows } = await b.sql.query({ text: abfrage, rowMode: "array" });
  return rows[0][0];
};
const istAusgefallen = (kennung) => b.sql.query(LEBENSZEICHEN_SQL, [kennung, 40]);

async function statusereignisAnB(id) {
  const antwort = await abrufMitFrist(`${b.instanz.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `CallStatus=in-progress&CallSid=CA_${id}`,
  });
  assert.equal(antwort.status, HTTP_OK);
}

test("Wiederanbindung: Kommt ein Statusereignis zum Anruf einer anderen laufenden Instanz bei B an, bleibt der Anruf bei seinem Besitzer", GRENZE, async () => {
  await lebt("besitzer-wiederanbindung");
  await anrufAnlegen(b.sql, { id: "call_wiederanbindung", besitzer: "besitzer-wiederanbindung" });
  await statusereignisAnB("call_wiederanbindung");
  await b.instanz.hintergrund.abwarten();
  assert.equal((await zeile(b.sql, "call_wiederanbindung")).instanz, "besitzer-wiederanbindung");
});

const EINTRAGUNG_SCHEITERT_SQL = `CREATE SEQUENCE versuche;
  CREATE FUNCTION sperre_instanz() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
  BEGIN PERFORM nextval('versuche'); RAISE EXCEPTION 'instanz gesperrt'; END $$;
  CREATE TRIGGER sperre_instanz BEFORE UPDATE ON call FOR EACH ROW
    WHEN (OLD.id = 'call_eintragung_scheitert' AND NEW.instanz IS DISTINCT FROM OLD.instanz) EXECUTE FUNCTION sperre_instanz()`;

test("Übernahme: Scheitert die Eintragung, bleibt der Anruf unverändert, und B versucht es im nächsten Takt erneut", GRENZE, async (t) => {
  const { sql, beobachtet, kennung } = b;
  await lebt("besitzer-faellt-aus");
  await anrufAnlegen(sql, { id: "call_eintragung_scheitert", besitzer: "besitzer-faellt-aus", rueckfrage: true });
  await sql.query(EINTRAGUNG_SCHEITERT_SQL);
  try {
    await istAusgefallen("besitzer-faellt-aus");
    await warteBis(t, beobachtet, () => wert("SELECT is_called FROM versuche"));
    const vorher = await zeile(sql, "call_eintragung_scheitert");
    assert.equal(vorher.instanz, "besitzer-faellt-aus");
    assert.equal(frageGeschlossen(vorher), false);
  } finally {
    await sql.query("DROP TRIGGER sperre_instanz ON call; DROP FUNCTION sperre_instanz(); DROP SEQUENCE versuche");
  }
  await warteBis(t, beobachtet, async () => (await zeile(sql, "call_eintragung_scheitert")).instanz === kennung);
});

const HOECHSTDAUER_ENDE_SQL = `SELECT f.faellig_um AS geplant, c.answered_at::timestamptz + c.max_duration_s * interval '1 second' AS erwartet
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer' WHERE c.id = $1`;

async function anrufEinesNeuenKunden({ id, mandant, maxDauerS, laeuftSeitS }) {
  const { stripePlanSlug, stripeCurrentPeriodStart } = kontingentSaat();
  await b.sql.query("INSERT INTO tenant (id, status, kyc_level, stripe_plan_slug, stripe_current_period_start) VALUES ($1, 'active', 'card', $2, $3)", [
    mandant,
    stripePlanSlug,
    stripeCurrentPeriodStart,
  ]);
  await anrufAnlegen(b.sql, { id, besitzer: "andere-instanz", mandant, maxDauerS, laeuftSeitS });
  await b.instanz.uhr.anhalten();
  await statusereignisAnB(id);
}

async function beendetWegenHoechstdauer(t, id) {
  const { sql, attrappe, beobachtet } = b;
  const ende = await warteBis(t, beobachtet, async () => {
    const stand = await zeile(sql, id);
    return stand.status !== "active" && attrappe.auflegen(`CA_${id}`) > 0 && stand;
  });
  assert.equal(ende.failure_reason, HOECHSTDAUER_GRUND);
  assert.equal(attrappe.auflegen(`CA_${id}`), EINMAL, "B legt beim Anbieter genau einmal auf");
}

test("Wiederanbindung: ist der Anruf eines Kunden, der nach dem Start von B entstanden ist, ueber der Hoechstdauer, legt B beim Statusereignis auf und beendet ihn", GRENZE, async (t) => {
  const id = "call_neuer_kunde_abgelaufen";
  await anrufEinesNeuenKunden({ id, mandant: "t_neu_abgelaufen", maxDauerS: 60, laeuftSeitS: 600 });
  await beendetWegenHoechstdauer(t, id);
});

test("Wiederanbindung: hat der Anruf eines Kunden, der nach dem Start von B entstanden ist, beim Statusereignis schon den groessten Teil seiner Zeit hinter sich, beendet B ihn erst bei Hoechstdauer", GRENZE, async (t) => {
  const { sql, attrappe, instanz } = b;
  const id = "call_neuer_kunde_laufend";
  await anrufEinesNeuenKunden({ id, mandant: "t_neu_laufend", maxDauerS: 3600, laeuftSeitS: 2400 });
  await instanz.hintergrund.abwarten();
  const { rows } = await sql.query(HOECHSTDAUER_ENDE_SQL, [id]);
  assert.deepEqual(rows[0].geplant, rows[0].erwartet, "das Ende ist fuer Abheben plus Hoechstdauer geplant");
  assert.equal((await zeile(sql, id)).status, "active", "vor der Hoechstdauer laeuft das Gespraech weiter");
  assert.equal(attrappe.auflegen(`CA_${id}`), 0, "vor der Hoechstdauer legt B nicht auf");
  await setzeFrist((text, werte) => sql.query(text, werte), { callId: id, art: "hoechstdauer", inZeit: "0 seconds" });
  await beendetWegenHoechstdauer(t, id);
});
