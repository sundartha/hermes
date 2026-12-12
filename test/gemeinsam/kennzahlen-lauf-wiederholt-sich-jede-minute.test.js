import { EventEmitter } from "node:events";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { laufClients, starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";

const ROLLE = "kennzahlen_leser";
const TAKT_MS = 60000;
const ABFRAGE_BEGINN = "SELECT messwert";
const ZEITGRENZE_MS = 120_000;
const LEBENSDAUER_MS = 15000;

mock.timers.enable({ apis: ["setInterval"] });

const laufendesHermes = await starteHermesMitPglite({
  alarmPostfach: "",
  zusatzRollen: [ROLLE],
  appRolleDatenbankAnlegen: true,
  appRolleVerwaltetZusatzRollen: true,
  appRolleErstelltRollen: true,
  clientBruecke: true,
  unterKennzahlenLeser: true,
  kennzahlenAdresse: "postgres://kennzahlen-leser-attrappe.invalid/hermes",
  ohneStartanruf: true,
});

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

const gezaehlt = new EventEmitter();

test("Der Lauf liest die Sicht alle 60 Sekunden erneut", { timeout: ZEITGRENZE_MS }, async (t) => {
  const client = laufClients.at(-1);
  const echteAbfrage = client.query.bind(client);
  let abfragen = 0;
  client.query = (...argumente) => {
    if (String(argumente[0]).startsWith(ABFRAGE_BEGINN)) {
      abfragen += 1;
      gezaehlt.emit("aenderung", "abfrage");
    }
    return echteAbfrage(...argumente);
  };
  mock.timers.tick(TAKT_MS - 1);
  for (let runde = 0; runde < 20; runde += 1) await naechsteRunde();
  assert.equal(abfragen, 0, "vor Ablauf der Minute kein neuer Takt");
  mock.timers.tick(1);
  await laufendesHermes().warteBis(t, () => abfragen >= 1, [gezaehlt]);
  assert.equal(abfragen, 1, "nach 60 Sekunden ein neuer Takt");
  assert.ok(laufendesHermes());
});

test("Ein zweiter Start des Laufs stellt keinen zweiten Minutentakt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const store = await import("../../src/store.js");
  await store.starteKennzahlenLauf();
  const echtesVerbinden = pg.Pool.prototype.connect;
  let rollenPruefungen = 0;
  mock.method(pg.Pool.prototype, "connect", async function verbinden(...argumente) {
    const client = await echtesVerbinden.apply(this, argumente);
    const echteAbfrage = client.query;
    return {
      ...client,
      query: (text, ...rest) => {
        if (String(text).includes("pg_roles")) {
          rollenPruefungen += 1;
          gezaehlt.emit("aenderung", "rollenpruefung");
        }
        return echteAbfrage(text, ...rest);
      },
    };
  });
  try {
    mock.timers.tick(TAKT_MS);
    await laufendesHermes().warteBis(t, () => rollenPruefungen >= 1, [gezaehlt]);
    for (let runde = 0; runde < 20; runde += 1) await naechsteRunde();
  } finally {
    pg.Pool.prototype.connect = echtesVerbinden;
  }
  assert.equal(rollenPruefungen, 1, "ein Takt je Minute, nicht einer je Start");
});

test("Der Minutentakt hält den Prozess nicht offen: ein Prozess mit gestartetem Lauf endet von selbst", () => {
  const [datenbankHilfe, poolHilfe, speicher] = [
    new URL("../pglite-helfer.js", import.meta.url).href,
    new URL("../abrechnung/server-mit-testdatenbank.js", import.meta.url).href,
    new URL("../../src/store.js", import.meta.url).href,
  ].map((adresse) => JSON.stringify(adresse));
  const skript = [
    'import { test } from "node:test";',
    `import { neuePglite } from ${datenbankHilfe};`,
    `import { poolAufPglite } from ${poolHilfe};`,
    `import { oeffneSpeicher, starteKennzahlenLauf } from ${speicher};`,
    'test("Kennzahlen-Lauf starten", async () => {',
    "  poolAufPglite(await neuePglite());",
    "  await oeffneSpeicher();",
    "  await starteKennzahlenLauf();",
    "});",
  ].join("\n");
  const ergebnis = spawnSync(process.execPath, ["--input-type=module", "-e", skript], {
    env: { ...process.env, NODE_ENV: "test", ...pgSpeicherUmgebung("postgres://kennzahlen-lauf.invalid/hermes") },
    timeout: LEBENSDAUER_MS,
    encoding: "utf8",
  });
  assert.equal(ergebnis.signal, null, `der Prozess endete nicht von selbst: ${ergebnis.stderr}`);
  assert.equal(ergebnis.status, 0, `${ergebnis.stdout}${ergebnis.stderr}`);
});
