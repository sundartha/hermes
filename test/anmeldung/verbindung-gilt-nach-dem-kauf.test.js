import assert from "node:assert/strict";
import { test } from "node:test";

import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { assertReauthChallenge, mcpPost, readToolResult, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const KUNDIN = { sub: "user_erst_verbunden", email: "kundin@verbindung.invalid" };
const NUMMER = "+4915110000095";

async function starteMitAnmeldung(t) {
  const idp = await startIdp();
  t.after(() => idp.close());
  const srv = await starteHermesAufTestdatenbank({
    env: {
      MULTI_TENANT: "true",
      SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
      DEV_LOGIN_ENABLED: "true",
      WORKOS_API_BASE: "https://workos.verbindung.invalid",
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
    },
  });
  t.after(() => srv.stop());
  return { idp, srv };
}

async function frageNummerAb(srv, token) {
  const antwort = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("get_agent_number", { language: "en" }));
  assert.equal(antwort.status, HTTP_OK);
  return readToolResult(antwort);
}

async function meldeAufDerWebsiteAn(srv, { sub, email }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/auth/dev-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sub, email }),
    redirect: "manual",
  });
  assert.equal(antwort.status, HTTP_FOUND, `die Anmeldung auf der Website gelingt: ${await antwort.text()}`);
}

async function aboLaeuftMitNummer(srv, mandant) {
  const { rows } = await srv.sql(
    "UPDATE tenant SET status = 'active', abo_zustand = 'aktiv', stripe_subscription_id = 'sub_verbindung' WHERE id = $1 RETURNING id",
    [mandant],
  );
  assert.equal(rows.length, 1, "Testaufbau: die Anmeldung auf der Website hat das Konto angelegt");
  await srv.sql("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_verbindung', $1, $2, 'telnyx', 'active')", [
    mandant,
    NUMMER,
  ]);
}

test("Wer erst seinen Assistenten verbindet und danach kauft, erreicht sein Konto mit derselben Verbindung, ohne neu zu verbinden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { idp, srv } = await starteMitAnmeldung(t);
  const token = await idp.sign(KUNDIN);

  assertReauthChallenge(await frageNummerAb(srv, token));

  await meldeAufDerWebsiteAn(srv, KUNDIN);
  await aboLaeuftMitNummer(srv, tenantIdForSubject(KUNDIN.sub));

  const nachDemKauf = await frageNummerAb(srv, token);
  assert.equal(nachDemKauf.structuredContent?.number, NUMMER, `dasselbe Token nennt die eigene Nummer: ${JSON.stringify(nachDemKauf)}`);
});
