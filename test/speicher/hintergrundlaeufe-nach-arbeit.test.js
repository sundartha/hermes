import assert from "node:assert/strict";
import { test } from "node:test";

import { abfragenWaehrend, zaehlend } from "../gemeinsam/abfragen-zaehlen.js";
import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser, schemaMitStartdatenAnlegen } from "../pg-helpers.js";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const ZIEL = "+4915112348322";
const WENIGE = 10;
const VIELE = 200;
const MIT_ANRUFEN = 12;
const MIT_ANRUFEN_VIELE = 60;

const kunde = (nr) => `t_8322_${String(nr).padStart(4, "0")}`;
const absender = (nr) => `+49305558${String(nr).padStart(5, "0")}`;

async function datenbankMitKunden(anzahl) {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  await makePgStore(runner).init();
  for (let nr = 0; nr < anzahl; nr += 1) {
    await db.query("BEGIN");
    await db.query("SELECT set_config('app.current_tenant', $1, true)", [kunde(nr)]);
    await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [kunde(nr)]);
    await db.query("COMMIT");
  }
  const messend = zaehlend(runner);
  const store = makePgStore(messend.runner);
  await store.init();
  const vergeben = { nr: 0 };
  const naechsterAbsender = () => {
    vergeben.nr += 1;
    return absender(vergeben.nr);
  };
  return { db, store, runner: messend.runner, zaehler: messend.zaehler, naechsterAbsender };
}

async function anrufAnlegen(welt, tenantId) {
  const call = welt.store.createCall({ direction: "outbound", from: welt.naechsterAbsender(), to: ZIEL, goal: "Test 8322", tenantId, provider: "telnyx" });
  await welt.store.persistCall(call.id);
  return call;
}

async function ohneKontext(db) {
  await db.query("SELECT set_config('app.current_tenant', '', false)");
}

async function sichtbareAnrufeOhneKontext(db) {
  const { rows } = await db.query("SELECT count(*)::int AS zahl FROM call");
  return rows[0].zahl;
}

async function laufendeAnrufeLesen(welt) {
  await ohneKontext(welt.db);
  return abfragenWaehrend(welt.zaehler, () => welt.store.aktiveAnrufeAlle());
}

async function vierLaufendeAnrufe(kundenZahl) {
  const welt = await datenbankMitKunden(kundenZahl);
  const erwartet = [];
  erwartet.push(await anrufAnlegen(welt, kunde(2)));
  erwartet.push(await anrufAnlegen(welt, kunde(5)));
  erwartet.push(await anrufAnlegen(welt, kunde(5)));
  erwartet.push(await anrufAnlegen(welt, kunde(9)));
  const beendet = await anrufAnlegen(welt, kunde(7));
  await welt.store.endCallRecord(beendet.id);
  return { welt, erwartet };
}

test("laufende Anrufe: ohne laufenden Anruf liest der Lauf bei 10 und bei 200 Kunden mit genau einer Abfrage", async () => {
  const wenige = await laufendeAnrufeLesen(await datenbankMitKunden(WENIGE));
  const viele = await laufendeAnrufeLesen(await datenbankMitKunden(VIELE));
  assert.deepEqual(wenige.ergebnis, []);
  assert.deepEqual(viele.ergebnis, []);
  assert.equal(wenige.abfragen, 1, "bei 10 Kunden ohne laufenden Anruf");
  assert.equal(viele.abfragen, 1, "bei 200 Kunden ohne laufenden Anruf");
});

test("laufende Anrufe: der Lauf liefert genau die laufenden Anrufe, nach Kunde und Anlage sortiert, ohne den beendeten", async () => {
  const { welt, erwartet } = await vierLaufendeAnrufe(MIT_ANRUFEN);
  const { ergebnis } = await laufendeAnrufeLesen(welt);
  assert.deepEqual(
    ergebnis.map((call) => [call.tenantId, call.id]),
    erwartet.map((call) => [call.tenantId, call.id]),
  );
  assert.ok(ergebnis.every((call) => call.status === "active"));
});

test("laufende Anrufe: die Zahl der Abfragen hängt nur an den Kunden mit laufendem Anruf, nicht an allen Kunden", async () => {
  const wenige = await laufendeAnrufeLesen((await vierLaufendeAnrufe(MIT_ANRUFEN)).welt);
  const viele = await laufendeAnrufeLesen((await vierLaufendeAnrufe(MIT_ANRUFEN_VIELE)).welt);
  assert.equal(wenige.ergebnis.length, 4);
  assert.equal(viele.ergebnis.length, 4);
  assert.equal(viele.abfragen, wenige.abfragen, `bei ${MIT_ANRUFEN} und bei ${MIT_ANRUFEN_VIELE} Kunden, von denen 3 telefonieren`);
});

test("laufende Anrufe: nach dem Lesen aller laufenden Anrufe hängt kein Kundenkontext an der Verbindung", async () => {
  const { welt } = await vierLaufendeAnrufe(MIT_ANRUFEN);
  await anrufAnlegen(welt, kunde(MIT_ANRUFEN - 1));
  const { ergebnis } = await laufendeAnrufeLesen(welt);
  assert.equal(ergebnis.length, 5);
  assert.equal(await sichtbareAnrufeOhneKontext(welt.db), 0, "ohne Kontext darf keine Anrufzeile sichtbar sein");
});

test("laufende Anrufe: nach dem Lesen der laufenden Anrufe eines Kunden hängt kein Kundenkontext an der Verbindung", async () => {
  const { welt, erwartet } = await vierLaufendeAnrufe(MIT_ANRUFEN);
  await ohneKontext(welt.db);
  const gelesen = await welt.store.activeCallsForSql(kunde(5));
  assert.deepEqual(
    gelesen.map((call) => call.id),
    erwartet.filter((call) => call.tenantId === kunde(5)).map((call) => call.id),
  );
  assert.equal(await sichtbareAnrufeOhneKontext(welt.db), 0, "ohne Kontext darf keine Anrufzeile sichtbar sein");
});

const ARBEIT_MIGRATION = "_mandant_arbeit";

async function imKunden(db, tenantId, [sql, werte]) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
  const { rows } = await db.query(sql, werte);
  await db.query("COMMIT");
  return rows;
}

async function datenbankWieNachStartAufBestand(anzahl) {
  const welt = await datenbankMitKunden(anzahl);
  await welt.db.query("DELETE FROM schema_migrations WHERE right(name, length($1)) = $1", [ARBEIT_MIGRATION]);
  await schemaMitStartdatenAnlegen(welt.db);
  await ohneKontext(welt.db);
  return welt;
}

