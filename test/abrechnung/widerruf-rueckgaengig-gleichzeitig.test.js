import assert from "node:assert/strict";
import { test } from "node:test";

import { starteMailAttrappe } from "../anrufe/mail-attrappe.js";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { warteBis } from "../pg-helpers.js";
import { angaben, LOGIN_UMGEBUNG, macheRueckgaengig, schluesselAus, UNSERE_ADRESSE, widerrufe } from "./widerruf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl, pg_sleep(0.02) FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock'`;

async function bisAlleWarten(verbindung, anzahl, signal) {
  let wartende = 0;
  while (wartende < anzahl && !signal.aborted) {
    const { rows } = await verbindung.query(WARTENDE_SQL);
    wartende = rows[0].anzahl;
  }
}

function treffenBeimSpeichernAufeinander(adresse, klicks) {
  return mitVerbindung(adresse, async (sperre) => {
    await sperre.query("BEGIN");
    await sperre.query("LOCK TABLE widerruf IN SHARE MODE");
    const abbruch = new AbortController();
    const antworten = Promise.all(klicks.map((klick) => klick()));
    try {
      await mitVerbindung(adresse, (verbindung) => Promise.race([bisAlleWarten(verbindung, klicks.length, abbruch.signal), antworten]));
    } finally {
      abbruch.abort();
      await sperre.query("COMMIT");
    }
    return antworten;
  });
}

test(
  "Zwei gleichzeitige Klicks auf „rückgängig machen“ an zwei Instanzen: beide bekommen dieselbe Antwort, wir genau eine Mail",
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
    const rueckgaengigFuer = (email) => mail.an(UNSERE_ADRESSE).filter(({ betreff, text }) => betreff.includes("rückgängig gemacht") && text.includes(email));
    const schluesselFuer = async (email) => {
      assert.equal((await widerrufe(a, angaben({ email }))).status, HTTP_OK);
      return schluesselAus(mail.an(email)[0]);
    };
    const schluessel = await schluesselFuer("gleichzeitig@kunde.example");
    const spaeterer = await schluesselFuer("spaeterer@kunde.example");

    const antworten = await treffenBeimSpeichernAufeinander(
      datenbank.adresse,
      [a, b].map((instanz) => () => macheRueckgaengig(instanz, { schluessel })),
    );
    for (const { status, koerper } of antworten) {
      assert.equal(status, HTTP_OK);
      assert.equal(koerper.status, "undone");
    }

    for (const instanz of [a, b]) assert.equal((await macheRueckgaengig(instanz, { schluessel: spaeterer })).status, HTTP_OK);
    await warteBis(t, { quellen: [mail.ereignisse] }, () => rueckgaengigFuer("gleichzeitig@kunde.example").length > 0 && rueckgaengigFuer("spaeterer@kunde.example").length > 0);
    assert.equal(rueckgaengigFuer("gleichzeitig@kunde.example").length, 1);
  },
);
