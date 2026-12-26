import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { ROOT, startServer } from "../helpers.js";
import { echteDatenbank } from "./echtes-postgres.js";
import { withoutGitVariables } from "./umgebung.mjs";
import { vorgaengerStarten } from "./vorgaenger.js";
import { anfrage, gemeinsameUmgebung } from "./zwei-prozesse.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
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
