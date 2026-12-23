import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  bindSubToTenant,
  resolveTenant,
  tenantContext,
} from "../../src/store/state-ops.js";
import { makePgTestStore } from "../pg-helpers.js";
import {
  BOOTSTRAP_TENANT_ID,
} from "../../src/begriffe/mandant.ts";
import {
  DEFAULT_GREETING,
  defaultSettings,
  defaultSettingsMap,
  demoCalendar,
} from "../../src/store.js";

const TENANT_A = "alex";
const TENANT_B = "maria";

async function speicherMitMandantB() {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [TENANT_B]);
  return store;
}

const einstellungenVon = async (store, tenantId) => (await store.kunde(tenantId)).settings;

test("Einstellungen je Mandant: updateSettings(B) laesst A unberuehrt", async () => {
  const store = await speicherMitMandantB();
  await store.updateSettings(TENANT_B, { agentName: "Maria-Agent" });
  assert.equal((await einstellungenVon(store, TENANT_B)).agentName, "Maria-Agent");
  assert.equal((await einstellungenVon(store, BOOTSTRAP_TENANT_ID)).agentName, defaultSettings().agentName, "A bleibt Default");
});

test("neuer Mandant ohne Einstellungen: der Speicher liefert frische Defaults", async () => {
  const store = await speicherMitMandantB();
  assert.deepEqual(await einstellungenVon(store, TENANT_B), defaultSettings(), "frische Default-Settings");
});

test("tenantContext(owner): der Kontext fuehrt keinen Kalender", () => {
  const s = makeDefaultState();
  const ctx = tenantContext(s, "", BOOTSTRAP_TENANT_ID);
  assert.equal(Object.hasOwn(ctx, "calendar"), false, "der Kalender kommt nur aus der Datenbank");
});

test("tenantContext(owner) bei frischem Speicher: settings == defaults; der Zustand hat keinen Kalender", async () => {
  const { store } = await makePgTestStore();
  const ctx = await store.tenantContext(BOOTSTRAP_TENANT_ID);
  assert.deepEqual(ctx.settings, defaultSettings());
  assert.equal(Object.hasOwn(makeDefaultState(), "calendar"), false);
});

const JAHR = 2027;
const JANUAR = 0;
const lokal = (tagImMonat, stunde, minute) =>
  new Date(JAHR, JANUAR, tagImMonat, stunde, minute).toISOString();

test("[NIE1] demoCalendar: Uhr 30.01.2027 09:00, drei Termine in Ortszeit, jedes Mal frische Objekte", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(JAHR, JANUAR, 30, 9, 0) });
  const kalender = demoCalendar();
  assert.deepEqual(kalender, [
    { id: "ev1", title: "Team-Meeting", start: lokal(31, 10, 0), end: lokal(31, 11, 0) },
    { id: "ev2", title: "Mittagessen mit Alex", start: lokal(32, 12, 0), end: lokal(32, 13, 0) },
    { id: "ev3", title: "Projekt-Review", start: lokal(33, 15, 0), end: lokal(33, 16, 30) },
  ]);
  const zweiter = demoCalendar();
  assert.notEqual(zweiter, kalender);
  assert.notEqual(zweiter[0], kalender[0]);
});

test("[NIE2] defaultSettings: Rechte aus, kein language, agentStyle null, frisches Objekt, Begrüßung nennt KI und Transkription", () => {
  const einstellungen = defaultSettings();
  for (const feld of ["allowPersonalData", "allowBankData", "allowResearch", "allowCallMemory"]) {
    assert.equal(einstellungen[feld], false, feld);
  }
  assert.equal("language" in einstellungen, false);
  assert.equal(einstellungen.agentStyle, null);
  assert.equal(einstellungen.greeting, DEFAULT_GREETING);
  assert.notEqual(defaultSettings(), einstellungen);
  assert.match(DEFAULT_GREETING, /KI/);
  assert.match(DEFAULT_GREETING, /transkribiert/);
});

