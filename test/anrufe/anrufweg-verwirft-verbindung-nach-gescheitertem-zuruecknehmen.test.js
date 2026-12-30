import assert from "node:assert/strict";
import { test } from "node:test";

import pg from "pg";

import { config } from "../../src/config.ts";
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
const TABELLEN = ["call", "leitungsplatz", "webhook_zustellung", "number", "telnyx_preis", "action_item"];
const SPEICHERN_SCHEITERT_SQL = `CREATE FUNCTION nicht_gespeichert() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Nicht gespeichert: %', TG_TABLE_NAME; END $$;
  ${TABELLEN.map((tabelle) => `CREATE TRIGGER nicht_gespeichert BEFORE INSERT ON ${tabelle} FOR EACH ROW EXECUTE FUNCTION nicht_gespeichert();`).join("\n")}`;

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
await db.exec(SPEICHERN_SCHEITERT_SQL);
datenbank.zustand.abriss = true;

const aufgabeSpeichern = () => speicher.addActionItem(ANRUF, "Zurueckrufen");
const meldungAnnehmen = () => speicher.webhookZustellung.annehmen({ anker: ["abriss"], callSid: "CA_abriss" });

async function* einePreiszeile() {
  yield { land: "IT", zielvorwahl: "393", herkunft: [], mikroUsd: 250_100, genau: false };
}

const WEGE = [
  [
    "ein ausgehender Anruf",
    () =>
      speicher.beanspruecheAnruf({
        felder: { direction: "outbound", from: "+4930555000901", to: "+4915112340901", goal: "Termin", tenantId: KUNDE, provider: "telnyx" },
        tenantId: KUNDE,
        platz: { tenantId: KUNDE, weg: "telnyx", hoechstzahlKunde: 5 },
        wartet: false,
        pruefe: async () => null,
        messung: { stoppeSperre: () => {}, teil: (_name, lauf) => lauf() },
      }),
  ],
  ["ein Leitungsplatz", () => speicher.leitungsplaetze.belegenAusgehend({ callId: ANRUF, tenantId: KUNDE, weg: "elevenlabs", hoechstzahlKunde: 5 })],
  ["eine Meldung von Telnyx", meldungAnnehmen],
  ["eine Aufgabe zu einem Anruf", aufgabeSpeichern],
  [
    "eine neue Nummer",
    () => speicher.speicherBereiche(speicher).nummernkauf.legeNummerAn({ tenantId: KUNDE, number: { id: "num_abriss", provider: "telnyx", status: "provisioning", country: "DE" }, hoechstens: 1 }),
  ],
  [
    "die Preisliste von Telnyx",
    () =>
      speicher.preisliste.uebernimm({
        link: "https://preise.test/liste.csv",
        preiszeilen: einePreiszeile(),
        bisherGeprueftAtMs: null,
        geprueftAtMs: Date.UTC(2026, 11, 28),
      }),
  ],
];

for (const [was, speichern] of WEGE)
  test(`laesst sich ${was} nicht speichern und scheitert danach auch das Zuruecknehmen, wird die Verbindung genau einmal verworfen, statt mit offener Transaktion an den naechsten Kunden zu gehen`, async () => {
    verworfen.length = 0;

    await Promise.allSettled([speichern()]);

    assert.deepEqual(verworfen, [ABRISS]);
  });

test("scheitert das Lesen der Preise fuer die Minutenuebersicht und danach auch das Zuruecknehmen, wird die Verbindung genau einmal verworfen, statt mit offener Transaktion an den naechsten Kunden zu gehen", async () => {
  verworfen.length = 0;
  const lesenScheitert = async () => {
    throw new Error("Preise nicht lesbar");
  };

  await Promise.allSettled([speicher.preisliste.mitVorwahlpreisen(lesenScheitert)]);

  assert.deepEqual(verworfen, [ABRISS]);
});

test("laesst sich eine Meldung von Telnyx nicht speichern und scheitert danach auch das Zuruecknehmen, erfaehrt der Aufrufer, warum das Speichern scheiterte", async () => {
  await assert.rejects(meldungAnnehmen(), { message: "Nicht gespeichert: webhook_zustellung" });
});

function lasseBeginnScheitern(t) {
  datenbank.zustand.beginnScheitert = true;
  t.after(() => {
    datenbank.zustand.beginnScheitert = false;
  });
}

test("scheitert beim Speichern einer Aufgabe schon das Beginnen der Transaktion und danach auch das Zuruecknehmen, wird die Verbindung genau einmal verworfen, statt kaputt an den naechsten Kunden zu gehen", async (t) => {
  lasseBeginnScheitern(t);
  verworfen.length = 0;

  await Promise.allSettled([aufgabeSpeichern()]);

  assert.deepEqual(verworfen, [ABRISS]);
});

test("scheitert beim Speichern einer Aufgabe schon das Beginnen der Transaktion und danach auch das Zuruecknehmen, erfaehrt der Aufrufer, warum das Beginnen scheiterte", async (t) => {
  lasseBeginnScheitern(t);

  await assert.rejects(aufgabeSpeichern(), { message: BEGINN_SCHEITERT });
});