async function eineStundeVergeht(db) {
  const { rows } = await db.query("SELECT current_user AS rolle");
  await db.exec(`RESET ROLE;
    SET session_replication_role = replica;
    UPDATE vorspann_zustand SET expires_at = expires_at - interval '1 hour';
    UPDATE mandant_arbeit SET ab = ab - interval '1 hour' WHERE ab > '-infinity';
    SET session_replication_role = origin;
    SET ROLE ${rows[0].rolle};`);
}

const vorspannAnlegen = (welt, { tenantId, callId, ablauf }) =>
  imKunden(welt.db, tenantId, [
    `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at) VALUES ($1, $2, $3, $4, now() + $5::interval)`,
    [callId, tenantId, `tok_${callId}`, `satz_${callId}`, ablauf],
  ]);

const vorspannZeilen = async (welt, tenantId) =>
  (await imKunden(welt.db, tenantId, ["SELECT call_id FROM vorspann_zustand ORDER BY call_id"])).map((zeile) => zeile.call_id);

const dienstVerbindung = { db: await pgliteAlsRolleOhneSuperuser(), zaehler: { abfragen: 0 }, nachAbfrage: null };
async function gezaehlt(abfrage) {
  dienstVerbindung.zaehler.abfragen += 1;
  const ergebnis = await abfrage();
  if (dienstVerbindung.nachAbfrage) await dienstVerbindung.nachAbfrage();
  return ergebnis;
}
poolAufPglite({
  query: (text, werte) => gezaehlt(() => dienstVerbindung.db.query(text, werte)),
  exec: (sql) => gezaehlt(() => dienstVerbindung.db.exec(sql)),
});
const { config } = await import("../../src/config.ts");
Object.assign(config.store, pgSpeicherKonfiguration("postgres://hintergrundlaeufe.invalid/hermes"));
const speicher = await import("../../src/store.js").then(oeffneSpeicherAn);

async function imDienst(welt, lauf) {
  await ohneKontext(welt.db);
  dienstVerbindung.db = welt.db;
  return abfragenWaehrend(dienstVerbindung.zaehler, lauf);
}

const vorspannAufraeumen = (welt) => imDienst(welt, () => speicher.vorspannZustand.raeumeAbgelaufene());

const nummerAnlegen = (welt, { tenantId, e164, status }) =>
  imKunden(welt.db, tenantId, [
    "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($1, $2, $3, 'telnyx', $4)",
    [`n_${e164}`, tenantId, e164, status],
  ]);

const nummernPruefen = (welt) => imDienst(welt, () => speicher.nummernVorhanden());

test("Vorspann-Aufräumen: ohne Vorspann-Zeile braucht der Lauf bei 10 und bei 200 Kunden gleich viele Abfragen", async () => {
  const wenigeWelt = await datenbankWieNachStartAufBestand(WENIGE);
  const vieleWelt = await datenbankWieNachStartAufBestand(VIELE);
  await vorspannAufraeumen(wenigeWelt);
  await vorspannAufraeumen(vieleWelt);
  const wenige = await vorspannAufraeumen(wenigeWelt);
  const viele = await vorspannAufraeumen(vieleWelt);
  assert.equal(viele.abfragen, wenige.abfragen, `bei ${WENIGE} und bei ${VIELE} Kunden ohne Vorspann-Zeile`);
});

test("Vorspann-Aufräumen: Kunden, deren Vorspann noch nicht abgelaufen ist, kosten den Lauf keine Abfrage", async () => {
  const wenigeWelt = await datenbankWieNachStartAufBestand(WENIGE);
  const vieleWelt = await datenbankWieNachStartAufBestand(VIELE);
  for (const welt of [wenigeWelt, vieleWelt]) {
    for (const nr of [1, 4, 8]) await vorspannAnlegen(welt, { tenantId: kunde(nr), callId: `vs_kuenftig_${nr}`, ablauf: "1 hour" });
    await vorspannAufraeumen(welt);
  }
  const wenige = await vorspannAufraeumen(wenigeWelt);
  const viele = await vorspannAufraeumen(vieleWelt);
  assert.equal(viele.abfragen, wenige.abfragen, `bei ${WENIGE} und bei ${VIELE} Kunden, von denen 3 einen künftigen Vorspann haben`);
  for (const nr of [1, 4, 8]) assert.deepEqual(await vorspannZeilen(vieleWelt, kunde(nr)), [`vs_kuenftig_${nr}`]);
});

test("Vorspann-Aufräumen: der Lauf löscht nur Abgelaufenes und später die künftige Zeile, ohne dass der Kunde noch etwas tut", async () => {
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  const A = kunde(2);
  const B = kunde(6);
  await vorspannAufraeumen(welt);
  await vorspannAnlegen(welt, { tenantId: B, callId: "vs_b_alt", ablauf: "-1 hour" });
  await vorspannAnlegen(welt, { tenantId: B, callId: "vs_b_bald", ablauf: "30 minutes" });
  await vorspannAnlegen(welt, { tenantId: A, callId: "vs_a_alt", ablauf: "-1 second" });
  await vorspannAnlegen(welt, { tenantId: A, callId: "vs_a_spaet", ablauf: "2 hours" });

  await vorspannAufraeumen(welt);
  assert.deepEqual(await vorspannZeilen(welt, B), ["vs_b_bald"], "B: nur die abgelaufene Zeile ist weg");
  assert.deepEqual(await vorspannZeilen(welt, A), ["vs_a_spaet"], "A: nur die abgelaufene Zeile ist weg");

  await vorspannAufraeumen(welt);
  assert.deepEqual(await vorspannZeilen(welt, B), ["vs_b_bald"], "B: die künftige Zeile bleibt, solange sie gilt");
  await eineStundeVergeht(welt.db);
  await vorspannAufraeumen(welt);
  assert.deepEqual(await vorspannZeilen(welt, B), [], "B: die inzwischen abgelaufene Zeile ist weg");
  assert.deepEqual(await vorspannZeilen(welt, A), ["vs_a_spaet"], "A: die noch gültige Zeile bleibt");
});

test("Startprüfung: ohne Nummer antwortet sie bei 10 und bei 200 Kunden mit gleich vielen Abfragen und false", async () => {
  const wenigeWelt = await datenbankWieNachStartAufBestand(WENIGE);
  const vieleWelt = await datenbankWieNachStartAufBestand(VIELE);
  await nummernPruefen(wenigeWelt);
  await nummernPruefen(vieleWelt);
  const wenige = await nummernPruefen(wenigeWelt);
  const viele = await nummernPruefen(vieleWelt);
  assert.equal(wenige.ergebnis, false);
  assert.equal(viele.ergebnis, false);
  assert.equal(viele.abfragen, wenige.abfragen, `bei ${WENIGE} und bei ${VIELE} Kunden ohne Nummer`);
});

