import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { probeAuthStarten } from "../../tools/deploy-weg/staging.mjs";
import { geprobteAdressen, hermesAntwortetWieErwartet, OPENAI_ADRESSE } from "../helpers/hermes-fuer-auth-probe.js";

const COMMIT = "c".repeat(40);
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });

async function abweichungenImProtokoll(t, hermes) {
  const url = await hermesAntwortetWieErwartet(t, { commit: COMMIT, ...hermes });
  const zeilen = [];
  await probeAuthStarten({ url, commit: COMMIT, ausgabe: ausgabeAnlegen((zeile) => zeilen.push(zeile)) });
  return zeilen.filter((zeile) => zeile.startsWith("Probe: Abweichung: "));
}

test("Antwortet auf Staging nur die OpenAI-Adresse falsch, nennt das Protokoll sie mit erwartetem und tatsächlichem Status", ZEITGRENZE, async (t) => {
  assert.deepEqual(await abweichungenImProtokoll(t, { abweichend: { [OPENAI_ADRESSE]: 200 } }), [
    "Probe: Abweichung: GET /.well-known/openai-apps-challenge erwartet 404, ist 200, ABWEICHUNG",
  ]);
});

test("Antwortet der Server überall mit 503, nennt das Protokoll jede abweichende Adresse und nicht nur die letzten 20", ZEITGRENZE, async (t) => {
  const gestoert = geprobteAdressen().filter(
    ({ adresse }) => !["GET /healthz", "GET /api/minutenverbrauch"].includes(adresse),
  );
  const abweichend = Object.fromEntries(gestoert.map(({ adresse }) => [adresse, 503]));
  assert.deepEqual(
    await abweichungenImProtokoll(t, { abweichend }),
    gestoert.map(({ adresse, erwartet }) => `Probe: Abweichung: ${adresse} erwartet ${erwartet}, ist 503, ABWEICHUNG`),
  );
});

test("Stimmt der Status und kommt trotzdem eine Basic-Challenge mit, nennt das Protokoll sie als Grund", ZEITGRENZE, async (t) => {
  const kopfzeilen = { "GET /api/portal/state": { "www-authenticate": 'Basic realm="hermes"' } };
  assert.deepEqual(await abweichungenImProtokoll(t, { kopfzeilen }), [
    "Probe: Abweichung: GET /api/portal/state erwartet 401, ist 401, ABWEICHUNG (Basic-Challenge vorhanden - das Gate lebt noch)",
  ]);
});
