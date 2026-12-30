import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";

import { starteHermesAufPostgresBisAustritt } from "../anrufe/hermes-mit-postgres.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";

async function belegePortAufAllenAdressen(t) {
  const belegender = createServer((verbindung) => verbindung.destroy());
  belegender.listen(0);
  await once(belegender, "listening");
  t.after(() => new Promise((fertig) => belegender.close(fertig)));
  return belegender.address().port;
}

test("Ist der Port schon belegt, endet Hermes mit Exit-Code 1 und nennt EADDRINUSE", async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const port = await belegePortAufAllenAdressen(t);

  const { code, output } = await starteHermesAufPostgresBisAustritt(
    db.adresse,
    pgStartUmgebung(db.adresse, { PORT: String(port) }),
  );

  assert.equal(code, 1, `erwartet Exit-Code 1, Ausgabe:\n${output}`);
  assert.match(output, /EADDRINUSE/, "die Ausgabe muss den Grund nennen");
  assert.doesNotMatch(output, /laeuft auf http/, "Hermes darf sich nicht als bereit melden");
});
