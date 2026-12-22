import assert from "node:assert/strict";
import { test } from "node:test";

import { abfragenWaehrend, zaehlend } from "../gemeinsam/abfragen-zaehlen.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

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
  return { db, store, zaehler: messend.zaehler, naechsterAbsender };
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
