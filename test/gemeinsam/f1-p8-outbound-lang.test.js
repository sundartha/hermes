import { after, test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "./vorspann-fahrzeug.js";

const HTTP_SERVER_ERROR = 500;
const TO = "+4915112345678";
const OWNER_FR_NUMBER = "+33123456789";
const abbrechend = await starteAbbrechendeAttrappe("sprache", [BOOTSTRAP_TENANT_ID]);
after(() => abbrechend.close());

function ownerSeed() {
  const number = {
    ...vorspannSeedNummer({ tenantId: BOOTSTRAP_TENANT_ID, nummer: OWNER_FR_NUMBER, id: "num_owner" }),
    country: "FR",
  };
  return {
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      numbers: [number],
    }),
  };
}

function placeCall(srv) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
}

const ENV_VORSPANN = { ...abbrechend.env, ALLOWED_NUMBERS: TO };
const outboundCall = async (srv) => (await srv.leseSpeicher()).calls.find((call) => call.direction === "outbound" && call.to === TO);

test("Nummer-Sprache zaehlt nicht (FR-Nummer -> call.language=en)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: ENV_VORSPANN, ...ownerSeed() });
  try {
    assert.equal((await placeCall(srv)).status, HTTP_SERVER_ERROR, "Gates passiert -> Offline-Originate (500)");
    assert.equal((await outboundCall(srv)).language, "en", "ohne language startet der Anruf auf en, die Nummer-Sprache (FR) zaehlt nicht");
  } finally {
    await srv.stop();
  }
});

test("Alte Sprachwerte an Einstellung und Nummer zaehlen nicht (FR-Nummer + de -> call.language=en)", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: ENV_VORSPANN,
    ...ownerSeed(),
  });
  try {
    assert.equal((await placeCall(srv)).status, HTTP_SERVER_ERROR);
    assert.equal(
      (await outboundCall(srv)).language,
      "en",
      "ohne language startet der Anruf auf en, weder Owner-Einstellung (de) noch FR-Nummer zaehlen",
    );
  } finally {
    await srv.stop();
  }
});

test("Letzte Praezedenz-Stufe: Nummer ohne language -> call.language = en", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: ENV_VORSPANN, ...ownerSeed() });
  try {
    assert.equal((await placeCall(srv)).status, HTTP_SERVER_ERROR);
    assert.equal(
      (await outboundCall(srv)).language,
      "en",
      "ohne language startet der Anruf auf en, auch ohne Nummer-Sprache",
    );
  } finally {
    await srv.stop();
  }
});
