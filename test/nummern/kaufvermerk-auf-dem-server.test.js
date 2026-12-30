import assert from "node:assert/strict";
import { test } from "node:test";

import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { seedWithTelnyxNumber } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const KUNDE = "t_kaufvermerk";
const NEUER_KUNDE = "t_kaufvermerk_neu";
const BETREIBER_MAIL = "betreiber@kaufvermerk.invalid";
const NUMMER = "num_kaufvermerk";
const E164 = "+4930111000077";
const VERMERK_SETZEN = "UPDATE tenant SET number_provision_skip_reason = 'global_cap', number_provision_skip_at = now() WHERE id = $1";

async function sitzungFuer(srv, { tenantId, email, rolle }) {
  const sub = `sub-${tenantId}`;
  const sitzung = `sitzung-${tenantId}`;
  await srv.sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, $4)", [sub, tenantId, email, rolle]);
  await srv.sql("INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')", [sitzung, sub, tenantId]);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzung, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function mitHermes(lauf) {
  const srv = await starteHermesAufTestdatenbank({
    env: {
      MULTI_TENANT: "true",
      SELF_SERVICE_ENABLED: "true",
      SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
      WORKOS_API_BASE: "https://workos.kaufvermerk.invalid",
      ADMIN_EMAILS: BETREIBER_MAIL,
      MAX_NUMBERS: "0",
      MAX_NUMBERS_PER_TENANT: "1",
    },
    seed: seedWithTelnyxNumber(),
  });
  try {
    await srv.sql("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, 'active', 'card', 'DE')", [KUNDE]);
    await lauf(srv);
  } finally {
    await srv.stop();
  }
}

test("Steht beim Kunden noch der alte Vermerk global_cap, zeigt der Kundenbereich nur den Stand seiner Nummer", { timeout: ZEITGRENZE_MS }, () =>
  mitHermes(async (srv) => {
    const cookie = await sitzungFuer(srv, { tenantId: KUNDE, email: "kunde@kaufvermerk.invalid", rolle: "user" });
    const nummernstatus = async () => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/self-service/state`, { headers: { cookie } });
      const text = await antwort.text();
      assert.equal(antwort.status, HTTP_OK, text);
      return JSON.parse(text).agent.numberStatus;
    };
    await srv.sql(VERMERK_SETZEN, [KUNDE]);

    const gesehen = { ohneNummer: await nummernstatus() };
    await srv.sql("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'provisioning', 'DE')", [NUMMER, KUNDE]);
    gesehen.inEinrichtung = await nummernstatus();
    await srv.sql("UPDATE number SET status = 'failed' WHERE id = $1", [NUMMER]);
    gesehen.gescheitert = await nummernstatus();
    await srv.sql("UPDATE number SET status = 'active', e164 = $2 WHERE id = $1", [NUMMER, E164]);
    gesehen.aktiv = await nummernstatus();

    assert.deepEqual(gesehen, { ohneNummer: "none", inEinrichtung: "provisioning", gescheitert: "failed", aktiv: "active" });
  }),
);

test("Bei der Zahl der Nummern gibt es keine Grenze ueber alle Kunden: Auch mit MAX_NUMBERS=0 bekommt ein neuer Kunde bei der Anmeldung seine Nummer", { timeout: ZEITGRENZE_MS }, () =>
  mitHermes(async (srv) => {
    const cookie = await sitzungFuer(srv, { tenantId: BOOTSTRAP_TENANT_ID, email: BETREIBER_MAIL, rolle: "admin" });

    const antwort = await abrufMitFrist(`${srv.localUrl}/api/onboard`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ tenantId: NEUER_KUNDE }),
    });

    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, text);
    const { numberId } = JSON.parse(text);
    const { rows } = await srv.sql("SELECT id, status FROM number WHERE tenant_id = $1", [NEUER_KUNDE]);
    assert.deepEqual(rows.map((zeile) => ({ ...zeile })), [{ id: numberId, status: "provisioning" }]);
  }),
);
