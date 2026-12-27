import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { mitVerbindung, POSTGRES_VARIABLE } from "./echtes-postgres.js";
import { anrufEinfuegen, wertVon, zeitpunkt } from "./kennzahlen-anrufe.js";

const ROLLE = "kennzahlen_leser";
const MELDESPERRE = [1_212_369_235, 3];
const ZEITGRENZE_MS = 120_000;
const POSTGRES_DA = Boolean(process.env[POSTGRES_VARIABLE]);
const FALL = { timeout: ZEITGRENZE_MS, skip: POSTGRES_DA ? false : `kein Postgres (${POSTGRES_VARIABLE} fehlt)` };

assert.ok(POSTGRES_DA || !process.env.CI, `${POSTGRES_VARIABLE} fehlt unter CI: der Test darf nicht still entfallen`);

async function hermesAufPostgresStarten() {
  process.env.HERMES_TESTDATENBANK = "postgres";
  const { laufClients, starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
  const laufendesHermes = await starteHermesMitPglite({
    alarmPostfach: "",
    zusatzRollen: [ROLLE],
    appRolleDatenbankAnlegen: true,
    appRolleVerwaltetZusatzRollen: true,
    appRolleErstelltRollen: true,
    clientBruecke: true,
    unterKennzahlenLeser: true,
    kennzahlenAdresse: "postgres://kennzahlen-leser-attrappe.invalid/hermes",
    ohneStartanruf: true,
  });
  const { db } = laufendesHermes();
  await anrufEinfuegen(db, {
    started_at: zeitpunkt(0, "09:00:00"),
    answered_at: zeitpunkt(0, "09:01:00"),
    ended_at: zeitpunkt(0, "09:05:00"),
  });
  return { db, laufClients, store: await import("../../src/store/eingang.js") };
}

const hermes = POSTGRES_DA ? await hermesAufPostgresStarten() : null;

const mitAndererVerbindung = async (arbeit) => mitVerbindung(await hermes.db.adresse(), arbeit);

async function nimmtMeldesperre(verbindung) {
  const { rows } = await verbindung.query("SELECT pg_try_advisory_lock($1, $2) AS erhalten", MELDESPERRE);
  return rows[0].erhalten;
}

const sperreIstVergeben = () => mitAndererVerbindung(async (verbindung) => !(await nimmtMeldesperre(verbindung)));

const datenbankGibtSperrenFrei = () => hermes.db.query("SELECT pg_advisory_unlock_all()");

function hermesBemerktAbbruch() {
  mock.method(console, "error", () => {});
  hermes.laufClients.at(-1).emit("error", new Error("Verbindung abgebrochen"));
  mock.restoreAll();
}

function gemeldeteAnrufe() {
  const zeilen = hermes.store.kennzahlenMomentaufnahme();
  return zeilen && wertVon(zeilen, "anrufe_heute", { richtung: "outbound", ergebnis: "angenommen" });
}

async function gemeldetNachTakt() {
  await hermes.store.kennzahlenTakt();
  return gemeldeteAnrufe();
}

test("Schon nach dem Start hält Hermes die Meldesperre, eine zweite Verbindung bekommt sie nicht", FALL, async () => {
  assert.equal(await sperreIstVergeben(), true);
});

test("Hält eine andere Verbindung die Meldesperre, meldet Hermes keinen Messwert; ist sie wieder frei, meldet er ihn", FALL, async () => {
  assert.equal(await gemeldetNachTakt(), 1, "Vorbedingung: Hermes meldet");

  await mitAndererVerbindung(async (andere) => {
    await datenbankGibtSperrenFrei();
    assert.equal(await nimmtMeldesperre(andere), true, "Vorbedingung: die andere Verbindung hält die Sperre");
    hermesBemerktAbbruch();
    assert.equal(gemeldeteAnrufe(), null, "nach dem Abbruch gibt es sofort keinen Messwert mehr");
    assert.equal(await gemeldetNachTakt(), null, "der erste Takt meldet nichts");
    const verbindungen = hermes.laufClients.length;
    assert.equal(await gemeldetNachTakt(), null, "auch der nächste Takt meldet nichts");
    assert.equal(hermes.laufClients.length, verbindungen, "das Warten auf die Sperre öffnet keine weiteren Verbindungen");
  });

  assert.equal(await gemeldetNachTakt(), 1);
  assert.equal(await sperreIstVergeben(), true, "wer meldet, hält die Sperre");
});

test("Bricht die Verbindung ab und niemand nimmt die Meldesperre, meldet Hermes beim nächsten Takt wieder und hält sie erneut", FALL, async () => {
  assert.equal(await gemeldetNachTakt(), 1, "Vorbedingung: Hermes meldet");
  await datenbankGibtSperrenFrei();
  hermesBemerktAbbruch();
  assert.equal(gemeldeteAnrufe(), null, "nach dem Abbruch gibt es sofort keinen Messwert mehr");

  assert.equal(await gemeldetNachTakt(), 1);
  assert.equal(await sperreIstVergeben(), true, "wer meldet, hält die Sperre");
});
