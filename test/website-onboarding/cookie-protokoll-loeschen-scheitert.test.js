import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { UHR_STEHT_AB_DEM_START } from "../gemeinsam/uhr-steht-ab-dem-start.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const LAUF = "cookie-protokoll";
const MINUTE_MS = 60_000;
const EIN_TAG_SECHZEHN_MINUTEN_MS = 86_400_000 + 16 * MINUTE_MS;
const ALTE_ENTSCHEIDUNG = {
  text: `INSERT INTO cookie_consent_log (at, consent_id, version, statistics, marketing, site)
    VALUES (now() - interval '1096 days', '3f2b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f', 1, false, false, 'sundartha.com')`,
  werte: [],
};

test("Lässt sich das Cookie-Protokoll nicht aufräumen, steht der Fehler mit [cookie-consent] im Log, und /healthz zählt den Lauf 24 h 16 min nach dem Serverstart als überfällig, bis er Erfolg hat", ZEITGRENZE, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS, ...UHR_STEHT_AB_DEM_START },
    vorStart: [ALTE_ENTSCHEIDUNG],
  });
  t.after(() => srv.stop());
  const ueberfaellige = async () => (await (await abrufMitFrist(`${srv.localUrl}/healthz`)).json()).zeitplaeneUeberfaellig;
  await srv.hintergrund.anhalten();
  await srv.uhr.vorstellen(EIN_TAG_SECHZEHN_MINUTEN_MS);
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "cookie_consent_log", bei: "DELETE" });

  await assert.rejects(srv.hintergrund.starte(LAUF), { message: stoerung.meldung }, "der Lauf gilt als gescheitert");
  const nachDemFehlschlag = await ueberfaellige();
  await srv.warteBis(t, () => srv.stdout.includes(`[cookie-consent] ${stoerung.meldung}\n`));

  await stoerung.beheben();
  await srv.hintergrund.starte(LAUF);
  await srv.uhr.vorstellen(MINUTE_MS + 1);
  assert.equal(await ueberfaellige(), nachDemFehlschlag - 1, "nach dem Erfolg ist genau das Aufräumen des Cookie-Protokolls nicht mehr überfällig");
});
