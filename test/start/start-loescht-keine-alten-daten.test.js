import assert from "node:assert/strict";
import { test } from "node:test";

import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { UHR_STEHT_AB_DEM_START } from "../gemeinsam/uhr-steht-ab-dem-start.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });

const ALTE_UND_FRISCHE_DATEN = [
  "INSERT INTO tenant (id, status) VALUES ('t_altdaten', 'active')",
  "INSERT INTO account (sub, email, tenant_id) VALUES ('sub-altdaten', 'altdaten@kunde.example', 't_altdaten')",
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at)
    SELECT name, 't_altdaten', 'tok_' || name, 'inbound', 'completed', (now() - alter_)::text, (now() - alter_)::text
    FROM (VALUES ('alt', interval '31 days'), ('frisch', interval '29 days')) AS zeile (name, alter_)`,
  `INSERT INTO session (id, sub, tenant_id, expires_at)
    VALUES ('alt', 'sub-altdaten', 't_altdaten', now() - interval '31 days'), ('frisch', 'sub-altdaten', 't_altdaten', now() - interval '29 days')`,
  `INSERT INTO webhook_zustellung (anker, kennung, angenommen_um)
    VALUES ('alt', 'kennung_alt', now() - interval '6 minutes'), ('frisch', 'kennung_frisch', now())`,
  `INSERT INTO cookie_consent_log (at, consent_id, version, statistics, marketing, site)
    VALUES (now() - interval '1096 days', '3f2b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f', 1, false, false, 'alt'),
           (now() - interval '1094 days', '3f2b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f', 1, false, false, 'frisch')`,
].map((text) => ({ text, werte: [] }));

const GESPEICHERT_SQL = `SELECT
  (SELECT array_agg(id ORDER BY id) FROM call) AS anrufe,
  (SELECT array_agg(id ORDER BY id) FROM session) AS sitzungen,
  (SELECT array_agg(anker ORDER BY anker) FROM webhook_zustellung) AS webhooks,
  (SELECT array_agg(site ORDER BY site) FROM cookie_consent_log) AS cookies`;

const ALLES = ["alt", "frisch"];
const NUR_FRISCHES = ["frisch"];

test("Startet ein Server, löscht er weder alte Anrufe noch Sitzungen, Webhooks oder Cookie-Entscheidungen; das macht erst der geplante Lauf für jede Art, und Frisches bleibt", ZEITGRENZE, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { RETENTION_DAYS: "30", SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS, ...UHR_STEHT_AB_DEM_START },
    vorStart: ALTE_UND_FRISCHE_DATEN,
  });
  t.after(() => srv.stop());
  const gespeichert = async () => (await srv.sql(GESPEICHERT_SQL)).rows[0];

  await srv.hintergrund.abwarten();
  assert.deepEqual(await gespeichert(), { anrufe: ALLES, sitzungen: ALLES, webhooks: ALLES, cookies: ALLES }, "nach dem Start");

  await srv.hintergrund.starte("aufbewahrung");
  assert.deepEqual(await gespeichert(), { anrufe: NUR_FRISCHES, sitzungen: ALLES, webhooks: ALLES, cookies: ALLES }, "nach dem Lauf für Anrufe");

  await srv.hintergrund.starte("session-aufbewahrung");
  assert.deepEqual(await gespeichert(), { anrufe: NUR_FRISCHES, sitzungen: NUR_FRISCHES, webhooks: ALLES, cookies: ALLES }, "nach dem Lauf für Sitzungen");

  await srv.hintergrund.starte("webhook-zustellung");
  assert.deepEqual(await gespeichert(), { anrufe: NUR_FRISCHES, sitzungen: NUR_FRISCHES, webhooks: NUR_FRISCHES, cookies: ALLES }, "nach dem Lauf für Webhooks");

  await srv.hintergrund.starte("cookie-protokoll");
  assert.deepEqual(await gespeichert(), { anrufe: NUR_FRISCHES, sitzungen: NUR_FRISCHES, webhooks: NUR_FRISCHES, cookies: NUR_FRISCHES }, "nach dem Lauf für das Cookie-Protokoll");
});