test("[NIE3] defaultSettingsMap führt nur owner und liefert neue Objekte", () => {
  const erwarteteWerte = [[defaultSettingsMap, defaultSettings()]];
  for (const [fabrik, erwartet] of erwarteteWerte) {
    const karte = fabrik();
    assert.deepEqual(Object.keys(karte), [BOOTSTRAP_TENANT_ID]);
    assert.deepEqual(karte[BOOTSTRAP_TENANT_ID], erwartet);
    assert.notEqual(fabrik(), karte);
    assert.notEqual(fabrik()[BOOTSTRAP_TENANT_ID], karte[BOOTSTRAP_TENANT_ID]);
  }
});

const STIL_WARM = "warm-persoenlich";

test("updateSettings: null und leerer Text setzen eine optionale Auswahl zurueck und gelten als geaendert", async () => {
  for (const leer of [null, ""]) {
    const store = await speicherMitMandantB();
    await store.updateSettings(TENANT_B, { agentStyle: STIL_WARM });
    const ergebnis = await store.updateSettings(TENANT_B, { agentStyle: leer });
    assert.deepEqual(ergebnis.changed, ["agentStyle"]);
    assert.equal((await einstellungenVon(store, TENANT_B)).agentStyle, null);
  }
});

test("updateSettings: Auswahl wird gross/klein-unabhaengig auf die Schreibweise der Liste gesetzt", async () => {
  const store = await speicherMitMandantB();
  const ergebnis = await store.updateSettings(TENANT_B, { agentStyle: STIL_WARM.toUpperCase() });
  assert.deepEqual(ergebnis.changed, ["agentStyle"]);
  assert.equal((await einstellungenVon(store, TENANT_B)).agentStyle, STIL_WARM);
});

test("updateSettings: Nicht-Text und unbekannter Text bei einer Auswahl werden abgelehnt, nichts aendert sich", async () => {
  const store = await speicherMitMandantB();
  await store.updateSettings(TENANT_B, { agentStyle: STIL_WARM });
  const ergebnis = await store.updateSettings(TENANT_B, { agentStyle: 5, language: "de" });
  assert.deepEqual(ergebnis.changed, []);
  const einstellungen = await einstellungenVon(store, TENANT_B);
  assert.equal(einstellungen.agentStyle, STIL_WARM);
  assert.equal("language" in einstellungen, false);
});

test("updateSettings: unbekannte Schluessel werden ignoriert", async () => {
  const store = await speicherMitMandantB();
  const ergebnis = await store.updateSettings(TENANT_B, { unbekannt: undefined, toString: undefined });
  assert.deepEqual(ergebnis.changed, []);
  assert.equal(Object.hasOwn(await einstellungenVon(store, TENANT_B), "unbekannt"), false);
});

test("bindSubToTenant: ohne Subjekt oder ohne Mandant wird nichts eingetragen", () => {
  const zustand = makeDefaultState();
  bindSubToTenant(zustand, "sub-1", "");
  bindSubToTenant(zustand, "", TENANT_A);
  bindSubToTenant(zustand, "sub-2", undefined);
  assert.deepEqual(zustand.subIndex, {});
  bindSubToTenant(zustand, "sub-3", TENANT_B);
  assert.deepEqual(zustand.subIndex, { "sub-3": TENANT_B });
});

test("resolveTenant: ohne Subjekt gibt es null, auch wenn ein Mandant kein Subjekt hat", () => {
  const zustand = makeDefaultState();
  zustand.tenants.push({ id: TENANT_B });
  assert.equal(resolveTenant(zustand, undefined), null);
  assert.equal(resolveTenant(zustand, ""), null);
});

test("setProfile: spaetere Aenderung behaelt die frueheren Felder des Mandanten", async () => {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [TENANT_B]);
  await store.setProfile(TENANT_B, { allowCalendar: true });
  const ergebnis = await store.setProfile(TENANT_B, { allowBooking: false });
  assert.deepEqual(ergebnis.changed, ["allowBooking"]);
  const { rows } = await db.query(`SELECT data FROM profile WHERE tenant_id = $1`, [TENANT_B]);
  assert.deepEqual(rows[0].data, { allowCalendar: true, allowBooking: false });
});
