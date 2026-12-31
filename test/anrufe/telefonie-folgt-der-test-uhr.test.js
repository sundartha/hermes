import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAblehnendeAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { TELNYX_MESSZEILE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { config } from "../../src/config.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { numberProvisioning } from "../../src/telephony/registry.ts";

const HTTP_BAD_REQUEST = 400;
const HTTP_GATE_PASSIERT = 502;
const HTTP_TOO_MANY = 429;
const MS_PRO_SEKUNDE = 1000;
const MS_PRO_MINUTE = 60 * MS_PRO_SEKUNDE;
const FRIST = { timeout: 120_000 };

const ZIEL = "+491729999001";
const ZIEL_DECKEL = 1;
const ZIEL_FENSTER_MS = 2 * 60 * MS_PRO_MINUTE;
const KNAPP_VOR_FENSTERENDE_MS = ZIEL_FENSTER_MS - MS_PRO_MINUTE;
const UEBER_DAS_FENSTERENDE_MS = 2 * MS_PRO_MINUTE;

const mitMandant = () => seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", firstName: "Jonas", ownerName: "Jonas Beispiel" }] });

async function mitAnrufServer(pruefe) {
  const abgelehnt = await starteAblehnendeAttrappe(HTTP_BAD_REQUEST, "zielsperre", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufTestdatenbank({
    seed: mitMandant(),
    env: {
      ...abgelehnt.env,
      ALLOWED_COUNTRY_CODES: "+49",
      PER_TARGET_CALL_CAP: String(ZIEL_DECKEL),
      PER_TARGET_WINDOW_MS: String(ZIEL_FENSTER_MS),
    },
  });
  try {
    await pruefe(srv);
  } finally {
    await srv.stop();
    await abgelehnt.close();
  }
}

let auftrag = 0;
const rufeZielAn = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: `Auftrag ${++auftrag}`, opening_sentence: `Es geht um Folgendes: Auftrag ${auftrag}.` }),
  });

async function zielGesperrt(srv, meldung) {
  const antwort = await rufeZielAn(srv);
  assert.equal(antwort.status, HTTP_TOO_MANY, meldung);
  assert.equal((await antwort.json()).reason, "ziel_limit");
}

test("telefonie-folgt-der-test-uhr: die Ziel-Sperre greift innerhalb des Zeitfensters der Test-Uhr und endet erst, wenn die Test-Uhr das Fenster verlassen hat", FRIST, async () => {
  await mitAnrufServer(async (srv) => {
    await uhrAnhalten(srv);
    assert.equal((await rufeZielAn(srv)).status, HTTP_GATE_PASSIERT);
    await zielGesperrt(srv, "ein Ziel, das im Zeitfenster schon angerufen wurde, ist gesperrt");
    await uhrVorstellen(srv, KNAPP_VOR_FENSTERENDE_MS);
    await zielGesperrt(srv, "eine Minute vor dem Ende des Zeitfensters der Test-Uhr greift die Ziel-Sperre noch");
    await uhrVorstellen(srv, UEBER_DAS_FENSTERENDE_MS);
    assert.equal(
      (await rufeZielAn(srv)).status,
      HTTP_GATE_PASSIERT,
      "die Ziel-Sperre liest die Zeit aus der Zeitquelle: eine Minute nach dem Ende des Zeitfensters der Test-Uhr " +
        "zaehlt der fruehere Anruf nicht mehr, und der Anruf kommt durch die Gates",
    );
  });
});

const ABFRAGEABSTAND_NUMMER_MS = 1000;
const NUMMER = "+12025550101";
const NUMMER_ID = "num_test_uhr";
const IN_PROZESS = { timeout: 30_000 };

function mitTelnyxKonfig(t) {
  const vorher = { ...config.telephony };
  Object.assign(config.telephony, { telnyxApiKey: TELNYX_MESSZEILE_SCHLUESSEL, telnyxApiBase: "https://telnyx.test" });
  t.after(() => Object.assign(config.telephony, vorher));
}

const allesLaufendeAbwarten = () => new Promise((weiter) => setImmediate(weiter));

test("Ist eine gekaufte Nummer bei Telnyx noch nicht auffindbar, fragt Hermes nach genau einer Sekunde wieder und findet sie", IN_PROZESS, async (t) => {
  mitTelnyxKonfig(t);
  steuereTestUhr({ art: "anhalten" });
  let nachgeschlagen = 0;
  t.mock.method(globalThis, "fetch", async (adresse, { method = "GET" } = {}) => {
    if (method === "POST") return Response.json({ data: { phone_numbers: [{ phone_number: NUMMER }] } });
    assert.ok(String(adresse).includes("/v2/phone_numbers?"), `unerwarteter Abruf ${adresse}`);
    nachgeschlagen += 1;
    return Response.json({ data: nachgeschlagen === 1 ? [] : [{ id: NUMMER_ID, phone_number: NUMMER }] });
  });

  const kauf = numberProvisioning().orderNumber({ e164: NUMMER, customerReference: "hermes-num_test_uhr" });
  t.after(() => steuereTestUhr({ art: "vorstellen", ms: 2 * ABFRAGEABSTAND_NUMMER_MS }));
  await allesLaufendeAbwarten();
  steuereTestUhr({ art: "vorstellen", ms: ABFRAGEABSTAND_NUMMER_MS - 1 });
  await allesLaufendeAbwarten();
  assert.equal(nachgeschlagen, 1, "nach 999 ms hat Hermes erst einmal nachgeschlagen");
  steuereTestUhr({ art: "vorstellen", ms: 1 });
  await allesLaufendeAbwarten();
  assert.equal(nachgeschlagen, 2, "nach 1000 ms schlägt Hermes zum zweiten Mal nach");
  assert.deepEqual(await kauf, { e164: NUMMER, providerNumberId: NUMMER_ID });
});
