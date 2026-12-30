import assert from "node:assert/strict";
import { test } from "node:test";

import { starteMailAttrappe } from "../anrufe/mail-attrappe.js";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { angaben, LOGIN_UMGEBUNG, widerrufe } from "./widerruf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_TOO_MANY_REQUESTS = 429;
const GLEICHZEITIG = 20;
const WIDERRUFE_JE_ADRESSE = 5;
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl, pg_sleep(0.02) FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock'`;

function bisAlleWarten(adresse, signal) {
  return mitVerbindung(adresse, async (verbindung) => {
    let wartende = 0;
    while (wartende < GLEICHZEITIG && !signal.aborted) {
      const { rows } = await verbindung.query(WARTENDE_SQL);
      wartende = rows[0].anzahl;
    }
  });
}

function treffenInDerDatenbankAufeinander(adresse, absenden) {
  return mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query("BEGIN");
    await verbindung.query("LOCK TABLE widerruf IN SHARE MODE");
    const abbruch = new AbortController();
    const antworten = absenden();
    try {
      await Promise.race([bisAlleWarten(adresse, abbruch.signal), antworten]);
    } finally {
      abbruch.abort();
      await verbindung.query("COMMIT");
    }
    return antworten;
  });
}

test(
  "20 gleichzeitige Widerrufe derselben Adresse an zwei Instanzen: genau 5 werden angenommen und bestätigt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (process.env.CI && !process.env[POSTGRES_VARIABLE]) {
      assert.fail(`${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
    }
    const datenbank = await echteDatenbankMitRolle(t);
    if (!datenbank) return;
    const mail = await starteMailAttrappe();
    t.after(() => mail.schliessen());
    const { a, b } = await zweiProzesseAnAdresse(t, datenbank.adresse, { ...LOGIN_UMGEBUNG, ...mail.umgebung });
    const email = "gleichzeitig@kunde.example";

    for (const instanz of [a, b]) {
      const { status } = await widerrufe(instanz, angaben({ email: "vorab@kunde.example" }));
      assert.equal(status, HTTP_OK, "jede Instanz nimmt einen einzelnen Widerruf an");
    }

    const antworten = await treffenInDerDatenbankAufeinander(datenbank.adresse, () =>
      Promise.all(Array.from({ length: GLEICHZEITIG }, (_, index) => widerrufe(index % 2 === 0 ? a : b, angaben({ email })))),
    );

    const verteilung = {};
    for (const { status } of antworten) verteilung[status] = (verteilung[status] ?? 0) + 1;
    assert.deepEqual(verteilung, {
      [HTTP_OK]: WIDERRUFE_JE_ADRESSE,
      [HTTP_TOO_MANY_REQUESTS]: GLEICHZEITIG - WIDERRUFE_JE_ADRESSE,
    });
    assert.equal(mail.an(email).length, WIDERRUFE_JE_ADRESSE);
  },
);
