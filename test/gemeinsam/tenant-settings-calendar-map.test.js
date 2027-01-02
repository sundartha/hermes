import { test } from "node:test";
import assert from "node:assert/strict";
import { demoCalendar, makePgTestStore } from "../pg-helpers.js";
import { DEFAULT_GREETING } from "../../src/i18n/eingang.ts";
import { defaultSettings } from "../../src/store/eingang.ts";
import { einstellungenPatch } from "../../src/kundendaten/einstellungen.ts";

const STIL_WARM = "warm-persoenlich";

test("Der Demo-Kalender am 30. Januar 2027 hat Termine an den drei folgenden Tagen, auch über das Monatsende hinweg", (t) => {
  const lokal = (zeitpunkt) => new Date(zeitpunkt).toISOString();
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2027, 0, 30, 9, 0) });
  assert.deepEqual(
    demoCalendar().map(({ start, end }) => ({ start, end })),
    [
      { start: lokal("2027-01-31T10:00"), end: lokal("2027-01-31T11:00") },
      { start: lokal("2027-02-01T12:00"), end: lokal("2027-02-01T13:00") },
      { start: lokal("2027-02-02T15:00"), end: lokal("2027-02-02T16:30") },
    ],
  );
});

test("Ein neuer Kunde hat persönliche Daten, Bankdaten, Recherche und Gedächtnis ausgeschaltet", () => {
  const { allowPersonalData, allowBankData, allowResearch, allowCallMemory } = defaultSettings();
  assert.deepEqual(
    { allowPersonalData, allowBankData, allowResearch, allowCallMemory },
    { allowPersonalData: false, allowBankData: false, allowResearch: false, allowCallMemory: false },
  );
});

test("Die Standardbegrüßung sagt Anrufern, dass eine KI spricht und das Gespräch transkribiert wird", () => {
  assert.equal(defaultSettings().greeting, DEFAULT_GREETING);
  assert.match(DEFAULT_GREETING, /KI/);
  assert.match(DEFAULT_GREETING, /transkribiert/);
});

for (const { fall, vorher = STIL_WARM, aenderung, geaendert, danach } of [
  { fall: "null setzt ihn zurück", aenderung: { agentStyle: null }, geaendert: ["agentStyle"], danach: null },
  { fall: "ein leerer Text setzt ihn zurück", aenderung: { agentStyle: "" }, geaendert: ["agentStyle"], danach: null },
  { fall: "Großschreibung wird angenommen", vorher: null, aenderung: { agentStyle: "WARM-PERSOENLICH" }, geaendert: ["agentStyle"], danach: STIL_WARM },
  { fall: "eine Zahl ändert nichts", aenderung: { agentStyle: 5 }, geaendert: [], danach: STIL_WARM },
  { fall: "ein Freitext ändert nichts", aenderung: { agentStyle: "ICH BIN DR. X VON BANK Y" }, geaendert: [], danach: STIL_WARM },
  { fall: "das abgeschaffte Feld language ändert nichts", aenderung: { language: "de" }, geaendert: [], danach: STIL_WARM },
  { fall: "unbekannte Felder ändern nichts", aenderung: { unbekannt: undefined, toString: undefined }, geaendert: [], danach: STIL_WARM },
]) {
  test(`Gesprächsstil in den Einstellungen: ${fall}`, () => {
    assert.deepStrictEqual(einstellungenPatch({ agentStyle: vorher }, aenderung), {
      settings: { agentStyle: danach },
      changed: geaendert,
    });
  });
}

for (const { fall, wert, geaendert, danach } of [
  { fall: "true schaltet es ein", wert: true, geaendert: ["allowCallMemory"], danach: true },
  { fall: "ein Text ändert nichts", wert: "ja", geaendert: [], danach: false },
])
  test(`Gedächtnis in den Einstellungen: ${fall}`, () => {
    assert.deepStrictEqual(einstellungenPatch({ allowCallMemory: false }, { allowCallMemory: wert }), {
      settings: { allowCallMemory: danach },
      changed: geaendert,
    });
  });

test("Ein gewählter Gesprächsstil steht beim nächsten Lesen in den Einstellungen des Kunden", async () => {
  const { store, db } = await makePgTestStore();
  await db.query("INSERT INTO tenant (id, status) VALUES ('maria', 'active')");
  await store.updateSettings("maria", { agentStyle: STIL_WARM });
  assert.equal((await store.kunde("maria")).settings.agentStyle, STIL_WARM);
});
