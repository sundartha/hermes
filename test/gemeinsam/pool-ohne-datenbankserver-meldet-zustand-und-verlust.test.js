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
const VERLUST_ZEILE = "[pool:haupt] Verbindung im Leerlauf verloren: terminating connection";

test("B8-Pool ohne Datenbankserver: der pg-Speicher meldet Warteschlange und offene Verbindungen seines Pools; ein Verlust im Leerlauf wird geloggt statt zu werfen", async () => {
  const pools = poolAufTestdatenbank(await neueTestdatenbank());
  Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
  const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
  const pool = hauptPoolAus(pools);
  assert.deepEqual(pool.optionen, hauptPoolOptionen("postgres://attrappe.invalid/hermes"));
  pool.waitingCount = WARTENDE_ANFRAGEN;
  pool.totalCount = OFFENE_VERBINDUNGEN;
  assert.deepEqual(speicher.poolZustand(), {
    wartend: WARTENDE_ANFRAGEN,
    offen: OFFENE_VERBINDUNGEN,
  });
  const zeilen = fehlerausgabeVon(() => pool.emit("error", new Error("terminating connection")));
  assert.deepEqual(zeilen, [VERLUST_ZEILE]);
});
