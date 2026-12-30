import { test } from "node:test";

import { neueTestdatenbank } from "../testdatenbank.js";
import { stoereDatenbank } from "./datenbank-stoerung.js";

const db = await neueTestdatenbank();
await db.exec("CREATE TABLE probe (id text PRIMARY KEY, wert int); INSERT INTO probe VALUES ('x', 1), ('y', 1)");
const sql = (text) => db.query(text);

const updateVon = (id) => ({ tabelle: "probe", bei: "UPDATE", wenn: `OLD.id = '${id}'` });

test("griff nie", async (t) => {
  await stoereDatenbank(t, sql, updateVon("x"));
  await sql("UPDATE probe SET wert = 2 WHERE id = 'y'");
});

test("griff", async (t) => {
  await stoereDatenbank(t, sql, updateVon("x"));
  await sql("UPDATE probe SET wert = 2 WHERE id = 'x'").catch(() => undefined);
});

test("griff, Datenbank vor dem Testende geschlossen", async (t) => {
  let offen = true;
  const bisZumSchliessen = async (text) => {
    if (!offen) throw new Error("Die Testdatenbank ist geschlossen.");
    return db.query(text);
  };
  await stoereDatenbank(t, bisZumSchliessen, updateVon("y"));
  await sql("UPDATE probe SET wert = 3 WHERE id = 'y'").catch(() => undefined);
  offen = false;
});
