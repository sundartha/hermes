import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { echteDatenbank } from "./postgres-datenbank.js";
import { fehlerausgabeVonAsync } from "./fehlerausgabe.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const ZEITGRENZE_MS = 120_000;
const ALLE_ANDEREN_VERBINDUNGEN =
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()";

function poolEreignisseMelden(t) {
  const ereignisse = new EventEmitter();
  const Basis = pg.Pool;
  pg.Pool = class MeldenderPool extends Basis {
    constructor(optionen) {
      super(optionen);
      for (const art of ["connect", "remove"]) this.on(art, () => ereignisse.emit("aenderung", art));
    }
  };
  t.after(() => {
    pg.Pool = Basis;
  });
  return ereignisse;
}

test("Verliert Hermes alle ruhenden Verbindungen zur Datenbank, läuft es weiter, und die nächste Abfrage gelingt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  Object.assign(process.env, pgSpeicherUmgebung(db.adresse));
  const poolEreignisse = poolEreignisseMelden(t);
  const speicher = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
  const { warteBis } = await import("../pg-helpers.js");
  await speicher.pruefeVerbindung();
  const zustand = speicher.poolZustand();
  assert.equal(zustand.wartend, 0);
  assert.ok(zustand.offen >= 1);
  const verbindung = await db.verbinden();
  await fehlerausgabeVonAsync(async () => {
    await verbindung.query(ALLE_ANDEREN_VERBINDUNGEN);
    await warteBis(t, { quellen: [poolEreignisse] }, () => speicher.poolZustand().offen === 0);
  });
  await assert.doesNotReject(speicher.pruefeVerbindung());
});