test("Startprüfung: hat ein Kunde eine Nummer, auch eine freigegebene, ist die Antwort true, egal wie viele Kunden es gibt", async () => {
  for (const status of ["active", "released"]) {
    const wenigeWelt = await datenbankWieNachStartAufBestand(WENIGE);
    const vieleWelt = await datenbankWieNachStartAufBestand(VIELE);
    for (const welt of [wenigeWelt, vieleWelt]) {
      await nummernPruefen(welt);
      await nummerAnlegen(welt, { tenantId: kunde(7), e164: "+4930555800777", status });
    }
    const wenige = await nummernPruefen(wenigeWelt);
    const viele = await nummernPruefen(vieleWelt);
    assert.equal(wenige.ergebnis, true, `Nummer mit Status ${status} bei ${WENIGE} Kunden`);
    assert.equal(viele.ergebnis, true, `Nummer mit Status ${status} bei ${VIELE} Kunden`);
    assert.equal(viele.abfragen, wenige.abfragen, `Nummer mit Status ${status}: bei ${WENIGE} und bei ${VIELE} Kunden`);
  }
});

const MINUTE_MS = 60_000;
const STUNDE_MS = 60 * MINUTE_MS;
const KOSTEN_WARTEZEIT_MS = 2 * MINUTE_MS;
const KOSTEN_REIFEZEIT_MS = 5 * STUNDE_MS;
const KOSTEN_FENSTER_MS = 72 * STUNDE_MS;
const iso = (ms) => new Date(ms).toISOString();
const T = Date.parse("2026-06-01T12:00:00.000Z");

const kostenLaufZu = (jetzt) => ({
  seitIso: iso(jetzt - KOSTEN_FENSTER_MS),
  bisIso: iso(jetzt - KOSTEN_WARTEZEIT_MS),
  reifBisIso: iso(jetzt - KOSTEN_REIFEZEIT_MS),
});

const offeneKostenLesen = (welt, jetzt) => imDienst(welt, () => speicher.anrufkosten.offeneAnrufe(kostenLaufZu(jetzt)));
const offeneKiLesen = (welt) => imDienst(welt, () => speicher.anrufkosten.offeneKiAntworten());
const imDienstOhneMessung = async (welt, schritt) => (await imDienst(welt, schritt)).ergebnis;

async function beendeterAnruf(welt, tenantId, endeIso) {
  const call = await anrufAnlegen(welt, tenantId);
  await welt.store.markAnswered(call.id);
  await welt.store.endCallRecord(call.id);
  await imKunden(welt.db, tenantId, ["UPDATE call SET ended_at = $1 WHERE id = $2", [endeIso, call.id]]);
  return call;
}

const kostenAblegen = (welt, call, geprueft) =>
  imDienstOhneMessung(welt, () =>
    speicher.anrufkosten.ablegen({ tenantId: call.tenantId, callId: call.id, elevenlabsMikroUsd: 40, geprueft, telnyxMinuten: 1, telnyxMikroUsd: 900 }),
  );

const kiAntwort = (tenantId, callId, nr) => ({
  id: `ki_8322_${nr}`, tenantId, callId, zweck: "zusammenfassung", modell: "test-modell",
  eingabeTokens: 120, cacheSchreibTokens: 0, cacheLeseTokens: 0, ausgabeTokens: 30,
});

async function kostenLaeufeAufwaermen(welt, jetzt) {
  await offeneKiLesen(welt);
  await offeneKostenLesen(welt, jetzt);
}

async function welteMitErledigtenAnrufen(anzahl) {
  const welt = await datenbankWieNachStartAufBestand(anzahl);
  for (let nr = 0; nr < anzahl; nr += 1) await kostenAblegen(welt, await beendeterAnruf(welt, kunde(nr), iso(T - STUNDE_MS)), true);
  return welt;
}

const offen = (zeilen) => zeilen.map((zeile) => [zeile.tenantId, zeile.id, zeile.zeileVorhanden]);

test("Anrufkosten und KI-Kosten: bei 10 und bei 200 Kunden mit je einem erledigten Anruf brauchen beide Läufe gleich viele Abfragen", async (t) => {
  const wenigeWelt = await welteMitErledigtenAnrufen(WENIGE);
  const vieleWelt = await welteMitErledigtenAnrufen(VIELE);

  await t.test("offene KI-Kosten: ohne Vermerk gleich viele Abfragen", async () => {
    await offeneKiLesen(wenigeWelt);
    await offeneKiLesen(vieleWelt);
    const wenige = await offeneKiLesen(wenigeWelt);
    const viele = await offeneKiLesen(vieleWelt);
    assert.deepEqual([wenige.ergebnis, viele.ergebnis], [[], []]);
    assert.equal(viele.abfragen, wenige.abfragen, `offene KI-Kosten bei ${WENIGE} und bei ${VIELE} Kunden ohne Vermerk`);
  });

  await t.test("offene Anrufkosten: mit erledigtem Anruf gleich viele Abfragen", async () => {
    await offeneKostenLesen(wenigeWelt, T);
    await offeneKostenLesen(vieleWelt, T);
    const wenige = await offeneKostenLesen(wenigeWelt, T);
    const viele = await offeneKostenLesen(vieleWelt, T);
    assert.deepEqual([wenige.ergebnis, viele.ergebnis], [[], []]);
    assert.equal(viele.abfragen, wenige.abfragen, `offene Anrufkosten bei ${WENIGE} und bei ${VIELE} Kunden mit erledigtem Anruf`);
  });
});

test("Anrufkosten: der Lauf liefert jeden Anruf, sobald er fällig ist, und lässt den Kunden los, wenn alles abgelegt ist", async () => {
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  await kostenLaeufeAufwaermen(welt, T);
  const leer = await offeneKostenLesen(welt, T);
  assert.deepEqual(leer.ergebnis, []);

  const A = kunde(2);
  const B = kunde(6);
  const anrufA = await beendeterAnruf(welt, A, iso(T - 10 * MINUTE_MS));
  const anrufB = await beendeterAnruf(welt, B, iso(T - 2 * STUNDE_MS));
  await kostenAblegen(welt, anrufB, false);

  assert.deepEqual(offen((await offeneKostenLesen(welt, T - 9 * MINUTE_MS)).ergebnis), [], "noch ist keiner fällig");
  assert.deepEqual(offen((await offeneKostenLesen(welt, T)).ergebnis), [[A, anrufA.id, false]], "A ist fällig, B ist noch nicht reif");
  const spaeter = T + 3 * STUNDE_MS + MINUTE_MS;
  assert.deepEqual(
    offen((await offeneKostenLesen(welt, spaeter)).ergebnis),
    [[A, anrufA.id, false], [B, anrufB.id, true]],
    "A ohne Kostenzeile und B mit ungeprüfter Kostenzeile",
  );

  await kostenAblegen(welt, anrufA, true);
  await imDienstOhneMessung(welt, () => speicher.anrufkosten.elevenlabsGeprueft({ tenantId: B, callId: anrufB.id, elevenlabsMikroUsd: 55 }));
  assert.deepEqual((await offeneKostenLesen(welt, spaeter)).ergebnis, [], "nach Ablegen und Prüfen ist nichts mehr offen");
  const danach = await offeneKostenLesen(welt, spaeter);
  assert.deepEqual(danach.ergebnis, []);
  assert.equal(danach.abfragen, leer.abfragen, "A und B werden nicht mehr besucht");
});

