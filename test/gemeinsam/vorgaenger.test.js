import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { OWNER_TEST_NUMBER, ROOT, startServer } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { mitDatenbank, schemaAnlegen, starteTelnyxAttrappe } from "../start/hilfe-7305-uebernahme.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import { TELNYX_MESSZEILE_SCHLUESSEL } from "./erfundene-geheimnisse.js";
import { setzeFrist } from "./frist-setzen.js";
import { warteAuf } from "./instanz-ausgabe.js";
import { withoutGitVariables } from "./umgebung.mjs";
import { vorgaengerStarten } from "./vorgaenger.js";
import { anfrage, gemeinsameUmgebung } from "./zwei-prozesse.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
const FRISTEN_TAKT_MS = "200";
const LEITUNG = "CA_vorgaenger";
const ANRUFPAUSE = "/intern/anrufpause";

function heutigerCommit() {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
    env: withoutGitVariables(process.env),
  }).trim();
}

async function schemaAbbild(db) {
  const verbindung = await db.verbinden();
  const { rows } = await verbindung.query(
    "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, column_name",
  );
  return rows;
}

async function gelesen(prozess, pfad, optionen) {
  const antwort = await anfrage(prozess, pfad, optionen);
  assert.equal(antwort.status, HTTP_OK, `${pfad} antwortet mit ${HTTP_OK}`);
  return antwort.json();
}

test(
  "Deploy: Der alte Stand läuft auf der Datenbank des neuen weiter, und der neue liest, was der alte anlegt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    let neu = null;
    let alt = null;
    t.after(() => Promise.all([neu?.stop(), alt?.stop()]));
    const db = await echteDatenbank(t);
    if (!db) return;

    neu = await startServer({ env: gemeinsameUmgebung(db.adresse, {}) });
    const schemaVorher = await schemaAbbild(db);
    alt = await vorgaengerStarten(t, { adresse: db.adresse });
    assert.notEqual(alt.commit, heutigerCommit(), "verglichen werden zwei verschiedene Stände");

    assert.equal((await gelesen(neu, "/healthz")).ok, true, "der neue Stand ist gesund");
    assert.equal((await gelesen(alt, "/healthz")).ok, true, "der alte Stand ist gesund");
    assert.deepEqual(await schemaAbbild(db), schemaVorher, "der alte Stand lässt das Schema, wie es ist");

    assert.equal((await gelesen(neu, ANRUFPAUSE)).an, false, "am Anfang gilt keine Anrufpause");
    await gelesen(alt, ANRUFPAUSE, { methode: "POST", koerper: { an: true } });
    assert.equal((await gelesen(neu, ANRUFPAUSE)).an, true, "der neue Stand liest die Anrufpause des alten");
  },
);

const FRISTEN_SQL = `SELECT c.id, array_agg(f.art ORDER BY f.art) AS arten FROM call c JOIN anruf_frist f ON f.call_id = c.id
  WHERE c.twilio_sid = $1 AND c.answered_at IS NOT NULL GROUP BY c.id`;
const ENDE_SQL = "SELECT status, failure_reason FROM call WHERE id = $1 AND status <> 'active'";
const HOECHSTDAUER_OFFEN_SQL = "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'hoechstdauer' AND faellig_um > now()";

async function hoechstdauerAuchNachDemHintergrundschreibenAufJetzt(sql, callId) {
  const { rows } = await sql.query(HOECHSTDAUER_OFFEN_SQL, [callId]);
  if (rows.length > 0) await setzeFrist((text, werte) => sql.query(text, werte), { callId, art: "hoechstdauer", inZeit: "0 seconds" });
}

test(
  "Deploy: Der alte Stand hebt auf der Datenbank des neuen einen Anruf ab und legt ihn bei der Höchstdauer genau einmal auf",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitDatenbank(t, async ({ db, sql }) => {
      const telnyx = await starteTelnyxAttrappe(t);
      const aenderungen = await schemaAnlegen(t, { db, attrappe: telnyx });
      const bis = (was, bedingung) => warteAuf(() => was, (signal) => warteBis({ signal }, { quellen: [aenderungen, telnyx.ereignisse] }, bedingung), t.signal);
      const alt = await vorgaengerStarten(t, {
        adresse: db.adresse,
        env: {
          TELNYX_API_KEY: TELNYX_MESSZEILE_SCHLUESSEL,
          TELNYX_ACCOUNT_SID: "acct_vorgaenger",
          TELNYX_API_BASE: telnyx.url,
          SKIP_TWILIO_SIGNATURE_CHECK: "true",
          FRISTEN_TAKT_MS,
        },
      });

      const antwort = await abrufMitFrist(`${alt.localUrl}/voice/incoming`, {
        method: "POST",
        body: new URLSearchParams({ CallSid: LEITUNG, From: "+4915112348504", To: OWNER_TEST_NUMBER.e164 }),
      });
      assert.equal(antwort.status, HTTP_OK);
      const abgehoben = await bis("der alte Stand hebt den Anruf ab, und seine Fristen stehen in anruf_frist", async () => (await sql.query(FRISTEN_SQL, [LEITUNG])).rows[0]);
      assert.deepEqual(abgehoben.arten, ["beginn", "geld", "hoechstdauer"], "ab dem Abheben laufen Höchstdauer und Minutengrenze");

      const ende = await bis("der alte Stand legt bei erreichter Höchstdauer auf und beendet den Anruf", async () => {
        await hoechstdauerAuchNachDemHintergrundschreibenAufJetzt(sql, abgehoben.id);
        return telnyx.auflegen(LEITUNG) > 0 && (await sql.query(ENDE_SQL, [abgehoben.id])).rows[0];
      });
      assert.equal(ende.failure_reason, "max-duration-cap");
      assert.equal(telnyx.auflegen(LEITUNG), 1, "der alte Stand legt bei Telnyx genau einmal auf");
    }),
);
