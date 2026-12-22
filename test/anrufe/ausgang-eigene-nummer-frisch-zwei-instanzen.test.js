import assert from "node:assert/strict";
import { test } from "node:test";

import { HTTP_OK, HTTP_FORBIDDEN, aufbau, mitServer, rufe, anrufeVon } from "../helpers/ausgehende-sperren.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const HTTP_UNAVAILABLE = 503;
const NAME = "frisch";
const MANDANT = `t-${NAME}`;
const NEUE_NUMMER = "+4930555000441";

const NUMMER_ANLEGEN_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
  VALUES ('num-frisch-neu', $1, $2, 'telnyx', 'active', 'phnum-frisch-neu')`;
const NUMMER_FREIGEBEN_SQL =
  "UPDATE number SET status = 'released', e164 = NULL, provider_agent_phone_number_id = NULL WHERE tenant_id = $1";
const NUMMER_DES_MANDANTEN_SQL = "SELECT e164 FROM number WHERE tenant_id = $1 AND status = 'active'";
const NUMMER_NICHT_LESBAR_SQL = "REVOKE SELECT ON number FROM hermes_dienst";

const mitNummer = () => aufbau([{ name: NAME, tenant: kontingentSaat() }]);
const ohneNummer = () => aufbau([{ name: NAME, nr: null, tenant: kontingentSaat() }]);

test("Kriterium 3: eine Nummer, die nach dem Start in der Datenbank aktiviert wurde, ist beim naechsten Anruf der Absender", async () => {
  await mitServer({ seed: ohneNummer() }, async (srv) => {
    await srv.sql(NUMMER_ANLEGEN_SQL, [MANDANT, NEUE_NUMMER]);

    const antwort = await rufe(srv, NAME);

    assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
    const anrufe = await anrufeVon(srv, NAME);
    assert.equal(anrufe.length, 1);
    assert.equal(anrufe[0].from, NEUE_NUMMER, "der Anruf geht mit der Nummer aus der Datenbank raus");
  });
});

test("Kriterium 3: ist die Nummer nach dem Start in der Datenbank freigegeben, lehnt der Dienst mit 403 keine_tenant_nummer ab und waehlt nicht", async () => {
  await mitServer({ seed: mitNummer() }, async (srv) => {
    const { rows } = await srv.sql(NUMMER_DES_MANDANTEN_SQL, [MANDANT]);
    assert.equal(rows.length, 1, "Ausgangslage: der Mandant hat beim Start eine aktive Nummer");
    await srv.sql(NUMMER_FREIGEBEN_SQL, [MANDANT]);

    const antwort = await rufe(srv, NAME);

    assert.equal(antwort.status, HTTP_FORBIDDEN, JSON.stringify(antwort.body));
    assert.equal(antwort.body.reason, "keine_tenant_nummer");
    assert.deepEqual(await anrufeVon(srv, NAME), [], "kein Anruf angelegt");
  });
});

test("Kriterium 3: ist die eigene Nummer nicht lesbar, antwortet der Dienst mit 503 gate_error und waehlt nicht", async () => {
  await mitServer({ seed: mitNummer() }, async (srv) => {
    await srv.sql(NUMMER_NICHT_LESBAR_SQL);

    const antwort = await rufe(srv, NAME);

    assert.equal(antwort.status, HTTP_UNAVAILABLE, JSON.stringify(antwort.body));
    assert.equal(antwort.body.reason ?? antwort.body.error, "gate_error");
    assert.deepEqual(await anrufeVon(srv, NAME), [], "kein Anruf angelegt");
  });
});