test("Anrufkosten: ein Anruf ohne Ende-Zeit oder außerhalb des Fensters hält den Kunden nicht im Lauf", async () => {
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  await kostenLaeufeAufwaermen(welt, T);
  const leer = await offeneKostenLesen(welt, T);

  const ohneEnde = await anrufAnlegen(welt, kunde(3));
  await imKunden(welt.db, kunde(3), ["UPDATE call SET status = 'failed', ended_at = NULL WHERE id = $1", [ohneEnde.id]]);
  await beendeterAnruf(welt, kunde(4), iso(T - KOSTEN_FENSTER_MS - STUNDE_MS));

  assert.deepEqual((await offeneKostenLesen(welt, T)).ergebnis, [], "beide Anrufe liefert der Lauf wie heute nicht");
  const danach = await offeneKostenLesen(welt, T);
  assert.deepEqual(danach.ergebnis, []);
  assert.equal(danach.abfragen, leer.abfragen, "die Kunden werden nach einem Besuch nicht mehr besucht");
});

test("KI-Kosten: ein Vermerk kommt wie heute im Lauf, nach dem Ablegen nicht mehr, und der Kunde wird losgelassen", async () => {
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  await kostenLaeufeAufwaermen(welt, T);
  const leer = await offeneKiLesen(welt);
  assert.deepEqual(leer.ergebnis, []);

  const A = kunde(3);
  const anruf = await beendeterAnruf(welt, A, iso(T));
  const antwort = kiAntwort(A, anruf.id, "a");
  await imDienstOhneMessung(welt, () => speicher.anrufkosten.kiAntwortVormerken(antwort, "preis"));

  const gelesen = await offeneKiLesen(welt);
  assert.equal(gelesen.ergebnis.length, 1);
  const { erfasstAm, ...ohneZeit } = gelesen.ergebnis[0];
  assert.deepEqual(ohneZeit, { ...antwort, grund: "preis" });
  assert.ok(!Number.isNaN(Date.parse(erfasstAm)));
  assert.equal((await offeneKiLesen(welt)).ergebnis.length, 1, "solange nichts abgelegt ist, bleibt der Vermerk offen");

  await imDienstOhneMessung(welt, () => speicher.anrufkosten.kiAntwortAblegen(antwort, 77));
  assert.deepEqual((await offeneKiLesen(welt)).ergebnis, [], "nach dem Ablegen ist der Vermerk weg");
  const danach = await offeneKiLesen(welt);
  assert.deepEqual(danach.ergebnis, []);
  assert.equal(danach.abfragen, leer.abfragen, "der Kunde wird nicht mehr besucht");
});

async function alsBetreiber(db, sql, werte) {
  const { rows } = await db.query("SELECT current_user AS rolle");
  await db.query("RESET ROLE");
  await db.query(sql, werte);
  await db.query(`SET ROLE ${rows[0].rolle}`);
}

async function laufMitEinschub({ welt, lauf, nachAbfrage, einschub }) {
  const stand = { abfragen: 0, eingeschoben: nachAbfrage === 0 };
  if (stand.eingeschoben) await einschub();
  dienstVerbindung.nachAbfrage = async () => {
    stand.abfragen += 1;
    if (stand.abfragen !== nachAbfrage) return;
    stand.eingeschoben = true;
    await einschub();
  };
  try {
    const { ergebnis } = await imDienst(welt, lauf);
    if (!stand.eingeschoben) await einschub();
    return { ergebnis, eingeschoben: stand.eingeschoben };
  } finally {
    dienstVerbindung.nachAbfrage = null;
  }
}

async function anJederStelleDesLaufs(aufbauen, pruefen) {
  for (let nachAbfrage = 0; ; nachAbfrage += 1) {
    const eingeschoben = await pruefen(await aufbauen(), nachAbfrage);
    if (!eingeschoben) return nachAbfrage;
  }
}

test("Anrufkosten: endet ein Anruf, während der Lauf läuft, liefert ihn spätestens der nächste Lauf", async () => {
  const A = kunde(1);
  const B = kunde(2);
  const aufbauen = async () => {
    const welt = await datenbankWieNachStartAufBestand(4);
    await kostenLaeufeAufwaermen(welt, T);
    const laufend = await anrufAnlegen(welt, A);
    await welt.store.markAnswered(laufend.id);
    const faellig = await beendeterAnruf(welt, B, iso(T - 30 * MINUTE_MS));
    return { welt, laufend, faellig };
  };
  const stellen = await anJederStelleDesLaufs(aufbauen, async ({ welt, laufend, faellig }, nachAbfrage) => {
    const anrufEndet = () =>
      alsBetreiber(welt.db, "UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2", [iso(T - 10 * MINUTE_MS), laufend.id]);
    const erster = await laufMitEinschub({ welt, lauf: () => speicher.anrufkosten.offeneAnrufe(kostenLaufZu(T)), nachAbfrage, einschub: anrufEndet });
    const naechster = (await offeneKostenLesen(welt, T)).ergebnis.map((zeile) => zeile.id);
    assert.ok(erster.ergebnis.some((zeile) => zeile.id === faellig.id), `Ende nach Abfrage ${nachAbfrage}: B ist im ersten Lauf`);
    assert.deepEqual(naechster, [laufend.id, faellig.id], `Ende nach Abfrage ${nachAbfrage}: der nächste Lauf liefert den beendeten Anruf von A`);
    return erster.eingeschoben;
  });
  assert.ok(stellen > 1, "der Einschub kam an mehr als einer Stelle des Laufs");
});

