import assert from "node:assert/strict";
import { test } from "node:test";

import pg from "pg";

import { config } from "../../src/config.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { leerePreisliste } from "../gemeinsam/preisliste-saat.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { legeLaufendenAnrufAn } from "./laufender-anruf.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const KUNDE = "t_abriss";
const ANRUF = "call_abriss";
const ABRISS = "Verbindung beim Zuruecknehmen abgerissen";
const BEGINN_SCHEITERT = "Verbindung beim Beginnen abgerissen";
const KEINE_VERBINDUNG = "timeout exceeded when trying to connect";
const ANRUF_SPEICHERN_SCHEITERT_SQL = `CREATE FUNCTION nicht_gespeichert() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Nicht gespeichert: %', TG_TABLE_NAME; END $$;
  CREATE TRIGGER nicht_gespeichert BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION nicht_gespeichert();`;

function mitAbrissBeimZuruecknehmen(db) {
  const zustand = { abriss: false, beginnScheitert: false };
  const pruefeBeginn = (text) => {
    if (zustand.beginnScheitert && text === "BEGIN") throw new Error(BEGINN_SCHEITERT);
  };
  const antworte = (text, ergebnis) => {
    if (zustand.abriss && text === "ROLLBACK") throw new Error(ABRISS);
    return ergebnis;
  };
  return {
    zustand,
    query: async (text, werte) => {
      pruefeBeginn(text);
      return antworte(text, await db.query(text, werte));
    },
    exec: async (text) => {
      pruefeBeginn(text);
      return antworte(text, await db.exec(text));
    },
  };
}

function merkeVerworfene(verworfen) {
  const NachgebauterPool = pg.Pool;
  pg.Pool = class extends NachgebauterPool {
    async connect() {
      const verbindung = await super.connect();
      return {
        ...verbindung,
        release: (fehler) => {
          if (fehler) verworfen.push(fehler.message);
          verbindung.release(fehler);
        },
      };
    }
  };
}

Object.assign(config.store, pgSpeicherKonfiguration("postgres://abriss.invalid/hermes"));
config.auth.webhookZustellungSecret = WEBHOOK_ZUSTELLUNG_SECRET;
const db = await neueHermesDatenbank();
await leerePreisliste((text, werte) => db.query(text, werte));
const datenbank = mitAbrissBeimZuruecknehmen(db);
const verworfen = [];
poolAufTestdatenbank(datenbank);
merkeVerworfene(verworfen);
const speicher = await oeffneSpeicherAn(await import("../../src/store/eingang.js"));
await legeLaufendenAnrufAn((text, werte) => db.query(text, werte), { callId: ANRUF, tenantId: KUNDE });
await db.exec(ANRUF_SPEICHERN_SCHEITERT_SQL);
datenbank.zustand.abriss = true;

const ausgehenderAnruf = () =>
  speicher.beanspruecheAnruf({
    felder: { direction: "outbound", from: "+4930555000901", to: "+4915112340901", goal: "Termin", tenantId: KUNDE, provider: "telnyx" },
    tenantId: KUNDE,
    platz: { tenantId: KUNDE, weg: "telnyx", hoechstzahlKunde: 5 },
    wartet: false,
    pruefe: async () => null,
    messung: { stoppeSperre: () => {}, teil: (_name, lauf) => lauf() },
  });

test("laesst sich ein ausgehender Anruf nicht speichern und scheitert danach auch das Zuruecknehmen, wird die Verbindung genau einmal verworfen, statt mit offener Transaktion an den naechsten Kunden zu gehen", async () => {
  verworfen.length = 0;

  await Promise.allSettled([ausgehenderAnruf()]);

  assert.deepEqual(verworfen, [ABRISS]);
});

test("scheitert beim Speichern einer Aufgabe schon das Beginnen der Transaktion und danach auch das Zuruecknehmen, wird die Verbindung genau einmal verworfen, und der Aufrufer erfaehrt, warum das Beginnen scheiterte", async (t) => {
  verworfen.length = 0;
  datenbank.zustand.beginnScheitert = true;
  t.after(() => {
    datenbank.zustand.beginnScheitert = false;
  });

  await assert.rejects(speicher.addActionItem(ANRUF, "Zurueckrufen"), { message: BEGINN_SCHEITERT });

  assert.deepEqual(verworfen, [ABRISS]);
});

test("kommt fuer einen ausgehenden Anruf nach 10 Sekunden keine Datenbankverbindung zustande, erfaehrt der Auftraggeber das sofort, statt weitere 10 Sekunden auf eine zweite Verbindung zu warten", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  t.mock.method(pg.Pool.prototype, "connect", async () => {
    steuereTestUhr({ art: "vorstellen", ms: 10_000 });
    throw new Error(KEINE_VERBINDUNG);
  });
  const beginn = jetztMs();

  await assert.rejects(ausgehenderAnruf(), { message: KEINE_VERBINDUNG });

  const gewartetMs = jetztMs() - beginn;
  assert.equal(gewartetMs, 10_000, `Wartezeit bis zur Absage in ms: erwartet 10000, erhalten ${gewartetMs}`);
});
