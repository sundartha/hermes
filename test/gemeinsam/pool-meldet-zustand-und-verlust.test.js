import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { echteDatenbank } from "./postgres-datenbank.js";
import { fehlerausgabeVonAsync } from "./fehlerausgabe.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const ZEITGRENZE_MS = 120_000;
const VERLUST_ZEILE = "[pool:haupt] Verbindung im Leerlauf verloren:";
const ALLE_ANDEREN_VERBINDUNGEN =
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()";

function poolEreignisseMelden(t) {
  const ereignisse = new EventEmitter();
  const Basis = pg.Pool;
  pg.Pool = class MeldenderPool extends Basis {
    constructor(optionen) {
      super(optionen);
      for (const art of ["connect", "remove", "error"]) this.on(art, () => ereignisse.emit("aenderung", art));
    }
  };
  t.after(() => {
    pg.Pool = Basis;
  });
  return ereignisse;
}

test("B8-Pool: der Speicher meldet den Pool; verlorene Leerlauf-Verbindungen werden geloggt statt den Prozess zu stuerzen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  Object.assign(process.env, pgSpeicherUmgebung(db.adresse));
  const poolEreignisse = poolEreignisseMelden(t);
  const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
  const { warteBis } = await import("../pg-helpers.js");
  await speicher.pruefeVerbindung();
  const zustand = speicher.poolZustand();
  assert.equal(zustand.wartend, 0);
  assert.ok(zustand.offen >= 1);
  const verbindung = await db.verbinden();
  const zeilen = await fehlerausgabeVonAsync(async () => {
    await verbindung.query(ALLE_ANDEREN_VERBINDUNGEN);
    await warteBis(t, { quellen: [poolEreignisse] }, () => speicher.poolZustand().offen === 0);
  });
  assert.ok(zeilen.some((zeile) => zeile.startsWith(VERLUST_ZEILE)));
  assert.equal(speicher.poolZustand().offen, 0);
});