test("KI-Kosten: entsteht ein Vermerk, während der Lauf läuft, liefert ihn spätestens der nächste Lauf", async () => {
  const A = kunde(1);
  const B = kunde(2);
  const aufbauen = async () => {
    const welt = await datenbankWieNachStartAufBestand(4);
    await kostenLaeufeAufwaermen(welt, T);
    const anrufA = await beendeterAnruf(welt, A, iso(T));
    const anrufB = await beendeterAnruf(welt, B, iso(T));
    await imDienstOhneMessung(welt, () => speicher.anrufkosten.kiAntwortVormerken(kiAntwort(B, anrufB.id, "b"), "speicher"));
    return { welt, anrufA };
  };
  const stellen = await anJederStelleDesLaufs(aufbauen, async ({ welt, anrufA }, nachAbfrage) => {
    const vermerkEntsteht = () =>
      alsBetreiber(
        welt.db,
        `INSERT INTO anruf_ki_offen (id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, grund)
          VALUES ('ki_8322_a', $1, $2, 'zusammenfassung', 'test-modell', 120, 0, 0, 30, 'speicher')`,
        [A, anrufA.id],
      );
    const erster = await laufMitEinschub({ welt, lauf: () => speicher.anrufkosten.offeneKiAntworten(), nachAbfrage, einschub: vermerkEntsteht });
    const naechster = (await offeneKiLesen(welt)).ergebnis.map((zeile) => zeile.id);
    assert.ok(erster.ergebnis.some((zeile) => zeile.id === "ki_8322_b"), `Vermerk nach Abfrage ${nachAbfrage}: B ist im ersten Lauf`);
    assert.deepEqual(naechster, ["ki_8322_a", "ki_8322_b"], `Vermerk nach Abfrage ${nachAbfrage}: der nächste Lauf liefert den Vermerk von A`);
    return erster.eingeschoben;
  });
  assert.ok(stellen > 1, "der Einschub kam an mehr als einer Stelle des Laufs");
});

const SPRACH_FENSTER_MS = 72 * STUNDE_MS;
const sprachLaufZu = (jetzt) => iso(jetzt - SPRACH_FENSTER_MS);
const offeneSprachminutenLesen = (welt, jetzt) =>
  imDienst(welt, () => speicher.offeneSprachminuten(sprachLaufZu(jetzt)));
const sprachOffen = (zeilen) =>
  zeilen.map(({ call, ereignisVorhanden }) => [call.tenantId, call.id, ereignisVorhanden]);

async function gesprochenerAnruf(welt, { tenantId, endeIso, ereignis = true }) {
  const call = await anrufAnlegen(welt, tenantId);
  await welt.store.markAnswered(call.id);
  if (ereignis) await welt.store.endCallRecord(call.id);
  else
    await imKunden(welt.db, tenantId, [
      "UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2",
      [endeIso, call.id],
    ]);
  await imKunden(welt.db, tenantId, [
    "UPDATE call SET answered_at = $1, ended_at = $2 WHERE id = $3",
    [iso(Date.parse(endeIso) - MINUTE_MS), endeIso, call.id],
  ]);
  return call;
}

async function welteMitAbgerechnetenAnrufen(anzahl) {
  const welt = await datenbankWieNachStartAufBestand(anzahl);
  for (let nr = 0; nr < anzahl; nr += 1)
    await welt.store.markBilled(
      (await gesprochenerAnruf(welt, { tenantId: kunde(nr), endeIso: iso(T - STUNDE_MS) })).id,
    );
  return welt;
}

test("Sprachminuten: bei 10 und bei 200 Kunden mit je einem abgerechneten Anruf braucht der Nachbuchlauf gleich viele Abfragen", async () => {
  const wenigeWelt = await welteMitAbgerechnetenAnrufen(WENIGE);
  const vieleWelt = await welteMitAbgerechnetenAnrufen(VIELE);
  await offeneSprachminutenLesen(wenigeWelt, T);
  await offeneSprachminutenLesen(vieleWelt, T);
  const wenige = await offeneSprachminutenLesen(wenigeWelt, T);
  const viele = await offeneSprachminutenLesen(vieleWelt, T);
  assert.deepEqual([wenige.ergebnis, viele.ergebnis], [[], []]);
  assert.equal(
    viele.abfragen,
    wenige.abfragen,
    `offene Sprachminuten bei ${WENIGE} und bei ${VIELE} Kunden mit abgerechnetem Anruf`,
  );
});

test("Sprachminuten: der Lauf liefert offene Anrufe wie heute, nach markBilled nicht mehr, und lässt die Kunden los", async () => {
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  await offeneSprachminutenLesen(welt, T);
  const leer = await offeneSprachminutenLesen(welt, T);
  assert.deepEqual(leer.ergebnis, []);

  const A = kunde(2);
  const B = kunde(5);
  const anrufA = await gesprochenerAnruf(welt, {
    tenantId: A,
    endeIso: iso(T - 10 * MINUTE_MS),
    ereignis: false,
  });
  const anrufB = await gesprochenerAnruf(welt, { tenantId: B, endeIso: iso(T - 2 * STUNDE_MS) });
  await gesprochenerAnruf(welt, {
    tenantId: kunde(7),
    endeIso: iso(T - SPRACH_FENSTER_MS - STUNDE_MS),
  });

  const erster = sprachOffen((await offeneSprachminutenLesen(welt, T)).ergebnis);
  assert.deepEqual(
    erster,
    [
      [A, anrufA.id, false],
      [B, anrufB.id, true],
    ],
    "A ohne gebuchtes Ereignis, B mit dem Ereignis aus dem Anrufende, der Anruf vor 73 h fehlt",
  );
  assert.deepEqual(
    sprachOffen((await offeneSprachminutenLesen(welt, T)).ergebnis),
    erster,
    "solange nichts abgerechnet ist, bleiben beide offen",
  );

  await welt.store.markBilled(anrufA.id);
  await welt.store.markBilled(anrufB.id);
  assert.deepEqual(
    (await offeneSprachminutenLesen(welt, T)).ergebnis,
    [],
    "nach markBilled ist nichts mehr offen",
  );
  const danach = await offeneSprachminutenLesen(welt, T);
  assert.deepEqual(danach.ergebnis, []);
  assert.equal(
    danach.abfragen,
    leer.abfragen,
    "A, B und der Kunde mit dem Anruf außerhalb des Fensters werden nicht mehr besucht",
  );
});

