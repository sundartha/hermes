import assert from "node:assert/strict";
import { test } from "node:test";

import { macheAbrechnungsdaten } from "../../src/billing/eingang.ts";
import { leerePreisliste } from "../gemeinsam/preisliste-saat.js";
import { neueHermesDatenbank } from "../pg-helpers.js";

const ITALIEN = { von: "+14155550100", nach: "+393331234567" };
const GESTERN = Date.UTC(2026, 11, 27, 12, 0, 0);
const HEUTE = Date.UTC(2026, 11, 28, 12, 0, 0);
const EINE_SEKUNDE_SPAETER = Date.UTC(2026, 11, 28, 12, 0, 1);

async function* preisFuerItalien(mikroUsd) {
  yield { land: "IT", zielvorwahl: "39", herkunft: [], mikroUsd, genau: false };
}

test("Hat ein Server noch den alten Link geholt und ein anderer inzwischen die neue Preisliste geladen, gelten weiter die neuen Preise", async () => {
  const db = await neueHermesDatenbank();
  await leerePreisliste((text, werte) => db.query(text, werte));
  const runner = { withClient: (arbeit) => arbeit(db, () => {}) };
  const { preisliste } = macheAbrechnungsdaten({ runner, schreiber: runner });
  const alt = { link: "https://preise.test/alt.csv", preiszeilen: preisFuerItalien(250_100) };
  const neu = { link: "https://preise.test/neu.csv", preiszeilen: preisFuerItalien(260_000) };
  await preisliste.uebernimm({ ...alt, bisherGeprueftAtMs: null, geprueftAtMs: GESTERN });

  await preisliste.uebernimm({ ...neu, bisherGeprueftAtMs: GESTERN, geprueftAtMs: HEUTE });
  await preisliste.uebernimm({ ...alt, preiszeilen: preisFuerItalien(250_100), bisherGeprueftAtMs: GESTERN, geprueftAtMs: EINE_SEKUNDE_SPAETER });

  assert.equal(await preisliste.preisJeMinute(ITALIEN), 260_000);
});
