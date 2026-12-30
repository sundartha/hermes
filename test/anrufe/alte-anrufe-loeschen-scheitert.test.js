import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { UHR_STEHT_AB_DEM_START } from "../gemeinsam/uhr-steht-ab-dem-start.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const ALTER_ANRUF = [
  "INSERT INTO tenant (id, status) VALUES ('t_altdaten', 'active')",
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at)
    VALUES ('alt', 't_altdaten', 'tok_alt', 'inbound', 'completed', (now() - interval '31 days')::text, (now() - interval '31 days')::text)`,
].map((text) => ({ text, werte: [] }));

async function serverMitAltemAnruf(t) {
  const srv = await starteHermesAufTestdatenbank({
    env: { RETENTION_DAYS: "30", ...UHR_STEHT_AB_DEM_START },
    vorStart: ALTER_ANRUF,
  });
  t.after(() => srv.stop());
  return srv;
}

test("Lässt sich ein alter Anruf nicht löschen, gilt der geplante Lauf als gescheitert, und im Log stehen Kunde und Ursache", ZEITGRENZE, async (t) => {
  const srv = await serverMitAltemAnruf(t);
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "call", bei: "DELETE", wenn: "OLD.id = 'alt'" });

  await assert.rejects(srv.hintergrund.starte("aufbewahrung"), ({ message }) => message.includes(stoerung.meldung), "der Lauf gilt als gescheitert");
  await srv.warteBis(t, () => srv.stdout.includes(`[aufbewahrung anrufe] Kunde t_altdaten fehlgeschlagen: ${stoerung.meldung}\n`));
  await stoerung.beheben();
});

test("Lassen sich alte Anrufe nicht suchen, gilt der geplante Lauf als gescheitert, und im Log steht die Ursache", ZEITGRENZE, async (t) => {
  const srv = await serverMitAltemAnruf(t);
  const stoerung = await stoereDatenbank(t, srv.sql, sucheUeberAlleKunden("call"));

  await assert.rejects(srv.hintergrund.starte("aufbewahrung"), ({ message }) => message.includes(stoerung.meldung), "der Lauf gilt als gescheitert");
  await srv.warteBis(t, () => srv.stdout.includes(`[aufbewahrung anrufe] Suche fehlgeschlagen: ${stoerung.meldung}\n`));
  await stoerung.beheben();
});