test("Sprachminuten: endet ein Anruf, während der Lauf läuft, liefert ihn spätestens der nächste Lauf", async () => {
  const A = kunde(1);
  const B = kunde(2);
  const aufbauen = async () => {
    const welt = await datenbankWieNachStartAufBestand(4);
    await offeneSprachminutenLesen(welt, T);
    const laufend = await anrufAnlegen(welt, A);
    await welt.store.markAnswered(laufend.id);
    await imKunden(welt.db, A, [
      "UPDATE call SET answered_at = $1 WHERE id = $2",
      [iso(T - 20 * MINUTE_MS), laufend.id],
    ]);
    const offenB = await gesprochenerAnruf(welt, { tenantId: B, endeIso: iso(T - 30 * MINUTE_MS) });
    return { welt, laufend, offenB };
  };
  const stellen = await anJederStelleDesLaufs(
    aufbauen,
    async ({ welt, laufend, offenB }, nachAbfrage) => {
      const anrufEndet = () =>
        alsBetreiber(welt.db, "UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2", [
          iso(T - 10 * MINUTE_MS),
          laufend.id,
        ]);
      const erster = await laufMitEinschub({
        welt,
        lauf: () => speicher.offeneSprachminuten(sprachLaufZu(T)),
        nachAbfrage,
        einschub: anrufEndet,
      });
      const naechster = (await offeneSprachminutenLesen(welt, T)).ergebnis.map(
        ({ call }) => call.id,
      );
      assert.ok(
        erster.ergebnis.some(({ call }) => call.id === offenB.id),
        `Ende nach Abfrage ${nachAbfrage}: B ist im ersten Lauf`,
      );
      assert.deepEqual(
        naechster,
        [laufend.id, offenB.id],
        `Ende nach Abfrage ${nachAbfrage}: der nächste Lauf liefert den beendeten Anruf von A`,
      );
      return erster.eingeschoben;
    },
  );
  assert.ok(stellen > 1, "der Einschub kam an mehr als einer Stelle des Laufs");
});

const berichtLesen = (welt) =>
  imDienst(
    welt,
    async () => (await speicher.exportTenantDataGelesen(null, { bericht: true })).calls,
  );
const berichtAnrufe = (calls) => calls.map((call) => [call.tenantId, call.id]);

test("Bericht: ohne Anruf braucht der Bericht bei 10 und bei 200 Kunden gleich viele Abfragen", async () => {
  const wenigeWelt = await datenbankWieNachStartAufBestand(WENIGE);
  const vieleWelt = await datenbankWieNachStartAufBestand(VIELE);
  await berichtLesen(wenigeWelt);
  await berichtLesen(vieleWelt);
  const wenige = await berichtLesen(wenigeWelt);
  const viele = await berichtLesen(vieleWelt);
  assert.deepEqual([wenige.ergebnis, viele.ergebnis], [[], []]);
  assert.equal(
    viele.abfragen,
    wenige.abfragen,
    `Bericht bei ${WENIGE} und bei ${VIELE} Kunden ohne Anruf`,
  );
});

test("Bericht: er liefert alle Anrufe nach Kunde und neueste zuerst, und nach der Aufbewahrung wird ein Kunde ohne Anruf nicht mehr besucht", async () => {
  const welt = await datenbankWieNachStartAufBestand(MIT_ANRUFEN);
  const erster3 = await anrufAnlegen(welt, kunde(3));
  const zweiter3 = await anrufAnlegen(welt, kunde(3));
  const anruf5 = await anrufAnlegen(welt, kunde(5));
  await berichtLesen(welt);
  const vorher = await berichtLesen(welt);
  assert.deepEqual(berichtAnrufe(vorher.ergebnis), berichtAnrufe([zweiter3, erster3, anruf5]));

  const alt9a = await beendeterAnruf(welt, kunde(9), "2020-01-01T10:00:00.000Z");
  const alt9b = await beendeterAnruf(welt, kunde(9), "2020-01-02T10:00:00.000Z");
  assert.deepEqual(
    berichtAnrufe((await berichtLesen(welt)).ergebnis),
    berichtAnrufe([zweiter3, erster3, anruf5, alt9b, alt9a]),
    "drei Kunden: Kunde aufsteigend, darin der neueste Anruf zuerst",
  );

  const removed = await imDienstOhneMessung(welt, () => speicher.pruneOldData(30, 30, 30));
  assert.equal(
    removed.calls,
    2,
    "die Aufbewahrung löscht genau die beiden alten Anrufe von Kunde 9",
  );
  assert.deepEqual(
    berichtAnrufe((await berichtLesen(welt)).ergebnis),
    berichtAnrufe([zweiter3, erster3, anruf5]),
  );
  const danach = await berichtLesen(welt);
  assert.deepEqual(berichtAnrufe(danach.ergebnis), berichtAnrufe([zweiter3, erster3, anruf5]));
  assert.equal(
    danach.abfragen,
    vorher.abfragen,
    "Kunde 9 hat keinen Anruf mehr und wird nicht mehr besucht",
  );
});

test("Bericht: entsteht der erste Anruf eines Kunden, während der Bericht läuft, liefert ihn spätestens der nächste Bericht", async () => {
  const A = kunde(1);
  const B = kunde(2);
  const aufbauen = async () => {
    const welt = await datenbankWieNachStartAufBestand(4);
    await berichtLesen(welt);
    const anrufB = await anrufAnlegen(welt, B);
    return { welt, anrufB };
  };
  const stellen = await anJederStelleDesLaufs(aufbauen, async ({ welt, anrufB }, nachAbfrage) => {
    const anrufEntsteht = () =>
      alsBetreiber(
        welt.db,
        "INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at) VALUES ('call_8322_neu', $1, 'st_8322_neu', 'outbound', 'active', $2)",
        [A, iso(T)],
      );
    const erster = await laufMitEinschub({
      welt,
      lauf: async () => (await speicher.exportTenantDataGelesen(null, { bericht: true })).calls,
      nachAbfrage,
      einschub: anrufEntsteht,
    });
    const naechster = (await berichtLesen(welt)).ergebnis.map((call) => call.id);
    assert.ok(
      erster.ergebnis.some((call) => call.id === anrufB.id),
      `Anruf nach Abfrage ${nachAbfrage}: B ist im ersten Bericht`,
    );
    assert.deepEqual(
      naechster,
      ["call_8322_neu", anrufB.id],
      `Anruf nach Abfrage ${nachAbfrage}: der nächste Bericht liefert den neuen Anruf von A`,
    );
    return erster.eingeschoben;
  });
  assert.ok(stellen > 1, "der Einschub kam an mehr als einer Stelle des Laufs");
});

