import assert from "node:assert/strict";
import { test } from "node:test";

import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { NUTZER_AENDERN } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { aufbau, berichtige, bisAngehalten } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { kaufCookie, meldetAn, zurueckkehren } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 240_000 };
const NEU_VON_A = "richtig.a@kunde.de";
const NEU_VON_B = "richtig.b@kunde.de";

const sitzungNachKauf = async (instanz, kauf) => meldetAn(await zurueckkehren(instanz.localUrl, kauf, [kaufCookie(kauf, WEB_SITZUNGS_GEHEIMNIS)]));
const ergebnis = ({ status, body }) => ({ status, koerper: JSON.parse(body) });

test("Hängt WorkOS bei der Berichtigung eines Käufers, berichtigt ein anderer Käufer an der anderen Instanz trotzdem sofort", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t, { MULTI_TENANT: "true", SELF_SERVICE_ENABLED: "true" });
  if (!welt) return;
  const { a, b, anbieter, kauf } = welt;
  const zweiterKauf = anbieter.stripe.kaufAnlegen({ kunde: "cus_zwei_instanzen_zwei", preis: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID, email: "zweiter.kaeufer@kunde.de" });
  const sitzungA = await sitzungNachKauf(a, kauf);
  const sitzungB = await sitzungNachKauf(b, zweiterKauf);
  const halt = anbieter.anhalten(NUTZER_AENDERN);

  const berichtigungA = berichtige(a, sitzungA, NEU_VON_A);
  await bisAngehalten(halt, berichtigungA);
  const antwortB = ergebnis(await berichtige(b, sitzungB, NEU_VON_B));
  halt.weiter();

  assert.deepEqual(antwortB, { status: 200, koerper: { email: NEU_VON_B } }, `der zweite Käufer wartet nicht auf den ersten\n${b.stdout}`);
  assert.deepEqual(ergebnis(await berichtigungA), { status: 200, koerper: { email: NEU_VON_A } }, a.stdout);
});
