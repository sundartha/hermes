import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore } from "../pg-helpers.js";
import { stoereDatenbank } from "./datenbank-stoerung.js";

test("Scheitert eine Migration beim Start, nennt die Meldung ihre Datei und den Grund der Datenbank", async (t) => {
  const { db } = await makePgTestStore();
  await db.query("DELETE FROM schema_migrations WHERE version = 2");
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "schema_migrations", bei: "INSERT" });
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };

  await assert.rejects(makePgStore(runner).init(), { message: `Migration fehlgeschlagen (0002_versionstabelle.sql): ${stoerung.meldung}` });
  await stoerung.beheben();
});