const TAG_MS = 24 * STUNDE_MS;
const AUFBEWAHREN_TAGE = 30;
const DIAGNOSE_TAGE = 7;
const BELEGE_TAGE = 7;
const BELEG_KARTE = { outcome: "ok", evidence: [{ quote: "Zitat" }] };
const zeitVergeht = (ms) => steuereTestUhr({ art: "vorstellen", ms });
const aufbewahren = async (welt, tage = [AUFBEWAHREN_TAGE, DIAGNOSE_TAGE, BELEGE_TAGE]) => {
  const lauf = await imDienst(welt, () => speicher.pruneOldData(...tage));
  await speicher.drainFlushes();
  return lauf;
};
const geloescht = ({ calls, actionItems, notifications, diagnosticTranscripts, resultEvidence }) => ({
  calls,
  actionItems,
  notifications,
  diagnosticTranscripts,
  resultEvidence,
});
const nichtsGeloescht = { calls: 0, actionItems: 0, notifications: 0, diagnosticTranscripts: 0, resultEvidence: 0 };

async function laufenderAnruf(welt, tenantId, { diagnostic = false, beleg = false } = {}) {
  const call = welt.store.createCall({
    direction: "outbound", from: welt.naechsterAbsender(), to: ZIEL, goal: "Test 8322", tenantId, provider: "telnyx", diagnostic,
  });
  await welt.store.persistCall(call.id);
  if (diagnostic) await welt.store.addTranscript(call.id, "agent", "Diagnose-Satz");
  if (beleg) await imKunden(welt.db, tenantId, ["UPDATE call SET result = $1::jsonb WHERE id = $2", [JSON.stringify(BELEG_KARTE), call.id]]);
  return call;
}

async function jetztBeendeterAnruf(welt, tenantId, art) {
  const call = await laufenderAnruf(welt, tenantId, art);
  await welt.store.endCallRecord(call.id);
  return call;
}

async function postfachAmAnruf(welt, call) {
  const { item } = await welt.store.addActionItem(call.id, "Rückruf vereinbaren", "todo");
  await welt.store.toggleActionItem(call.tenantId, item.id);
  await welt.store.addNotification("Anruf beendet", "Bitte ansehen", call.id);
}

const bestandVon = async (welt, tenantId) => {
  const ids = async (sql) => (await imKunden(welt.db, tenantId, [sql])).map((zeile) => zeile.id).sort();
  return {
    anrufe: await ids("SELECT id FROM call"),
    punkte: (await ids("SELECT id FROM action_item")).length,
    meldungen: (await ids("SELECT id FROM notification")).length,
    transkripte: (await ids("SELECT call_id AS id FROM transcript_segment")).length,
    belege: (await ids("SELECT id FROM call WHERE result ? 'evidence'")).length,
  };
};

async function welteMitFrischemBestand(anzahl) {
  const welt = await datenbankWieNachStartAufBestand(anzahl);
  for (let nr = 0; nr < anzahl; nr += 1) await postfachAmAnruf(welt, await jetztBeendeterAnruf(welt, kunde(nr)));
  return welt;
}

test("Aufbewahrung: bei 10 und bei 200 Kunden mit je einem frischen Anruf, Aktionspunkt und einer Meldung braucht der Lauf gleich viele Abfragen", async () => {
  steuereTestUhr({ art: "anhalten" });
  const wenigeWelt = await welteMitFrischemBestand(WENIGE);
  const vieleWelt = await welteMitFrischemBestand(VIELE);
  await aufbewahren(wenigeWelt);
  await aufbewahren(vieleWelt);
  const wenige = await aufbewahren(wenigeWelt);
  const viele = await aufbewahren(vieleWelt);
  assert.deepEqual([geloescht(wenige.ergebnis), geloescht(viele.ergebnis)], [nichtsGeloescht, nichtsGeloescht]);
  assert.equal(viele.abfragen, wenige.abfragen, `Aufbewahrung bei ${WENIGE} und bei ${VIELE} Kunden mit frischem Bestand`);
  const { anrufe, ...rest } = await bestandVon(vieleWelt, kunde(VIELE - 1));
  assert.equal(anrufe.length, 1, "der frische Anruf bleibt");
  assert.deepEqual(rest, { punkte: 1, meldungen: 1, transkripte: 0, belege: 0 }, "frischer Punkt und frische Meldung bleiben");
});

test("Aufbewahrung: der Lauf löscht genau das Abgelaufene bei A und B, bei keinem anderen Kunden, und später das inzwischen Abgelaufene, ohne dass A noch etwas tut", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  await aufbewahren(welt);
  const A = kunde(2);
  const B = kunde(6);
  const C = kunde(8);
  const bestand = {};
  for (const tenantId of [A, B]) {
    const alt = await jetztBeendeterAnruf(welt, tenantId);
    const jung = await laufenderAnruf(welt, tenantId, { diagnostic: true, beleg: true });
    await postfachAmAnruf(welt, jung);
    bestand[tenantId] = { alt, jung };
  }
  zeitVergeht(2 * TAG_MS);
  for (const tenantId of [A, B]) await welt.store.endCallRecord(bestand[tenantId].jung.id);
  zeitVergeht((AUFBEWAHREN_TAGE - 1) * TAG_MS);
  const frischC = await jetztBeendeterAnruf(welt, C, { diagnostic: true, beleg: true });
  const vorherC = await bestandVon(welt, C);

  const erster = await aufbewahren(welt);
  assert.deepEqual(
    geloescht(erster.ergebnis),
    { calls: 2, actionItems: 2, notifications: 2, diagnosticTranscripts: 2, resultEvidence: 2 },
    "je Kunde A und B: der Anruf von vor 31 Tagen, der erledigte Punkt und die Meldung von vor 31 Tagen, Transkript und Belege des Diagnoseanrufs von vor 29 Tagen",
  );
  for (const tenantId of [A, B])
    assert.deepEqual(
      await bestandVon(welt, tenantId),
      { anrufe: [bestand[tenantId].jung.id], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 },
      `${tenantId}: nur der Anruf von vor 29 Tagen bleibt, ohne Transkript und Belege`,
    );
  assert.deepEqual(await bestandVon(welt, C), vorherC, "C hat nur Frisches und verliert nichts");
  assert.deepEqual(vorherC.anrufe, [frischC.id]);
  assert.deepEqual(geloescht((await aufbewahren(welt)).ergebnis), nichtsGeloescht, "gleich danach ist nichts mehr abgelaufen");

  zeitVergeht(2 * TAG_MS);
  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, calls: 2 },
    "zwei Tage später sind die Anrufe von A und B abgelaufen, die inzwischen 31 Tage alt sind",
  );
  for (const tenantId of [A, B]) assert.deepEqual((await bestandVon(welt, tenantId)).anrufe, [], `${tenantId}: kein Anruf mehr`);
  assert.deepEqual(await bestandVon(welt, C), vorherC, "C ist erst 2 Tage alt und bleibt");
});

