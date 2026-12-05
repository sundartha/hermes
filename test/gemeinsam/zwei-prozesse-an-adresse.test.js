import assert from "node:assert/strict";
import { test } from "node:test";

import { echteDatenbank, mitVerbindung } from "./echtes-postgres.js";
import * as zweiProzesse from "./zwei-prozesse-an-adresse.js";

const HTTP_OK = 200;
const SAUBER_BEENDET = 0;
const ZEITGRENZE_MS = 90_000;
const MANDANTEN_SQL = "SELECT count(*)::int AS anzahl FROM tenant";

test(
  "Zwei Prozesse an einer Adresse: A und B starten gegen dieselbe echte Datenbank, melden ihre Startzeile und beenden sich sauber",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    assert.equal(typeof zweiProzesse.zweiProzesseAnAdresse, "function", "die Hilfe zweiProzesseAnAdresse fehlt");
    const db = await echteDatenbank(t);
    if (!db) return;
    const { a, b } = await zweiProzesse.zweiProzesseAnAdresse(t, db.adresse);
    assert.notEqual(a.port, b.port);
    for (const prozess of [a, b]) {
      const antwort = await zweiProzesse.anfrage(prozess, "/healthz");
      assert.equal(antwort.status, HTTP_OK);
      assert.ok(prozess.stdout.includes(`laeuft auf http://localhost:${prozess.port}`), prozess.stdout);
    }
    const mandanten = await mitVerbindung(db.adresse, (verbindung) => verbindung.query(MANDANTEN_SQL));
    assert.ok(mandanten.rows[0].anzahl >= 1, "beide Prozesse haben die Datenbank angelegt und gefüllt");
    assert.equal(await zweiProzesse.beenden(b), SAUBER_BEENDET);
    assert.equal(await zweiProzesse.beenden(a), SAUBER_BEENDET);
  },
);
