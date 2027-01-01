import assert from "node:assert/strict";
import { test } from "node:test";

import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { aufbau, HTTP_FORBIDDEN, HTTP_OK, HTTP_TOO_MANY, mitServer, rufe, ZIEL } from "../helpers/ausgehende-sperren.js";

const ZEITGRENZE_MS = 120_000;
const BESTAND = "bestand";
const NEU = "neu";
const NUMMER_VON_NEU = "+4930111222377";
const ZWEITES_ZIEL = "+4915112345679";
const TARIF = kontingentSaat();
const UMGEBUNG = { FAKE_ORIGINATE: "false", ...vorspannMandantenUmgebung([`t-${BESTAND}`, `t-${NEU}`]) };

const mitInstanzB = (lauf) => mitServer({ env: UMGEBUNG, seed: aufbau([{ name: BESTAND, tenant: TARIF }]) }, lauf);
const gewaehlt = (srv) => srv.vorspannAttrappe.waehlaufrufe.map(({ from, to }) => ({ from, to }));

const nummerAufA = (srv, name, { id, e164 }) =>
  srv.sql(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
     VALUES ($1, $2, $3, 'telnyx', 'active', 'phnum_' || $1)`,
    [id, `t-${name}`, e164],
  );

async function kundeEntstehtAufA(srv, name, e164) {
  await srv.sql(
    `INSERT INTO tenant (id, status, idp_subject, owner_name, first_name, kyc_level, country, stripe_plan_slug, stripe_current_period_start)
     VALUES ($1, 'active', $2, 'Kunde Neu', 'Kunde', 'card', 'DE', $3, $4)`,
    [`t-${name}`, `sub-${name}`, TARIF.stripePlanSlug, TARIF.stripeCurrentPeriodStart],
  );
  await srv.sql("INSERT INTO account (sub, tenant_id, email) VALUES ($1, $2, $3)", [`sub-${name}`, `t-${name}`, `${name}@anrufstart.invalid`]);
  await srv.sql("INSERT INTO profile (tenant_id, data) VALUES ($1, $2)", [`t-${name}`, JSON.stringify({ maxCallsPerHour: null })]);
  await nummerAufA(srv, name, { id: `num-${name}`, e164 });
}

test("Anrufstart: ein Kunde, der nach dem Start von B ueber einen anderen Server entstanden ist, ruft ueber B an, und B waehlt sein Ziel mit seiner Nummer", { timeout: ZEITGRENZE_MS }, () =>
  mitInstanzB(async (srv) => {
    await kundeEntstehtAufA(srv, NEU, NUMMER_VON_NEU);

    const antwort = await rufe(srv, NEU);

    assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
    assert.deepEqual(gewaehlt(srv), [{ from: NUMMER_VON_NEU, to: ZIEL }]);
  }),
);

test("Anrufstart: setzt ein anderer Server in den Einstellungen des Kunden einen Anruf je Stunde, lehnt B den zweiten Anruf ab und waehlt nicht", { timeout: ZEITGRENZE_MS }, () =>
  mitInstanzB(async (srv) => {
    assert.equal((await rufe(srv, BESTAND)).status, HTTP_OK, "Ausgangslage: der erste Anruf startet");
    await srv.sql("UPDATE profile SET data = data || $2::jsonb WHERE tenant_id = $1", [`t-${BESTAND}`, JSON.stringify({ maxCallsPerHour: 1 })]);

    const antwort = await rufe(srv, BESTAND, { to: ZWEITES_ZIEL });

    assert.equal(antwort.status, HTTP_TOO_MANY, JSON.stringify(antwort.body));
    assert.deepEqual(gewaehlt(srv).map(({ to }) => to), [ZIEL], "das zweite Ziel wird nicht gewaehlt");
  }),
);

test("Anrufstart: sperrt ein anderer Server den Kunden, lehnt B seinen naechsten Anruf mit abo ab und waehlt nicht", { timeout: ZEITGRENZE_MS }, () =>
  mitInstanzB(async (srv) => {
    assert.equal((await rufe(srv, BESTAND)).status, HTTP_OK, "Ausgangslage: der erste Anruf startet");
    await srv.sql("UPDATE tenant SET status = 'suspended', suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = $1", [`t-${BESTAND}`]);

    const antwort = await rufe(srv, BESTAND, { to: ZWEITES_ZIEL });

    assert.deepEqual({ status: antwort.status, grund: antwort.body.error }, { status: HTTP_FORBIDDEN, grund: "abo" });
    assert.deepEqual(gewaehlt(srv).map(({ to }) => to), [ZIEL], "das zweite Ziel wird nicht gewaehlt");
  }),
);
