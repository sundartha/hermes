import assert from "node:assert/strict";
import { test } from "node:test";

import { inboundPfadEntscheidung } from "../../src/elevenlabs/inbound-path-decision.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/routes/webhooks-elevenlabs-init.ts";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  postTelnyxIncoming,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const ZUGANG_MIN = 32;

const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $2 WHERE e164 = $1 RETURNING id";

async function starteMitNummernsprache(optionen, { nummer, sprache }) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    const { rows } = await gesaet.sql(NUMMERNSPRACHE_SQL, [nummer, sprache]);
    assert.equal(rows.length, 1, `Nummer ${nummer} traegt die Sprache ${sprache}`);
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

async function mitServer(optionen, lauf) {
  const srv = await starteMitNummernsprache(optionen, { nummer: TELNYX_TEST_TENANT_NUMBER, sprache: "de" });
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const seed = () => seedWithTelnyxNumber();

const SCHALTER_ENV = Object.freeze({
  ELEVENLABS_INBOUND_SCOPE: "registrierte_dids",
  ELEVENLABS_INBOUND_TENANT_IDS: "t_x",
});

const UEBERGABE_FAELLE = [
  { name: "ohne Liste und ohne Schalter", env: {} },
  { name: "mit Scope registrierte_dids und fremder Liste", env: SCHALTER_ENV },
];

for (const fall of UEBERGABE_FAELLE) {
  test(`Eingehender Anruf, ${fall.name}: SIP-Uebergabe an ElevenLabs`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitServer({ env: { ...EL_INBOUND_ACCESS_BOOT_ENV, ...fall.env }, seed: seed() }, async (srv) => {
      const res = await postTelnyxIncoming(srv);
      assert.equal(res.status, HTTP_OK);
      const texml = await res.text();
      assert.match(texml, /<Dial[^>]*><Sip /);
      assert.doesNotMatch(texml, /<Hangup\/>|<Gather/);
      await srv.warteBis(t, () => /\[inbound-path\] inbound_path \{[^}]*"path":"elevenlabs"\}/.test(srv.stdout));
      assert.ok(!srv.stdout.includes('"path":"abgewiesen"'));
    });
  });
}

const ZUGANG_LUECKEN = [
  { name: "SIP-Benutzer leer", abweichung: { sipUser: "" } },
  { name: "SIP-Passwort zu kurz", abweichung: { sipPassword: "p".repeat(ZUGANG_MIN - 1) } },
  { name: "Init-Webhook-Token zu kurz", abweichung: { initWebhookToken: "t".repeat(ZUGANG_MIN - 1) } },
];

const VOLLER_ZUGANG = Object.freeze({
  sipUser: "u",
  sipPassword: "p".repeat(ZUGANG_MIN),
  initWebhookToken: "t".repeat(ZUGANG_MIN),
});

const weiche = (inbound) =>
  inboundPfadEntscheidung({ config: { voice: { elevenLabsInbound: inbound } }, tenantId: "t_ohne_liste" });

test("Weiche: vollstaendiger Zugang ohne Liste -> elevenlabs", () => {
  assert.equal(weiche(VOLLER_ZUGANG), "elevenlabs");
});

for (const luecke of ZUGANG_LUECKEN) {
  test(`Weiche: ${luecke.name} -> abgewiesen`, () => {
    assert.equal(weiche({ ...VOLLER_ZUGANG, ...luecke.abweichung }), "abgewiesen");
  });
}

test("Eingehender Anruf bei erschoepfter Kostendecke: Kostendecke-Abweisung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({ env: { ...EL_INBOUND_ACCESS_BOOT_ENV, MAX_BUDGET_EUR: "0" }, seed: seed() }, async (srv) => {
    const res = await postTelnyxIncoming(srv);
    assert.match(await res.text(), /<Hangup\/>/);
    await srv.warteBis(t, () => /\[inbound\] kostendecke to=/.test(srv.stdout));
    assert.ok(!srv.stdout.includes('"path":"elevenlabs"'));
  });
});

test("Eingehender Anruf an unbekannte Nummer bleibt nicht erreichbar", async () => {
  await mitServer({ env: { ...EL_INBOUND_ACCESS_BOOT_ENV }, seed: seed() }, async (srv) => {
    const res = await postTelnyxIncoming(srv, { to: "+4930999000111" });
    const texml = await res.text();
    assert.match(texml, /<Hangup\/>/);
    assert.doesNotMatch(texml, /<Dial/);
  });
});

const HTTP_FORBIDDEN = 403;

test("Init-Webhook ohne gueltiges Token bleibt abgelehnt, auch ohne Mandantenliste", async () => {
  await mitServer({ env: { ...EL_INBOUND_ACCESS_BOOT_ENV }, seed: seed() }, async (srv) => {
    const url = `${srv.localUrl}${ELEVENLABS_INIT_PATH}`;
    for (const kopfzeilen of [{}, { [INIT_TOKEN_HEADER]: "x".repeat(ZUGANG_MIN) }]) {
      const res = await abrufMitFrist(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...kopfzeilen },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, HTTP_FORBIDDEN);
    }
  });
});
