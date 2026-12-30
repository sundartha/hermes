import assert from "node:assert/strict";
import { test } from "node:test";

import { starteMailAttrappe } from "../anrufe/mail-attrappe.js";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { mitGestartetemHermes } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { angaben, LOGIN_UMGEBUNG, widerrufe } from "./widerruf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const INSTANZEN = 2;
const UNSERE_ADRESSE = "kontakt@sundartha.com";
const KUNDEN = ["erste@kunde.example", "zweite@kunde.example", "dritte@kunde.example"];
const EINE_STUNDE_ALT_SQL = `UPDATE widerruf
  SET eingegangen_at = eingegangen_at - interval '1 hour', zustellung_ab = zustellung_ab - interval '1 hour'`;
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl, pg_sleep(0.02) FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%widerruf%'`;
const OFFENE_SQL = `SELECT count(*)::int AS anzahl, pg_sleep(0.02) FROM widerruf
  WHERE bestaetigt_at IS NULL OR gemeldet_at IS NULL`;

async function bisAnzahl(t, verbindung, { sql, anzahl, fehlt }) {
  let gelesen;
  const zaehlen = async (abbruch) => {
    while (gelesen !== anzahl) {
      abbruch.throwIfAborted();
      ({ anzahl: gelesen } = (await verbindung.query(sql)).rows[0]);
    }
  };
  await warteAuf(() => `${fehlt} (gezählt: ${gelesen}, erwartet: ${anzahl})`, zaehlen, t.signal);
}

async function hinterlasseOffeneWiderrufe(adresse, { mail, umgebung }) {
  const wiederAnnehmen = [...KUNDEN, UNSERE_ADRESSE].map((empfaenger) => mail.lehneAb(empfaenger));
  await mitGestartetemHermes(adresse, umgebung, async (srv) => {
    for (const email of KUNDEN) {
      const { status, koerper } = await widerrufe(srv, angaben({ email }));
      assert.equal(status, HTTP_OK);
      assert.equal(koerper.confirmationSent, false);
    }
  });
  for (const annehmen of wiederAnnehmen) annehmen();
  await mitVerbindung(adresse, (verbindung) => verbindung.query(EINE_STUNDE_ALT_SQL));
}

test(
  "Der Nachlauf für offene Widerrufe läuft auf zwei Instanzen gleichzeitig los: jede Mail geht zusammen genau einmal raus",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (process.env.CI && !process.env[POSTGRES_VARIABLE]) {
      assert.fail(`${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
    }
    const datenbank = await echteDatenbankMitRolle(t);
    if (!datenbank) return;
    const mail = await starteMailAttrappe();
    t.after(() => mail.schliessen());
    const umgebung = { ...LOGIN_UMGEBUNG, ...mail.umgebung };
    await hinterlasseOffeneWiderrufe(datenbank.adresse, { mail, umgebung });
    const vorher = new Map(KUNDEN.map((email) => [email, mail.versuche(email)]));

    const { a, b } = await zweiProzesseAnAdresse(t, datenbank.adresse, umgebung);
    await mitVerbindung(datenbank.adresse, async (sperre) => {
      await sperre.query("BEGIN");
      await sperre.query("LOCK TABLE widerruf IN SHARE MODE");
      const nachlaeufe = Promise.all([a, b].map((instanz) => instanz.hintergrund.starte("widerruf")));
      nachlaeufe.catch(() => {});
      await mitVerbindung(datenbank.adresse, (verbindung) =>
        bisAnzahl(t, verbindung, { sql: WARTENDE_SQL, anzahl: INSTANZEN, fehlt: "nicht auf jeder Instanz wartet ein Nachlauf auf die Sperre" }),
      );
      await sperre.query("COMMIT");
      await nachlaeufe;
      await bisAnzahl(t, sperre, { sql: OFFENE_SQL, anzahl: 0, fehlt: "der Nachlauf hat nicht alle offenen Mails verschickt" });
    });

    for (const email of KUNDEN) {
      assert.equal(mail.versuche(email) - vorher.get(email), 1, `Bestätigungen an ${email}`);
      assert.equal(mail.an(UNSERE_ADRESSE).filter(({ text }) => text.includes(email)).length, 1, `Meldungen an uns zu ${email}`);
    }
  },
);
