import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { mitSchritten } from "../../src/store/eingang.js";
import { makePgStore, warteBis } from "../pg-helpers.js";
import { datenbankMitKunde, gespeicherterAnruf, schranke } from "../helpers/anruf-lesen-speicher.js";

const KUNDE_A = "t_8322_frist_a";
const ZUGRIFFSFRIST_MS = 5000;
const KONTEXT_IN_DER_TRANSAKTION = "set_config('app.current_tenant', $1, true)";
const VERBINDUNG_VOM_POOL = "Verbindung vom Pool";
const SUCHE_UEBER_ALLE_KUNDEN = "twilio_sid = $1";

function mitZugriffsfrist(t, ms) {
  const vorher = { ...config.store };
  Object.assign(config.store, { webhookZustellungZugriffFristMs: ms });
  t.after(() => Object.assign(config.store, vorher));
}

function poolDerVerworfeneVerbindungenSchliesst(db) {
  const verbindung = { vorAnweisung: async () => {} };
  const rueckgaben = new EventEmitter();
  const zustand = { rueckgaben: 0, verworfen: 0, ausgefuehrt: [] };
  const client = {
    query: async (text, werte) => {
      await verbindung.vorAnweisung(String(text), werte);
      try {
        return await db.query(text, werte);
      } finally {
        zustand.ausgefuehrt.push(String(text));
        rueckgaben.emit("aenderung");
      }
    },
    exec: (sql) => db.exec(sql),
  };
  const runner = mitSchritten({
    async withClient(fn) {
      await verbindung.vorAnweisung(VERBINDUNG_VOM_POOL);
      let verworfen;
      try {
        return await fn(client, (fehler) => {
          verworfen = fehler ?? new Error("verworfen");
        });
      } finally {
        if (verworfen) {
          zustand.verworfen += 1;
          await db.query("ROLLBACK");
          await db.query("RESET ALL");
        }
        zustand.rueckgaben += 1;
        rueckgaben.emit("aenderung");
      }
    },
  });
  return { runner, verbindung, rueckgaben, zustand };
}

async function sichtbareAnrufeFuerDenNaechstenNutzer(runner) {
  return runner.withClient(async (client) => {
    const { rows } = await client.query("SELECT count(*)::int AS zahl FROM call");
    return rows[0].zahl;
  });
}

async function leseMitAbgelaufenerFrist(t, { waehrend, lesen }) {
  mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
  t.mock.method(console, "error", () => {});
  const db = await datenbankMitKunde(KUNDE_A);
  const pool = poolDerVerworfeneVerbindungenSchliesst(db);
  const store = makePgStore(pool.runner);
  await store.init();
  const callId = await gespeicherterAnruf(store, KUNDE_A);
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  assert.equal(await sichtbareAnrufeFuerDenNaechstenNutzer(pool.runner), 0, "Gegenprobe: ohne Kontext sieht niemand die Anrufzeile");

  const angehalten = schranke((text) => text.includes(waehrend));
  pool.verbindung.vorAnweisung = (text) => angehalten.pruefe(text);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rueckgabenVorher = pool.zustand.rueckgaben;
  const ausgang = lesen(store, callId).then(
    () => "gelesen",
    (fehler) => fehler,
  );
  await warteBis(t, { quellen: [angehalten.halteliste] }, () => angehalten.zustand.gehalten > 0);
  t.mock.timers.tick(ZUGRIFFSFRIST_MS);
  const ohneAusgang = new Promise((fertig) => setImmediate(fertig, "wartet nach Ablauf der Frist noch auf die Datenbank"));
  const fehler = await Promise.race([ausgang, ohneAusgang]);
  t.mock.timers.reset();
  angehalten.oeffnen();
  await warteBis(t, { quellen: [pool.rueckgaben] }, () => pool.zustand.rueckgaben > rueckgabenVorher);
  pool.verbindung.vorAnweisung = async () => {};
  return { fehler, pool };
}

const KEIN_FREMDER_KONTEXT =
  "die Verbindung kam nach der abgelaufenen Lesefrist mit offener Transaktion und dem Kontext von Kunde A in den Pool zurück: der nächste Nutzer sieht ohne eigenen Kontext die Anrufzeile von A";

test("kundenkontext: läuft die Frist beim Lesen eines Anrufs aus der Datenbank ab, bekommt der nächste Nutzer der Verbindung weder den Kontext noch die offene Transaktion des Kunden", async (t) => {
  const { fehler, pool } = await leseMitAbgelaufenerFrist(t, {
    waehrend: KONTEXT_IN_DER_TRANSAKTION,
    lesen: (store, callId) => store.leseCallAusDatenbank(callId),
  });
  assert.ok(fehler instanceof Error && fehler.frist === true, `das Lesen lehnt mit dem Fristfehler ab (Ausgang: ${String(fehler)})`);
  assert.equal(await sichtbareAnrufeFuerDenNaechstenNutzer(pool.runner), 0, KEIN_FREMDER_KONTEXT);
});

test("kundenkontext: läuft die Frist beim Lesen eines Anrufs mit Lesefrist der Sitzung ab, bekommt der nächste Nutzer der Verbindung weder den Kontext noch die offene Transaktion des Kunden", async (t) => {
  const { fehler, pool } = await leseMitAbgelaufenerFrist(t, {
    waehrend: KONTEXT_IN_DER_TRANSAKTION,
    lesen: (store, callId) => store.leseCall(callId),
  });
  assert.ok(fehler instanceof Error && fehler.frist === true, `das Lesen lehnt mit dem Fristfehler ab (Ausgang: ${String(fehler)})`);
  assert.equal(await sichtbareAnrufeFuerDenNaechstenNutzer(pool.runner), 0, KEIN_FREMDER_KONTEXT);
});

