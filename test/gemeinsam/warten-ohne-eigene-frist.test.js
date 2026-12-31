import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";

import { kindAnbinden } from "../abrechnung/nachbuchlauf-hilfen.js";
import { sperreDatenbank } from "../anrufe/hermes-mit-postgres.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { frageKind } from "./kind-fragen.js";

const ZEITGRENZE = { timeout: 60_000 };
const EXIT_DES_KINDES = 3;

const KIND = `
process.on("message", ({ art }) => {
  if (art === "stirb") process.exit(${EXIT_DES_KINDES});
});
`;

function starteKind(t) {
  const kind = spawn(process.execPath, ["-e", KIND], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const beendet = once(kind, "exit");
  t.after(async () => {
    kind.kill("SIGTERM");
    await beendet;
  });
  return kind;
}

const AUFTRAGSWEGE = {
  "Auftrag an Hermes auf der Testdatenbank": frageKind,
  "Auftrag an Hermes im Nachbuchlauf": (kind, auftrag) => kindAnbinden(kind).auftrag(auftrag),
};

for (const [name, beauftrage] of Object.entries(AUFTRAGSWEGE)) {
  test(`${name}: endet der Prozess ohne Antwort, ist der Test sofort rot und nennt Exit-Code und Auftrag`, ZEITGRENZE, async (t) => {
    const kind = starteKind(t);
    await assert.rejects(beauftrage(kind, { art: "stirb" }), ({ message }) => {
      assert.match(message, new RegExp(`beendet \\(code ${EXIT_DES_KINDES}\\)`));
      assert.match(message, /stirb/);
      return true;
    });
  });
}

test("Datenbank sperren: endet eine Sitzung erst beim zweiten Versuch, ist die Datenbank danach trotzdem gesperrt", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const verwaltung = await db.verbinden();
  const versuche = [];
  const sql = async (text, werte) => {
    versuche.push(text);
    if (versuche.length === 1) return { rows: [{ pid: 1, beendet: false }] };
    return verwaltung.query(text, werte);
  };
  await sperreDatenbank(sql, db);
  assert.equal(versuche.length, 2);
});
