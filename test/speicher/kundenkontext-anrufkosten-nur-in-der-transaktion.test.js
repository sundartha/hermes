import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE_A = "t_8322_k2_kosten_a";
const KUNDE_B = "t_8322_k2_kosten_b";
const ZIEL = "+4915112348323";
const LANGE_HER = "2000-01-01T00:00:00.000Z";
const WEIT_VORAUS = "2999-01-01T00:00:00.000Z";
const EINE_MINUTE_MS = 60_000;
const ALLE_OFFENEN = { seitIso: LANGE_HER, bisIso: WEIT_VORAUS };
const KEIN_KONTEXT = "ohne Kontext darf nach dem Weg keine Anrufzeile sichtbar sein";

async function kundeAnlegen(db, id) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [id]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
  await db.query("COMMIT");
}

async function beendeterAnruf(store, tenantId, from) {
  const call = store.createCall({ direction: "outbound", from, to: ZIEL, goal: "Test 8322", tenantId, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.markAnswered(call.id);
  steuereTestUhr({ art: "vorstellen", ms: EINE_MINUTE_MS });
  await store.endCallRecord(call.id);
  return call;
}

async function oeffneWelt() {
  steuereTestUhr({ art: "anhalten" });
  const db = await testdatenbankAlsRolleOhneSuperuser();
  Object.assign(config.store, pgSpeicherKonfiguration("postgres://kundenkontext-anrufkosten.invalid/hermes"));
  poolAufTestdatenbank(db);
  const speicher = await oeffneSpeicherAn(await import("../../src/store/eingang.ts"));
  await kundeAnlegen(db, KUNDE_A);
  await kundeAnlegen(db, KUNDE_B);
  const store = makePgStore({ withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) });
  await store.init();
  const anrufA = await beendeterAnruf(store, KUNDE_A, "+493055580011");
  const anrufB = await beendeterAnruf(store, KUNDE_B, "+493055580012");
  await db.query("BEGIN");
  for (const { id, tenantId } of [anrufA, anrufB]) {
    await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    await db.query("UPDATE call SET elevenlabs_conversation_id = 'conv_' || id WHERE id = $1", [id]);
  }
  await db.query("COMMIT");
  return { db, anrufkosten: speicher.anrufkosten, anrufA, anrufB };
}

async function danach(w, weg) {
  await w.db.query("SELECT set_config('app.current_tenant', '', false)");
  const ergebnis = await weg();
  const { rows } = await w.db.query("SELECT count(*)::int AS zahl FROM call");
  return { ergebnis, sichtbar: rows[0].zahl };
}

test("kundenkontext: die Wege der Anrufkosten lassen keinen Kundenkontext an der Verbindung", async (t) => {
  const w = await oeffneWelt();

  await t.test("nach dem Ablegen der Anrufkosten hängt kein Kundenkontext an der Verbindung", async () => {
    for (const { id: callId, tenantId } of [w.anrufA, w.anrufB]) {
      const abgelegt = await danach(w, () => w.anrufkosten.ablegen({ tenantId, callId, elevenlabsMikroUsd: 0, elevenlabsLoeschenOffen: true }));
      assert.equal(abgelegt.sichtbar, 0, KEIN_KONTEXT);
    }
  });

  await t.test("nach dem Lesen offener Löschungen hängt kein Kundenkontext an der Verbindung", async () => {
    const { ergebnis, sichtbar } = await danach(w, () => w.anrufkosten.offeneAnrufe(ALLE_OFFENEN));
    assert.deepEqual(ergebnis.map((offen) => offen.id), [w.anrufA.id, w.anrufB.id]);
    assert.equal(sichtbar, 0, KEIN_KONTEXT);
  });

  await t.test("nach dem Lesen und Vermerken fehlender Telnyx-Kosten hängt kein Kundenkontext an der Verbindung", async () => {
    const gelesen = await danach(w, () => w.anrufkosten.telnyxFehlende(ALLE_OFFENEN));
    assert.deepEqual(gelesen.ergebnis.map((anruf) => anruf.id), [w.anrufA.id, w.anrufB.id]);
    assert.equal(gelesen.sichtbar, 0, KEIN_KONTEXT);
    const vermerkt = await danach(w, () => w.anrufkosten.telnyxFehltVermerken({ tenantId: KUNDE_A, callId: w.anrufA.id }));
    assert.equal(vermerkt.sichtbar, 0, KEIN_KONTEXT);
    const offen = await w.anrufkosten.telnyxFehlende(ALLE_OFFENEN);
    assert.deepEqual(offen.map((anruf) => anruf.id), [w.anrufB.id], "der vermerkte Anruf von A kommt nicht wieder");
  });

  await t.test("nach dem Ablegen der von Telnyx gemeldeten Kosten hängt kein Kundenkontext an der Verbindung", async () => {
    const abgelegt = await danach(w, () =>
      w.anrufkosten.telnyxAblegen({ tenantId: KUNDE_A, callId: w.anrufA.id, betraege: [{ bein: "cc_a", kostenMikroUsd: 42_100 }, { bein: "cc_b", kostenMikroUsd: 1_200 }] }),
    );
    assert.equal(abgelegt.sichtbar, 0, KEIN_KONTEXT);
  });

  await t.test("nach dem Vermerk, dass das Gespräch bei ElevenLabs gelöscht ist, hängt kein Kundenkontext an der Verbindung", async () => {
    const vermerkt = await danach(w, () => w.anrufkosten.gespraechGeloescht({ tenantId: KUNDE_A, callId: w.anrufA.id }));
    assert.equal(vermerkt.sichtbar, 0, KEIN_KONTEXT);
    const offen = await w.anrufkosten.offeneAnrufe(ALLE_OFFENEN);
    assert.deepEqual(offen.map((zeile) => zeile.id), [w.anrufB.id], "der abgelegte Anruf von A mit gelöschtem Gespräch ist nicht mehr offen");
  });

  await t.test("nach Vormerken, Lesen und Ablegen einer KI-Antwort hängt kein Kundenkontext an der Verbindung", async () => {
    const antwort = {
      id: "ki_8322_k2", tenantId: KUNDE_A, callId: w.anrufA.id, zweck: "zusammenfassung", modell: "test-modell",
      eingabeTokens: 10, cacheSchreibTokens: 0, cacheLeseTokens: 0, ausgabeTokens: 5,
    };
    const vorgemerkt = await danach(w, () => w.anrufkosten.kiAntwortVormerken(antwort, "preis"));
    assert.equal(vorgemerkt.sichtbar, 0, KEIN_KONTEXT);
    const gelesen = await danach(w, () => w.anrufkosten.offeneKiAntworten());
    assert.deepEqual(gelesen.ergebnis.map((offen) => [offen.id, offen.tenantId, offen.grund]), [[antwort.id, KUNDE_A, "preis"]]);
    assert.equal(gelesen.sichtbar, 0, KEIN_KONTEXT);
    const abgelegt = await danach(w, () => w.anrufkosten.kiAntwortAblegen(antwort, 42));
    assert.equal(abgelegt.sichtbar, 0, KEIN_KONTEXT);
    assert.deepEqual(await w.anrufkosten.offeneKiAntworten(), [], "nach dem Ablegen ist die KI-Antwort nicht mehr offen");
  });
});
