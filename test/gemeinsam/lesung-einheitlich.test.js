import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { mitVerbindung, POSTGRES_VARIABLE } from "./echtes-postgres.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";

const POSTGRES_DA = Boolean(process.env[POSTGRES_VARIABLE]);
const FALL = { timeout: 120_000, skip: POSTGRES_DA ? false : `kein Postgres (${POSTGRES_VARIABLE} fehlt)` };

assert.ok(POSTGRES_DA || !process.env.CI, `${POSTGRES_VARIABLE} fehlt unter CI: der Test darf nicht still entfallen`);

async function hilfenAufPostgres() {
  process.env.HERMES_TESTDATENBANK = "postgres";
  return { ...(await import("../pg-helpers.js")), ...(await import("./pglite-bestand.js")) };
}

const { BOOTSTRAP_TENANT_ID: KUNDE, fuegeBestandszeileEin, leseBestand, neueHermesDatenbank, warteBis } = POSTGRES_DA ? await hilfenAufPostgres() : {};

const ANRUF = {
  id: "c1",
  tenantId: KUNDE,
  direction: "outbound",
  from: "+15005550006",
  to: "+4915112340003",
  status: "completed",
  streamToken: "st_c1",
  startedAt: "2026-12-28T09:00:00.000Z",
  endedAt: "2026-12-28T09:05:00.000Z",
};
const MELDUNG = { id: "m1", tenantId: KUNDE, callId: "c1", title: "Anruf beendet", body: "Der Termin steht.", at: "2026-12-28T09:05:01.000Z" };

const kennungen = ({ calls, notifications }) => ({ anrufe: calls.map(({ id }) => id), meldungen: notifications.map(({ id }) => id) });

async function anrufUndMeldungSpeichern(verbindung) {
  await fuegeBestandszeileEin(verbindung, "calls", { werte: ANRUF, pfad: "calls.0" });
  await fuegeBestandszeileEin(verbindung, "notifications", { werte: MELDUNG, pfad: "notifications.0" });
}

async function bisLesungAnDenMeldungenHaengt(t, sperren, lesung) {
  const beendet = new EventEmitter();
  let ausgang = null;
  const merken = (wert) => {
    ausgang = wert;
    beendet.emit("aenderung");
  };
  lesung.then(
    () => merken("fertig, ohne auf die gesperrten Meldungen zu warten"),
    (fehler) => merken(`gescheitert: ${fehler.message}`),
  );
  const stand = await warteBis(t, { quellen: [sperren, beendet] }, async () => {
    if (ausgang) return ausgang;
    const { sitzungen } = await sperren.lesen();
    return sitzungen.some(({ wartet }) => wartet) && "wartet";
  });
  assert.equal(stand, "wartet", "Vorbedingung: die Lesung hat die Anrufe gelesen und wartet auf die Meldungen");
}

async function leseWaehrendGeschriebenWird(t, db, schreiben) {
  const adresse = await db.adresse();
  const sperren = await sperrAenderungen(t, adresse);
  return mitVerbindung(adresse, async (schreiber) => {
    await schreiber.query("BEGIN");
    await schreiber.query("LOCK TABLE notification IN ACCESS EXCLUSIVE MODE");
    const lesung = leseBestand(db);
    await bisLesungAnDenMeldungenHaengt(t, sperren, lesung);
    const geschrieben = schreiben(schreiber).then(() => schreiber.query("COMMIT"));
    const [gelesen] = await Promise.all([lesung, geschrieben]);
    return gelesen;
  });
}

test("Speichert Hermes während einer Lesung des Bestands einen Anruf und dessen Meldung, zeigt sie keins von beiden und die nächste Lesung beide", FALL, async (t) => {
  const db = await neueHermesDatenbank();

  const waehrenddessen = await leseWaehrendGeschriebenWird(t, db, anrufUndMeldungSpeichern);

  assert.deepEqual(kennungen(waehrenddessen), { anrufe: [], meldungen: [] }, "die laufende Lesung zeigt den Stand von ihrem Beginn");
  assert.deepEqual(kennungen(await leseBestand(db)), { anrufe: ["c1"], meldungen: ["m1"] }, "die nächste Lesung zeigt beides");
});

test("Ändert Hermes während einer Lesung des Bestands die Kundenzeile, gelingen die Lesung und die Änderung", FALL, async (t) => {
  const db = await neueHermesDatenbank();
  await db.query("UPDATE tenant SET kyc_level = NULL, status = 'active' WHERE id = $1", [KUNDE]);

  const waehrenddessen = await leseWaehrendGeschriebenWird(t, db, async (schreiber) => {
    await schreiber.query("UPDATE tenant SET status = 'suspended' WHERE id = $1", [KUNDE]);
    await anrufUndMeldungSpeichern(schreiber);
  });
  const danach = await leseBestand(db);

  const statusIn = ({ tenants }) => tenants.find(({ id }) => id === KUNDE).status;
  assert.equal(statusIn(waehrenddessen), "active", "die laufende Lesung zeigt den Kunden wie zu ihrem Beginn");
  assert.equal(statusIn(danach), "suspended", "die nächste Lesung zeigt die Änderung");
});
