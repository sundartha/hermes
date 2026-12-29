import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { laufClients, starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { anrufEinfuegen, wertVon, zeitpunkt } from "./kennzahlen-anrufe.js";
import { clientVerhalten } from "./kennzahlen-lauf-hilfen.js";

const ROLLE = "kennzahlen_leser";
const WERT = { richtung: "outbound", ergebnis: "angenommen" };

mock.timers.enable({ apis: ["setInterval"] });

const laufendesHermes = await starteHermesMitPglite({
  alarmPostfach: "",
  zusatzRollen: [ROLLE],
  appRolleDatenbankAnlegen: true,
  appRolleVerwaltetZusatzRollen: true,
  clientBruecke: true,
  unterKennzahlenLeser: true,
  kennzahlenAdresse: "postgres://kennzahlen-leser-attrappe.invalid/hermes",
  ohneStartanruf: true,
});

await anrufEinfuegen(laufendesHermes().db, {
  status: "completed",
  started_at: zeitpunkt(0, "09:00:00"),
  answered_at: zeitpunkt(0, "09:01:00"),
  ended_at: zeitpunkt(0, "09:05:00"),
});

let verhalten = null;

afterEach(() => {
  mock.restoreAll();
  verhalten?.zuruecksetzen();
  verhalten = null;
});

async function speicher() {
  laufClients.at(-1)?.emit("error", new Error("neu beginnen"));
  return import("../../src/store/eingang.js");
}

async function gesund() {
  const antwort = await laufendesHermes().anfrage("/healthz");
  assert.equal(antwort.status, 200);
}

test("S21: bricht die Verbindung im Leerlauf ab, öffnet der nächste Takt neu und liefert 1; /healthz antwortet 200", async () => {
  const store = await speicher();
  verhalten = clientVerhalten((_client, echt, ...argumente) => echt(...argumente));
  await store.kennzahlenTakt();
  const alt = verhalten.angelegt.at(-1);
  alt.emit("error", new Error("Connection terminated unexpectedly"));
  assert.equal(store.kennzahlenMomentaufnahme(), null);
  await store.kennzahlenTakt();
  const neu = verhalten.angelegt.at(-1);
  assert.notEqual(neu, alt);
  assert.equal(wertVon(store.kennzahlenMomentaufnahme(), "anrufe_heute", WERT), 1);
  await gesund();
});