test("Aufbewahrung: ist die Frist 0 oder kleiner, bleiben Anrufe, Punkte und Meldungen, Diagnose-Transkripte und Belege gelten ab jetzt, und eine spätere Frist löscht das Alte doch", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  await aufbewahren(welt);
  const A = kunde(3);
  const alt = await jetztBeendeterAnruf(welt, A);
  await postfachAmAnruf(welt, alt);
  zeitVergeht((AUFBEWAHREN_TAGE + 1) * TAG_MS - STUNDE_MS);
  const diagnose = await jetztBeendeterAnruf(welt, A, { diagnostic: true, beleg: true });
  zeitVergeht(STUNDE_MS);

  const abgeschaltet = await aufbewahren(welt, [0, 0, -3]);
  assert.deepEqual(
    geloescht(abgeschaltet.ergebnis),
    { ...nichtsGeloescht, diagnosticTranscripts: 1, resultEvidence: 1 },
    "Frist 0 löscht keine Anrufe, Punkte und Meldungen, aber Transkript und Belege des Diagnoseanrufs von vor 1 Stunde",
  );
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [alt.id, diagnose.id].sort(), punkte: 1, meldungen: 1, transkripte: 0, belege: 0 });
  assert.deepEqual(geloescht((await aufbewahren(welt, [-1, DIAGNOSE_TAGE, BELEGE_TAGE])).ergebnis), nichtsGeloescht, "auch eine negative Frist löscht nichts");

  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, calls: 1, actionItems: 1, notifications: 1 },
    "wird die Frist wieder eingeschaltet, löscht der Lauf den Anruf, den Punkt und die Meldung von vor 31 Tagen",
  );
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [diagnose.id], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 });
});

test("Aufbewahrung: keine Zeile wird vor ihrer Grenze gelöscht, auch nicht 1 ms davor, und an der Grenze wird sie beim nächsten Lauf gelöscht", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  await aufbewahren(welt);
  const A = kunde(4);
  const B = kunde(5);
  await jetztBeendeterAnruf(welt, A);
  zeitVergeht(2);
  const juenger = await jetztBeendeterAnruf(welt, A);
  await postfachAmAnruf(welt, juenger);
  const fremd = await jetztBeendeterAnruf(welt, B);
  await postfachAmAnruf(welt, fremd);
  zeitVergeht(AUFBEWAHREN_TAGE * TAG_MS - 1);

  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, calls: 1 },
    "die Grenze liegt 1 ms nach dem älteren und 1 ms vor dem jüngeren Anruf",
  );
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [juenger.id], punkte: 1, meldungen: 1, transkripte: 0, belege: 0 });
  assert.deepEqual(await bestandVon(welt, B), { anrufe: [fremd.id], punkte: 1, meldungen: 1, transkripte: 0, belege: 0 });

  zeitVergeht(1);
  assert.deepEqual(geloescht((await aufbewahren(welt)).ergebnis), nichtsGeloescht, "genau an der Grenze wird noch nichts gelöscht");
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [juenger.id], punkte: 1, meldungen: 1, transkripte: 0, belege: 0 });

  zeitVergeht(1);
  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, calls: 2, actionItems: 2, notifications: 2 },
    "1 ms nach der Grenze sind der jüngere Anruf von A und der gleich alte von B mit Punkt und Meldung weg",
  );
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 });
  assert.deepEqual(await bestandVon(welt, B), { anrufe: [], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 });
});

test("Aufbewahrung: ein Diagnose-Transkript, das erst nach dem Ende des Anrufs und nach einem Lauf ankommt, wird nach seiner Frist trotzdem gelöscht", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankWieNachStartAufBestand(WENIGE);
  await aufbewahren(welt);
  const A = kunde(7);
  await jetztBeendeterAnruf(welt, A, { diagnostic: true });
  zeitVergeht((DIAGNOSE_TAGE + 1) * TAG_MS);
  const spaet = welt.store.createCall({
    direction: "outbound", from: welt.naechsterAbsender(), to: ZIEL, goal: "Test 8322", tenantId: A, provider: "telnyx", diagnostic: true,
  });
  await welt.store.persistCall(spaet.id);
  await welt.store.endCallRecord(spaet.id);

  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, diagnosticTranscripts: 1 },
    "der Lauf löscht das Transkript des älteren Diagnoseanrufs; der gerade beendete hat noch keins",
  );
  await welt.store.addTranscript(spaet.id, "agent", "Diagnose-Satz, vom Anbieter nachgeliefert");
  assert.equal((await bestandVon(welt, A)).transkripte, 1, "das nachgelieferte Transkript ist angekommen");
  assert.deepEqual(geloescht((await aufbewahren(welt)).ergebnis), nichtsGeloescht, "innerhalb der Frist bleibt es");

  zeitVergeht((DIAGNOSE_TAGE + 1) * TAG_MS);
  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, diagnosticTranscripts: 1 },
    "nach seiner Frist löscht der Lauf das nachgelieferte Transkript, obwohl es nach dem letzten Lauf kam",
  );
  assert.equal((await bestandVon(welt, A)).transkripte, 0, "von A ist kein Diagnose-Transkript mehr da");
});

const transkripteAufraeumen = (welt) => imDienst(welt, () => speicher.transkripteAufraeumen());

async function welteMitFrischemTranskript(anzahl) {
  const welt = await datenbankWieNachStartAufBestand(anzahl);
  for (let nr = 0; nr < anzahl; nr += 1) {
    const call = await laufenderAnruf(welt, kunde(nr));
    await welt.store.addTranscript(call.id, "agent", "Guten Tag, hier spricht ein KI-Assistent.");
    await welt.store.endCallRecord(call.id);
  }
  return welt;
}

test("Transkript-Lauf: bei 10 und bei 200 Kunden mit je einem frisch beendeten Anruf, dessen Transkript noch nicht fällig ist, braucht der Lauf gleich viele Abfragen und löscht nichts", async () => {
  steuereTestUhr({ art: "anhalten" });
  const wenigeWelt = await welteMitFrischemTranskript(WENIGE);
  const vieleWelt = await welteMitFrischemTranskript(VIELE);
  await transkripteAufraeumen(wenigeWelt);
  await transkripteAufraeumen(vieleWelt);
  const wenige = await transkripteAufraeumen(wenigeWelt);
  const viele = await transkripteAufraeumen(vieleWelt);
  assert.equal(viele.abfragen, wenige.abfragen, `Transkript-Lauf bei ${WENIGE} und bei ${VIELE} Kunden mit nicht fälligem Transkript`);
  assert.equal((await bestandVon(vieleWelt, kunde(VIELE - 1))).transkripte, 1, "das noch nicht fällige Transkript bleibt");
});
