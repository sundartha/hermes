import assert from "node:assert/strict";
import { test } from "node:test";

import { halteDatenbankAn, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { kundeSieht } from "./elevenlabs-meldung-senden.js";
import { EIGENE_NUMMER, starteHermes } from "./elevenlabs-waehlt-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997467";
const NIEMAND = { elevenLabs: 0, telnyx: 0 };
const GESCHEITERT = { status: "failed", grund: "not-placed:nummer_nicht_lesbar" };

const SUCHE_NACH_DER_ABSENDERNUMMER = {
  tabelle: "number",
  bei: "lesen",
  wenn: `gelesen.e164 = '${EIGENE_NUMMER}' AND EXISTS (SELECT FROM call WHERE to_e164 = '${ZIEL}' AND status = 'active')`,
};

const ALLE_LEITUNGEN_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || n, 'elevenlabs', 't_voll_' || n, now() + interval '1 hour' FROM generate_series(1, 4) AS n`;
const ALLE_LEITUNGEN_FREIGEBEN_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'voll_%'";

const beauftragt = (anbieter) => ({ elevenLabs: anbieter.elevenLabsAuftraege().length, telnyx: anbieter.telnyxWahlen().length });

async function ausgangDesAnrufs(srv, callId) {
  const { status, grund } = await kundeSieht(srv, callId);
  return { status, grund };
}

async function pruefeNichtGestartet({ srv, anbieter }, { status, koerper }) {
  assert.deepEqual(
    { status, fehler: koerper.error, grund: koerper.grund },
    { status: 409, fehler: "call_aborted_before_dial", grund: "nummer_nicht_lesbar" },
  );
  assert.deepEqual(await ausgangDesAnrufs(srv, koerper.callId), GESCHEITERT);
  assert.deepEqual(beauftragt(anbieter), NIEMAND);
}

test("Scheitert die Suche nach der Absendernummer an der Datenbank, startet der Anruf nicht, und der Kunde erfährt nummer_nicht_lesbar als Grund", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, {});
  const { beheben } = await stoereDatenbank(t, hermes.srv.sql, SUCHE_NACH_DER_ABSENDERNUMMER);

  const antwort = await starteAnruf(hermes.srv, ZIEL);
  await beheben();

  await pruefeNichtGestartet(hermes, antwort);
});

test("Antwortet die Datenbank 1,5 Sekunden lang nicht auf die Suche nach der Absendernummer, startet der Anruf nicht, und der Kunde erfährt nummer_nicht_lesbar als Grund", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, {});
  const { srv } = hermes;
  await srv.uhr.anhalten();
  const suche = await halteDatenbankAn(t, srv, SUCHE_NACH_DER_ABSENDERNUMMER);

  const anruf = starteAnruf(srv, ZIEL);
  await suche.erreicht(t);
  await srv.uhr.vorstellen(1_500);
  await suche.beheben();

  await pruefeNichtGestartet(hermes, await anruf);
});

test("Ist die Absendernummer nicht lesbar, wenn für einen wartenden Anruf eine Leitung frei wird, endet er mit nummer_nicht_lesbar, und niemand wird angerufen", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, {});
  await srv.sql(ALLE_LEITUNGEN_BELEGEN_SQL);
  const { status, koerper } = await starteAnruf(srv, ZIEL);
  assert.equal(status, 200, "Vorbedingung: der Anruf ist angenommen und wartet auf eine Leitung");
  assert.deepEqual(beauftragt(anbieter), NIEMAND, "Vorbedingung: der wartende Anruf ist noch nicht gewählt");
  const { beheben } = await stoereDatenbank(t, srv.sql, SUCHE_NACH_DER_ABSENDERNUMMER);

  await srv.sql(ALLE_LEITUNGEN_FREIGEBEN_SQL);
  await srv.warteBis(t, async () => (await srv.sql("SELECT FROM call WHERE id = $1 AND status <> 'active'", [koerper.callId])).rows.length === 1);
  await beheben();

  assert.deepEqual(await ausgangDesAnrufs(srv, koerper.callId), GESCHEITERT);
  assert.deepEqual(beauftragt(anbieter), NIEMAND);
});
