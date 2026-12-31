import { test } from "node:test";
import assert from "node:assert/strict";

import { neueTestdatenbank } from "../testdatenbank.js";
import { hauptPoolAus, poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { fehlerausgabeVon } from "./fehlerausgabe.js";
import { hauptPoolOptionen } from "../../src/utils/pg-pool.ts";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const WARTENDE_ANFRAGEN = 3;
const OFFENE_VERBINDUNGEN = 7;

const pools = poolAufTestdatenbank(await neueTestdatenbank());
Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const pool = hauptPoolAus(pools);

test("Der Speicher öffnet den Hauptpool mit dessen Grenzen und meldet wartende Anfragen und offene Verbindungen", () => {
  assert.deepEqual(pool.optionen, hauptPoolOptionen("postgres://attrappe.invalid/hermes"));
  pool.waitingCount = WARTENDE_ANFRAGEN;
  pool.totalCount = OFFENE_VERBINDUNGEN;
  assert.deepEqual(speicher.poolZustand(), { wartend: WARTENDE_ANFRAGEN, offen: OFFENE_VERBINDUNGEN });
});

test("Geht eine ruhende Datenbankverbindung verloren, stürzt Hermes nicht ab", () => {
  fehlerausgabeVon(() => {
    assert.doesNotThrow(() => pool.emit("error", new Error("terminating connection")));
  });
});