test("antwortet die Datenbank nicht, während ein Kunde seinen Anruf abfragt, lehnt die Abfrage nach der Lesefrist mit dem Fristfehler ab, und der nächste Nutzer der Verbindung sieht weder den Kontext noch die offene Transaktion des Kunden", async (t) => {
  const { fehler, pool } = await leseMitAbgelaufenerFrist(t, {
    waehrend: KONTEXT_IN_DER_TRANSAKTION,
    lesen: (store, callId) => store.imArbeitsschritt({ tenantId: KUNDE_A, callId }, () => store.leseCall(callId)),
  });
  assert.ok(fehler instanceof Error && fehler.frist === true, `die Abfrage lehnt mit dem Fristfehler ab (Ausgang: ${String(fehler)})`);
  assert.equal(await sichtbareAnrufeFuerDenNaechstenNutzer(pool.runner), 0, KEIN_FREMDER_KONTEXT);
});

test("läuft die Lesefrist ab, während Hermes einen Anruf über alle Kunden sucht, sieht der nächste Nutzer der Verbindung keinen Anruf eines Kunden", async (t) => {
  const { fehler, pool } = await leseMitAbgelaufenerFrist(t, {
    waehrend: SUCHE_UEBER_ALLE_KUNDEN,
    lesen: (store, callId) => store.leseCallAusDatenbank(callId),
  });
  assert.ok(fehler instanceof Error && fehler.frist === true, `das Lesen lehnt mit dem Fristfehler ab (Ausgang: ${String(fehler)})`);
  assert.equal(
    await sichtbareAnrufeFuerDenNaechstenNutzer(pool.runner),
    0,
    "die Verbindung kam mit offener Transaktion und dem Leserecht über alle Kunden in den Pool zurück: der nächste Nutzer sieht fremde Anrufe",
  );
});

test("bekommt ein Lesezugriff seine Verbindung erst nach Ablauf der Lesefrist, lehnt er mit dem Fristfehler ab, und die unbenutzte Verbindung bleibt im Pool", async (t) => {
  const { fehler, pool } = await leseMitAbgelaufenerFrist(t, {
    waehrend: VERBINDUNG_VOM_POOL,
    lesen: (store, callId) => store.leseCallAusDatenbank(callId),
  });
  assert.ok(fehler instanceof Error && fehler.frist === true, `das Lesen lehnt mit dem Fristfehler ab (Ausgang: ${String(fehler)})`);
  assert.equal(pool.zustand.verworfen, 0, "eine gesunde, unbenutzte Verbindung wurde geschlossen: bei vollem Pool kostet jeder verspaetete Lesezugriff einen neuen Verbindungsaufbau");
});

async function loescheTranskriptMitAbgelaufenerFrist(t) {
  mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
  t.mock.method(console, "error", () => {});
  const db = await datenbankMitKunde(KUNDE_A);
  const pool = poolDerVerworfeneVerbindungenSchliesst(db);
  const store = makePgStore(pool.runner);
  await store.init();
  const callId = await gespeicherterAnruf(store, KUNDE_A);
  await store.addTranscript(callId, "user", "Bitte rufen Sie mich morgen zurück.");
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  assert.equal(await sichtbareAnrufeFuerDenNaechstenNutzer(pool.runner), 0, "Gegenprobe: ohne Kontext sieht niemand die Anrufzeile");

  const kontext = schranke((text) => text.includes(KONTEXT_IN_DER_TRANSAKTION));
  pool.verbindung.vorAnweisung = (text) => kontext.pruefe(text);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rueckgabenVorher = pool.zustand.rueckgaben;
  const ausgefuehrtVorher = pool.zustand.ausgefuehrt.length;
  const ausgang = store.purgeTranscript(callId).then(
    () => "geloescht",
    (fehler) => fehler,
  );
  await warteBis(t, { quellen: [kontext.halteliste] }, () => kontext.zustand.gehalten > 0);
  t.mock.timers.tick(ZUGRIFFSFRIST_MS);
  kontext.oeffnen();
  const ergebnis = await ausgang;
  t.mock.timers.reset();
  await warteBis(t, { quellen: [pool.rueckgaben] }, () => pool.zustand.rueckgaben > rueckgabenVorher);
  const seitdem = () => pool.zustand.ausgefuehrt.slice(ausgefuehrtVorher);
  await warteBis(t, { quellen: [pool.rueckgaben] }, () => seitdem().some((text) => text.includes(KONTEXT_IN_DER_TRANSAKTION)));
  pool.verbindung.vorAnweisung = async () => {};
  return { ergebnis, pool };
}

test("kundenkontext: läuft die Frist beim Löschen eines Transkripts ab, bekommt der nächste Nutzer der Verbindung weder den Kontext noch die offene Transaktion des Kunden", async (t) => {
  const { ergebnis, pool } = await loescheTranskriptMitAbgelaufenerFrist(t);
  assert.ok(
    ergebnis === "geloescht" || (ergebnis instanceof Error && ergebnis.frist === true),
    `das Löschen gelingt oder lehnt mit dem Fristfehler ab (Ausgang: ${String(ergebnis)})`,
  );
  assert.equal(await sichtbareAnrufeFuerDenNaechstenNutzer(pool.runner), 0, KEIN_FREMDER_KONTEXT);
});
