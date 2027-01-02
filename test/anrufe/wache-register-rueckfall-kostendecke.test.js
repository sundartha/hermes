import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_ENV } from "../helpers.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, sqlWieHermes } from "../abrechnung/server-mit-testdatenbank.js";

const EINUNDZWANZIG_MINUTEN_MS = 21 * 60_000;
const HOECHSTDAUER_S = 3600;
const ZIEL = "+4915799990172";

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://rueckfall-kostendecke-attrappe.invalid/hermes"), {
    SESSION_SECRET: "rueckfall-kostendecke-signierwert",
  });
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE rueckfall_kostendecke_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT CREATE, USAGE ON SCHEMA public TO rueckfall_kostendecke_app;
    SET ROLE rueckfall_kostendecke_app;`);
  poolAufTestdatenbank(db);
  return db;
}

async function mandantAnlegen({ id, nummer }) {
  const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
  await legeMandantAn(db, id, { kycLevel: "card", ownerName: "Rückfall Kostendecke" });
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  await db.transaction((tx) =>
    legeNummernAn(tx, {
      numbers: [{
        id: `num_${id}`,
        tenantId: id,
        e164: nummer,
        provider: "telnyx",
        status: "active",
        providerNumberId: `pnum_${id}`,
        country: "DE",
      }],
    }),
  );
}

const MANDANT = { id: "t_rk_warnung", nummer: "+4915799990186" };

let store = null;
umgebungSetzen();
const db = await datenbankAnlegen(() => store);
store = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
await mandantAnlegen(MANDANT);
const { macheFruehwarnung } = await import("../../src/betrieb/routen/intern-anrufe-laufend.ts");

async function eigenerAngenommenerAnruf(mandant) {
  const { id } = store.createCall({ direction: "outbound", from: mandant.nummer, to: ZIEL, goal: "Test", tenantId: mandant.id, provider: "telnyx", maxDurationS: HOECHSTDAUER_S });
  await store.persistCall(id);
  await store.markAnswered(id);
  return store.leseCall(id);
}

async function fremderAngenommenerAnruf(mandant, { id, angenommenAm }) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [mandant.id]);
    await tx.query(
      `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at,
         provider, max_duration_s)
       VALUES ($1, $2, $3, $4, 'inbound', 'active', $5, $5, 'telnyx', $6)`,
      [id, mandant.id, `tok_${id}`, `CA_${id}`, angenommenAm, HOECHSTDAUER_S],
    );
    await setzeFrist((text, werte) => tx.query(text, werte), { callId: id, art: "hoechstdauer", inZeit: "1 hour" });
  });
}

async function mitLesefehler(t, tabelle, pruefung) {
  const stoerung = await stoereDatenbank(t, sqlWieHermes, { tabelle, bei: "lesen" });
  const ergebnis = await pruefung();
  await stoerung.beheben();
  return ergebnis;
}

test("Rückfall Kostendecke (4): ist der Stand der Frühwarnung nicht lesbar, meldet sie für einen nur gelesenen fremden Anruf keine Überschreitung der Höchstdauer, für den eigenen schon", async (t) => {
  const eigener = await eigenerAngenommenerAnruf(MANDANT);
  const fremd = { id: "call_rk_fremd_warnung", angenommenAm: eigener.answeredAt };
  await fremderAngenommenerAnruf(MANDANT, fremd);
  assert.equal((await store.leseCall(fremd.id))?.id, "call_rk_fremd_warnung");
  const fruehwarnung = macheFruehwarnung({ store, jetzt: () => Date.parse(eigener.answeredAt) + EINUNDZWANZIG_MINUTEN_MS });
  const meldung = await mitLesefehler(t, "anruf_frist", () => fruehwarnung());
  assert.equal(meldung.anrufeUeberHoechstdauer, 1, "die Frühwarnung zählt im Rückfall nur den eigenen Anruf, nicht den nur gelesenen fremden");
  await store.endCallRecord(eigener.id);
});
