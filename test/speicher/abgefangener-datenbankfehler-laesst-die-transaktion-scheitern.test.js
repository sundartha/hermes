import assert from "node:assert/strict";
import { test } from "node:test";

import { inEigenerTransaktion, makePortalStore } from "../../src/store/eingang.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const KUNDE = "t_abgefangener_fehler";
const GRUND = "Die Testnotiz muss sofort sichtbar sein";

const alsKunde = (db, arbeit) => makePortalStore({ withClient: (lauf) => lauf(db) }).withTenant(KUNDE, () => arbeit(db));
const alsEigeneTransaktion = (db, arbeit) => inEigenerTransaktion(db, { grund: GRUND }, () => arbeit(db));

const WEGE = [
  ["die Arbeit fuer einen Kunden", alsKunde, "Transaktion nicht gespeichert, ein Datenbankfehler darin wurde abgefangen"],
  [
    "eine eigene Transaktion",
    alsEigeneTransaktion,
    "Transaktion nicht gespeichert, ein Datenbankfehler darin wurde abgefangen (eigene Transaktion: Die Testnotiz muss sofort sichtbar sein)",
  ],
];

async function datenbankMitNotizen() {
  const db = await neueTestdatenbank();
  await db.exec("CREATE TABLE notiz (text text PRIMARY KEY)");
  return db;
}

const notizSchreiben = (db, text) => db.query("INSERT INTO notiz VALUES ($1)", [text]);
const notizen = async (db) => (await db.query("SELECT text FROM notiz ORDER BY text")).rows.map(({ text }) => text);

async function doppelteNotizAbfangen(db) {
  await notizSchreiben(db, "erste");
  await assert.rejects(notizSchreiben(db, "erste"), { code: "23505" });
  return "erledigt";
}

async function doppelteNotizMitSavepointZuruecknehmen(db) {
  await notizSchreiben(db, "erste");
  await db.query("SAVEPOINT doppelt");
  await assert.rejects(notizSchreiben(db, "erste"), { code: "23505" });
  await db.query("ROLLBACK TO SAVEPOINT doppelt");
  await notizSchreiben(db, "zweite");
  return "erledigt";
}

for (const [weg, ausfuehren, meldung] of WEGE) {
  test(`faengt der Code einen Datenbankfehler ab und macht weiter, meldet ${weg} einen Fehler statt Erfolg, denn gespeichert ist nichts`, async () => {
    const db = await datenbankMitNotizen();

    await assert.rejects(ausfuehren(db, doppelteNotizAbfangen), { message: meldung });

    assert.deepEqual(await notizen(db), []);
  });

  test(`nimmt der Code einen Datenbankfehler mit einem Savepoint zurueck, speichert ${weg} alles andere und meldet Erfolg`, async () => {
    const db = await datenbankMitNotizen();

    assert.equal(await ausfuehren(db, doppelteNotizMitSavepointZuruecknehmen), "erledigt");

    assert.deepEqual(await notizen(db), ["erste", "zweite"]);
  });
}
