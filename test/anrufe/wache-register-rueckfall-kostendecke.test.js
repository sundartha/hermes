import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_ENV } from "../helpers.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, sqlWieHermes } from "../abrechnung/server-mit-testdatenbank.js";

const ANGENOMMEN_AM = "2026-12-10T12:00:00.000Z";
const FRUEHWARNUNG_UM = "2026-12-10T13:00:00.000Z";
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

const MANDANTEN = {
  warnung: { id: "t_rk_warnung", nummer: "+4915799990186" },
  posteingang: { id: "t_rk_posteingang", nummer: "+4915799990189" },
};

let store = null;
umgebungSetzen();
const db = await datenbankAnlegen(() => store);
store = await import("../../src/store/eingang.js");
await store.oeffneSpeicher();
for (const mandant of Object.values(MANDANTEN)) await mandantAnlegen(mandant);
const { macheFruehwarnung } = await import("../../src/routes/intern-anrufe-laufend.js");

async function eigenerAngenommenerAnruf(mandant) {
  const call = store.createCall({ direction: "outbound", from: mandant.nummer, to: ZIEL, goal: "Test", tenantId: mandant.id, provider: "telnyx", maxDurationS: HOECHSTDAUER_S });
  await store.persistCall(call.id);
  await store.markAnswered(call.id);
  await setzeAbgehobenUm(mandant, call.id, ANGENOMMEN_AM);
  call.answeredAt = ANGENOMMEN_AM;
  return call;
}

async function setzeAbgehobenUm(mandant, callId, abgehobenUm) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [mandant.id]);
    await tx.query("UPDATE call SET answered_at = $2 WHERE id = $1", [callId, abgehobenUm]);
  });
  for (const bewacht of store.bewachteAnrufe()) if (bewacht.id === callId) bewacht.answeredAt = abgehobenUm;
}

async function fremderAngenommenerAnruf(mandant, id) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [mandant.id]);
    await tx.query(
      `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at,
         provider, max_duration_s)
       VALUES ($1, $2, $3, $4, 'inbound', 'active', $5, $5, 'telnyx', $6)`,
      [id, mandant.id, `tok_${id}`, `CA_${id}`, ANGENOMMEN_AM, HOECHSTDAUER_S],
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
  const fremd = "call_rk_fremd_warnung";
  await fremderAngenommenerAnruf(MANDANTEN.warnung, fremd);
  assert.equal((await store.leseCall(fremd))?.id, fremd);
  const eigener = await eigenerAngenommenerAnruf(MANDANTEN.warnung);
  const fruehwarnung = macheFruehwarnung({ store, jetzt: () => Date.parse(FRUEHWARNUNG_UM) });
  const meldung = await mitLesefehler(t, "anruf_frist", () => fruehwarnung());
  assert.equal(meldung.anrufeUeberHoechstdauer, 1, "die Frühwarnung zählt im Rückfall nur den eigenen Anruf, nicht den nur gelesenen fremden");
  await store.endCallRecord(eigener.id);
});

test("Speicher mit Wache-Register: ein als Posteingangseintrag markierter Anruf wird beim Abrufen des Posteingangs geliefert und als gesehen markiert", async () => {
  const mandant = MANDANTEN.posteingang;
  const eigener = await eigenerAngenommenerAnruf(mandant);
  await store.endCallRecord(eigener.id);
  await store.markInboxEntry(eigener.id, true);
  const abruf = await store.takeInboxEntries(mandant.id, { limit: 10, includeSeen: false });
  assert.deepEqual(abruf.entries.map((eintrag) => eintrag.call_id), [eigener.id], "der Posteingang liefert genau den markierten Anruf");
  assert.equal(abruf.marked, 1, "der gelieferte Posteingangseintrag ist danach als gesehen markiert");
});
