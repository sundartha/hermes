import { after, test } from "node:test";
import assert from "node:assert/strict";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { nowSeconds, seedCall, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_NOT_FOUND = 404;
const MS_JE_S = 1000;

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "im-gespraech-werkzeug-geheimnis";
const FRAGE = "Darf ich den Termin am Donnerstag zusagen?";
const KEIN_ANRUF = { error: "kein_laufender_anruf" };

const RECHTE_ENV = Object.freeze({
  MULTI_TENANT: "true",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: "1500",
  EL_CONSULT_DELIVERY_MS: "400",
  EL_CONSULT_ACK_MS: "400",
  EL_CONSULT_ANSWER_MS: "1500",
});

const KUNDEN = Object.freeze({ ABGESCHALTET: "t_abgeschaltet", EINGESCHALTET: "t_eingeschaltet", NICHT_LESBAR: "t_nicht_lesbar" });
const RECHTE_BEIM_START = Object.freeze({
  [KUNDEN.ABGESCHALTET]: { allowConsult: true },
  [KUNDEN.EINGESCHALTET]: { allowConsult: false },
  [KUNDEN.NICHT_LESBAR]: { allowConsult: true },
});
const anrufVon = (kunde) => `call_${kunde}`;
const gespraechVon = (kunde) => `conv_${kunde}`;

function seed() {
  const kunden = Object.entries(RECHTE_BEIM_START);
  return {
    ...seedState({
      tenants: kunden.map(([id]) => ({ id, status: "active", ownerName: "Kunde Beispiel", kycLevel: "card", ...kontingentSaat() })),
      profiles: Object.fromEntries(kunden.map(([id, rechte]) => [id, { ...planProfileFor("business"), ...rechte }])),
      calls: kunden.map(([tenantId]) =>
        seedCall({
          id: anrufVon(tenantId),
          tenantId,
          status: "active",
          direction: "outbound",
          maxDurationS: 600,
          answeredAt: new Date(nowSeconds() * MS_JE_S).toISOString(),
          elevenlabsConversationId: gespraechVon(tenantId),
        }),
      ),
    }),
    settings: Object.fromEntries(kunden.map(([id]) => [id, { allowSummaries: true }])),
  };
}

const instanzB = await starteHermesAufTestdatenbank({ env: RECHTE_ENV, seed: seed() });
after(() => instanzB.stop());
await instanzB.leseSpeicher();

const rechteAufA = (kunde, rechte) =>
  instanzB.sql("UPDATE profile SET data = data || $2::jsonb WHERE tenant_id = $1", [kunde, JSON.stringify(rechte)]);

const rueckfrage = (kunde) =>
  abrufMitFrist(`${instanzB.localUrl}${CONSULT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: gespraechVon(kunde), question: FRAGE }),
  });

const rueckfragenAmAnruf = async (kunde) => {
  const anruf = (await instanzB.leseSpeicher()).calls.find((call) => call.id === anrufVon(kunde));
  return Array.isArray(anruf?.consults) ? anruf.consults.length : 0;
};

async function abgelehnt(antwort, was) {
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_NOT_FOUND, `${was} muss abgelehnt werden, war ${antwort.status}: ${text}`);
  assert.deepEqual(JSON.parse(text), KEIN_ANRUF);
}

async function angenommen(antwort, was) {
  assert.ok(antwort.ok, `${was} muss angenommen werden, war ${antwort.status}: ${await antwort.clone().text()}`);
}

test("schaltet A die Rueckfrage ab, lehnt B die Rueckfrage im laufenden Gespraech ab, und beim Kunden kommt keine Frage an", { timeout: ZEITGRENZE_MS }, async () => {
  const kunde = KUNDEN.ABGESCHALTET;
  await rechteAufA(kunde, { allowConsult: false });

  await abgelehnt(await rueckfrage(kunde), "die Rueckfrage nach dem Abschalten auf A");
  assert.equal(await rueckfragenAmAnruf(kunde), 0, "B hat die Frage trotz abgeschaltetem Recht an den Kunden weitergereicht");
});

test("schaltet A die Rueckfrage ein, nimmt B die Rueckfrage im laufenden Gespraech an", { timeout: ZEITGRENZE_MS }, async () => {
  const kunde = KUNDEN.EINGESCHALTET;
  await rechteAufA(kunde, { allowConsult: true });

  await angenommen(await rueckfrage(kunde), "die Rueckfrage nach dem Einschalten auf A");
  assert.equal(await rueckfragenAmAnruf(kunde), 1);
});

test("ist der Kunde nicht lesbar, lehnt B die Rueckfrage im laufenden Gespraech ab, obwohl seine Kopie sie erlaubt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const kunde = KUNDEN.NICHT_LESBAR;
  const stoerung = await stoereDatenbank(t, instanzB.sql, { tabelle: "settings", bei: "lesen", wenn: `gelesen.tenant_id = '${kunde}'` });

  await abgelehnt(await rueckfrage(kunde), "die Rueckfrage bei nicht lesbarem Kunden");
  await stoerung.beheben();

  assert.equal(await rueckfragenAmAnruf(kunde), 0, "bei nicht lesbarem Kunden darf keine Frage beim Kunden ankommen");
});
