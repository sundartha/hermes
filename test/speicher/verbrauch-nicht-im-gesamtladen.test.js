import assert from "node:assert/strict";
import { test } from "node:test";

import * as fassade from "../../src/store.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const KUNDE = "t_verbrauch_gesamtladen";
const NEUER_KUNDE = "t_verbrauch_spaeter";
const GESPEICHERTE_TOKENS = 650_000;
const VERFAELSCHTE_TOKENS = 999_999;
const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const BESTAND_ANLEGEN = `INSERT INTO usage (tenant_id, input_tokens, cost_eur, calls) VALUES ($1, $2, 0.60, 4)`;
const TOKENS_LESEN = "SELECT input_tokens::int AS input_tokens FROM usage WHERE tenant_id = $1";
const VERBRAUCHS_TABELLE = /\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:usage|usage_event|platform_tts_usage)\b/i;
const KOPIEN = ["usage", "usageEvents", "platformTtsUsage"];
const AUFFRISCHEN = ["nutzungAuffrischen", "nutzungAuffrischenVon"];

function protokollierenderLaeufer(runner, protokoll) {
  return {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: (text, werte) => {
            protokoll.push(text);
            return client.query(text, werte);
          },
        }),
      ),
  };
}

async function bestandMitVerbrauch() {
  const { db, runner } = await makePgTestStore();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(KUNDE_ANLEGEN, [KUNDE]);
  await db.query(BESTAND_ANLEGEN, [KUNDE, GESPEICHERTE_TOKENS]);
  const protokoll = [];
  const store = makePgStore(protokollierenderLaeufer(runner, protokoll));
  return { db, store, protokoll };
}

const verbrauchsAbfragen = (protokoll) => protokoll.filter((text) => VERBRAUCHS_TABELLE.test(text));

test("nach dem Start haelt der Speicher keine Kopie von Verbrauch, Nutzungsereignissen oder TTS-Zaehler, auch wenn ein Kunde Verbrauch hat", async () => {
  const { store } = await bestandMitVerbrauch();
  await store.init();

  const zustand = store.load();
  assert.deepEqual(
    KOPIEN.filter((schluessel) => schluessel in zustand),
    [],
    "diese Verbrauchslisten liegen nach dem Gesamtladen noch im Speicher jeder Instanz",
  );
});

test("der Start und das Nachladen eines neuen Kunden lesen weder usage noch usage_event noch platform_tts_usage", async () => {
  const { db, store, protokoll } = await bestandMitVerbrauch();
  await store.init();
  assert.deepEqual(verbrauchsAbfragen(protokoll), [], "init() fragt Verbrauchstabellen ab");

  await db.query(MANDANT_SETZEN, [NEUER_KUNDE]);
  await db.query(KUNDE_ANLEGEN, [NEUER_KUNDE]);
  await db.query(BESTAND_ANLEGEN, [NEUER_KUNDE, GESPEICHERTE_TOKENS]);
  protokoll.length = 0;
  assert.equal(await store.ensureTenant(NEUER_KUNDE), true, "der neue Kunde wird gefunden");
  assert.deepEqual(verbrauchsAbfragen(protokoll), [], "ensureTenant fragt Verbrauchstabellen ab");
});

test("ein save() schreibt keinen Verbrauch zurueck, auch wenn im Speicher eine abweichende Zahl steht", async () => {
  const { db, store, protokoll } = await bestandMitVerbrauch();
  await store.init();
  const zustand = store.load();
  zustand.usage = { [KUNDE]: { ...zustand.usage?.[KUNDE], inputTokens: VERFAELSCHTE_TOKENS } };
  protokoll.length = 0;

  await store.save();

  assert.deepEqual(verbrauchsAbfragen(protokoll), [], "save() fasst die Verbrauchstabellen an");
  await db.query(MANDANT_SETZEN, [KUNDE]);
  const [zeile] = (await db.query(TOKENS_LESEN, [KUNDE])).rows;
  assert.equal(zeile.input_tokens, GESPEICHERTE_TOKENS, "save() hat den Verbrauch des Kunden ueberschrieben");
  assert.equal(Number((await store.usageOf(KUNDE)).inputTokens), GESPEICHERTE_TOKENS, "usageOf liest den Verbrauch aus der Datenbank");
});

test("die Fassade bietet kein Auffrischen des Verbrauchs mehr an, weil es keine Kopie mehr gibt", () => {
  assert.deepEqual(AUFFRISCHEN.filter((name) => name in fassade), [], "Fassade src/store.js");
});
