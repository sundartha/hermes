import assert from "node:assert/strict";
import { test } from "node:test";

import { ROOT } from "../helpers.js";
import { mitVerbindung } from "./postgres-datenbank.js";
import { setzeFrist } from "./frist-setzen.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { skriptLauf } from "./skript-lauf.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";

const ZEITGRENZE_MS = 120_000;
const A = "t_vfz_a";
const SKRIPT = `const { oeffneSpeicherAn } = await import("./test/gemeinsam/speicher-oeffnen.js");
const speicher = await oeffneSpeicherAn(await import("./src/store/eingang.ts"));
const treffer = await speicher.faelligeFristen({ art: "vorspann", limitJeMandant: 10, leaseMs: 60000 });
process.stdout.write("ERGEBNIS:" + JSON.stringify(treffer.map((eintrag) => eintrag.callId + ":" + eintrag.frist)));
process.exit(0);`;

async function lauf(adresse) {
  const { status, stdout, ausgabe } = await skriptLauf("Abfrage fälliger Fristen", [process.execPath, "--input-type=module", "-e", SKRIPT], {
    cwd: ROOT,
    env: kindUmgebung({ NODE_ENV: "test", ...pgSpeicherUmgebung(adresse) }),
  });
  assert.equal(status, 0, ausgabe);
  return JSON.parse(stdout.split("ERGEBNIS:").at(-1));
}

test("Vorspann-Fristen auf echtem Postgres: zwei Prozesse gleichzeitig holen jede faellige Frist genau einmal, ungesetzte nie", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  assert.deepEqual(await lauf(db.adresse), []);
  await mitVerbindung(db.adresse, async (verbindung) => {
    verbindung.on("error", () => {});
    await verbindung.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [A]);
    await verbindung.query("BEGIN");
    await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [A]);
    for (const id of ["z1", "z2", "z3", "z4"]) {
      await verbindung.query(
        `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at)
         VALUES ($1, $2, 'tok', 'satz', now() + interval '1 hour')`,
        [id, A],
      );
      for (const art of ["klingel", "elBein"])
        await setzeFrist((text, werte) => verbindung.query(text, werte), { callId: id, art, inZeit: "-1 minute" });
    }
    await verbindung.query(
      "INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at) VALUES ('z_ohne', $1, 'tok', 'satz', now() + interval '1 hour')",
      [A],
    );
    await verbindung.query("COMMIT");
  });
  const [erster, zweiter] = await Promise.all([lauf(db.adresse), lauf(db.adresse)]);
  const alle = ["z1", "z2", "z3", "z4"].flatMap((id) => [`${id}:klingel`, `${id}:elBein`]).sort();
  assert.deepEqual([...erster, ...zweiter].sort(), alle);
});
