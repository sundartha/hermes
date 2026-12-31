import assert from "node:assert/strict";
import { test } from "node:test";

import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { halteDatenbankAn, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { kundeSieht } from "./elevenlabs-meldung-senden.js";
import { EIGENE_NUMMER, starteHermes } from "./elevenlabs-waehlt-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const NIEMAND = { elevenLabs: 0, telnyx: 0 };
const GESCHEITERT = { status: "failed", grund: "not-placed:nummer_nicht_lesbar" };

const sucheNachDerAbsendernummerFuer = (ziel) => ({
  tabelle: "number",
  bei: "lesen",
  wenn: `gelesen.e164 = '${EIGENE_NUMMER}' AND EXISTS (SELECT FROM call WHERE to_e164 = '${ziel}' AND status = 'active')`,
});

const ALLE_LEITUNGEN_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || n, 'elevenlabs', 't_voll_' || n, now() + interval '1 hour' FROM generate_series(1, 4) AS n`;
const ALLE_LEITUNGEN_FREIGEBEN_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'voll_%'";

const { srv, anbieter } = await starteHermes(dateiKontext(), {});

const beauftragt = (ziel) => ({
  elevenLabs: anbieter.elevenLabsAuftraege().filter(({ to_number: an }) => an === ziel).length,
  telnyx: anbieter.telnyxWahlen().filter(({ to }) => to === ziel).length,
});

async function ausgangDesAnrufs(callId) {
  const { status, grund } = await kundeSieht(srv, callId);
  return { status, grund };
}

async function pruefeNichtGestartet(ziel, { status, koerper }) {
  assert.deepEqual(
    { status, fehler: koerper.error, grund: koerper.grund },
    { status: 409, fehler: "call_aborted_before_dial", grund: "nummer_nicht_lesbar" },
  );
  assert.deepEqual(await ausgangDesAnrufs(koerper.callId), GESCHEITERT);
  assert.deepEqual(beauftragt(ziel), NIEMAND);
}

test("Scheitert die Suche nach der Absendernummer an der Datenbank, startet der Anruf nicht, und der Kunde erfährt nummer_nicht_lesbar als Grund", ZEITGRENZE, async (t) => {
  const ziel = "+4915112997467";
  const { beheben } = await stoereDatenbank(t, srv.sql, sucheNachDerAbsendernummerFuer(ziel));

  const antwort = await starteAnruf(srv, ziel);
  await beheben();

  await pruefeNichtGestartet(ziel, antwort);
});

test("Antwortet die Datenbank 1,5 Sekunden lang nicht auf die Suche nach der Absendernummer, startet der Anruf nicht, und der Kunde erfährt nummer_nicht_lesbar als Grund", ZEITGRENZE, async (t) => {
  const ziel = "+4915112997468";
  await srv.uhr.anhalten();
  const suche = await halteDatenbankAn(t, srv, sucheNachDerAbsendernummerFuer(ziel));

  const anruf = starteAnruf(srv, ziel);
  await suche.erreicht(t);
  await srv.uhr.vorstellen(1_500);
  await suche.beheben();

  await pruefeNichtGestartet(ziel, await anruf);
});

test("Ist die Absendernummer nicht lesbar, wenn für einen wartenden Anruf eine Leitung frei wird, endet er mit nummer_nicht_lesbar, und niemand wird angerufen", ZEITGRENZE, async (t) => {
  const ziel = "+4915112997469";
  await srv.sql(ALLE_LEITUNGEN_BELEGEN_SQL);
  const { status, koerper } = await starteAnruf(srv, ziel);
  assert.equal(status, 200, "Vorbedingung: der Anruf ist angenommen und wartet auf eine Leitung");
  assert.deepEqual(beauftragt(ziel), NIEMAND, "Vorbedingung: der wartende Anruf ist noch nicht gewählt");
  const { beheben } = await stoereDatenbank(t, srv.sql, sucheNachDerAbsendernummerFuer(ziel));

  await srv.sql(ALLE_LEITUNGEN_FREIGEBEN_SQL);
  await srv.warteBis(t, async () => (await srv.sql("SELECT FROM call WHERE id = $1 AND status <> 'active'", [koerper.callId])).rows.length === 1);
  await beheben();

  assert.deepEqual(await ausgangDesAnrufs(koerper.callId), GESCHEITERT);
  assert.deepEqual(beauftragt(ziel), NIEMAND);
});
