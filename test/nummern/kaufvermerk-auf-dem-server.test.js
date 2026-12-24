import assert from "node:assert/strict";
import { test } from "node:test";

import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { seedWithTelnyxNumber } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_TOO_MANY_REQUESTS = 429;
const KUNDE = "t_kaufvermerk";
const ANDERER_KUNDE = "t_kaufvermerk_anderer";
const BETREIBER_MAIL = "betreiber@kaufvermerk.invalid";
const VERMERK_LESEN = "SELECT number_provision_skip_reason AS grund, number_provision_skip_at IS NOT NULL AS mit_zeitpunkt FROM tenant WHERE id = $1";
const VERMERK_SETZEN = "UPDATE tenant SET number_provision_skip_reason = $2, number_provision_skip_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END WHERE id = $1";
const LETZTE_FREIE_NUMMER_BELEGEN = "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_anderer', $1, '+4930555000777', 'telnyx', 'active')";
const NUMMER_FREIGEBEN = "UPDATE number SET status = 'released', e164 = NULL WHERE tenant_id = $1";

async function sitzungFuer(srv, { tenantId, email, rolle }) {
  const sub = `sub-${tenantId}`;
  const sitzung = `sitzung-${tenantId}`;
  await srv.sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, $4)", [sub, tenantId, email, rolle]);
  await srv.sql("INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')", [sitzung, sub, tenantId]);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzung, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function mitHermes(lauf) {
  const srv = await starteHermesAufPglite({
    env: {
      MULTI_TENANT: "true",
      SELF_SERVICE_ENABLED: "true",
      SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
      WORKOS_API_BASE: "https://workos.kaufvermerk.invalid",
      ADMIN_EMAILS: BETREIBER_MAIL,
      MAX_NUMBERS: "2",
      MAX_NUMBERS_PER_TENANT: "1",
    },
    seed: seedWithTelnyxNumber(),
  });
  try {
    await srv.sql("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, 'active', 'card', 'DE'), ($2, 'active', 'card', 'DE')", [KUNDE, ANDERER_KUNDE]);
    await lauf(srv);
  } finally {
    await srv.stop();
  }
}

test("Nummernstatus: traegt ein anderer Server nach dem Start von B die erreichte Plattformgrenze beim Kunden ein, zeigt das Portal auf B blocked, und nach dem Loeschen wieder none", { timeout: ZEITGRENZE_MS }, () =>
  mitHermes(async (srv) => {
    const cookie = await sitzungFuer(srv, { tenantId: KUNDE, email: "kunde@kaufvermerk.invalid", rolle: "user" });
    const nummernstatus = async () => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/self-service/state`, { headers: { cookie } });
      const text = await antwort.text();
      assert.equal(antwort.status, HTTP_OK, text);
      return JSON.parse(text).agent.numberStatus;
    };
    assert.equal(await nummernstatus(), "none", "Ausgangslage: ohne Vermerk");

    await srv.sql(VERMERK_SETZEN, [KUNDE, "global_cap"]);
    assert.equal(await nummernstatus(), "blocked");

    await srv.sql(VERMERK_SETZEN, [KUNDE, null]);
    assert.equal(await nummernstatus(), "none");
  }),
);

test("Kaufvermerk: scheitert der Nummernkauf an der Plattformgrenze, steht der Grund mit Zeitpunkt in der Datenbank, und der naechste gelungene Kauf loescht ihn", { timeout: ZEITGRENZE_MS }, () =>
  mitHermes(async (srv) => {
    const cookie = await sitzungFuer(srv, { tenantId: BOOTSTRAP_TENANT_ID, email: BETREIBER_MAIL, rolle: "admin" });
    const kaufAnstossen = async () => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/onboard/retry`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ tenantId: KUNDE }),
      });
      return { status: antwort.status, ...(await antwort.json()) };
    };
    const vermerk = async () => {
      await srv.leseSpeicher();
      return { ...(await srv.sql(VERMERK_LESEN, [KUNDE])).rows[0] };
    };

    await srv.sql(LETZTE_FREIE_NUMMER_BELEGEN, [ANDERER_KUNDE]);
    assert.deepEqual(await kaufAnstossen(), { status: HTTP_TOO_MANY_REQUESTS, error: "global_cap" });
    assert.deepEqual(await vermerk(), { grund: "global_cap", mit_zeitpunkt: true });

    await srv.sql(NUMMER_FREIGEBEN, [ANDERER_KUNDE]);
    const gelungen = await kaufAnstossen();
    assert.equal(gelungen.status, HTTP_OK, JSON.stringify(gelungen));
    assert.deepEqual(await vermerk(), { grund: null, mit_zeitpunkt: false });
  }),
);
