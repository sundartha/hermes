import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { gespraechKommtAn } from "./elevenlabs-meldung-senden.js";
import { FERTIG, ZUSAMMENFASSUNG } from "./gespraech-nach-auflegen.js";
import { MINUTE_MS } from "./transkript-lauf-hilfen.js";
import { aufgelegt, ergebnisVon, starteWelt } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const LOESCHEN_FAELLIG_NACH_MS = 3 * MINUTE_MS;
const BETRAG_SQL = "SELECT (SELECT elevenlabs_mikro_usd::float8 FROM anruf_kosten_gesamt WHERE call_id = $1) AS betrag";

const TELEFONAT = { direction: "outbound", call_id: "sip_unerwartet" };
const mitMetadaten = (aendere) => (callId) => {
  const { status, rumpf } = FERTIG(callId);
  return { status, rumpf: { ...rumpf, metadata: aendere(rumpf.metadata) } };
};
const mitFeld = (name, wert) => mitMetadaten((metadaten) => ({ ...metadaten, [name]: wert }));
const gescheitertMit = (error) => mitMetadaten((metadaten) => ({ ...metadaten, call_duration_secs: null, error }));

const ERGEBNIS_UND_BETRAG = { kommtNoch: false, zusammenfassung: ZUSAMMENFASSUNG, betrag: 120_000, geloescht: 1 };
const ERGEBNIS_OHNE_BETRAG = { kommtNoch: false, zusammenfassung: ZUSAMMENFASSUNG, betrag: null, geloescht: 0 };

let welt;

before(async () => {
  welt = await starteWelt({ env: { ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS } });
  await welt.srv.hintergrund.anhalten();
}, START);

after(() => welt?.stop());

async function kundeUndAnbieter(callId) {
  const { result_pending: kommtNoch, result_summary: zusammenfassung } = await ergebnisVon(welt, callId);
  const { rows: [{ betrag }] } = await welt.srv.sql(BETRAG_SQL, [callId]);
  await welt.vergehen(LOESCHEN_FAELLIG_NACH_MS);
  await welt.srv.hintergrund.starte("anrufkosten");
  await welt.srv.hintergrund.abwarten();
  return { kommtNoch, zusammenfassung, betrag, geloescht: welt.anbieter.geloescht(callId) };
}

for (const { fall, id, antwort, erwartet } of [
  { fall: "phone_call ist ein Text", id: "call_telefonat_text", antwort: mitFeld("phone_call", "sip"), erwartet: ERGEBNIS_UND_BETRAG },
  { fall: "phone_call ist eine Liste", id: "call_telefonat_liste", antwort: mitFeld("phone_call", ["sip"]), erwartet: ERGEBNIS_UND_BETRAG },
  { fall: "phone_call.call_id ist eine Zahl", id: "call_kennung_zahl", antwort: mitFeld("phone_call", { ...TELEFONAT, call_id: 5 }), erwartet: ERGEBNIS_UND_BETRAG },
  { fall: "phone_call.agent_number ist eine Zahl", id: "call_nummer_zahl", antwort: mitFeld("phone_call", { ...TELEFONAT, agent_number: 4930123456 }), erwartet: ERGEBNIS_UND_BETRAG },
  { fall: "phone_call.agent_number ist ein Objekt", id: "call_nummer_objekt", antwort: mitFeld("phone_call", { ...TELEFONAT, agent_number: { e164: "+4930123456" } }), erwartet: ERGEBNIS_UND_BETRAG },
  { fall: "phone_call.phone_number_id ist eine Zahl", id: "call_registrierung_zahl", antwort: mitFeld("phone_call", { ...TELEFONAT, call_sid: "otb_unerwartet", phone_number_id: 5 }), erwartet: ERGEBNIS_UND_BETRAG },
  { fall: "error ist ein Text", id: "call_fehler_text", antwort: gescheitertMit("abgebrochen"), erwartet: ERGEBNIS_UND_BETRAG },
  { fall: "error.code ist ein Objekt", id: "call_fehlercode_objekt", antwort: gescheitertMit({ code: { sip: 486 }, reason: "abgebrochen" }), erwartet: ERGEBNIS_UND_BETRAG },
  { fall: "metadata ist ein Text", id: "call_metadaten_text", antwort: mitMetadaten(() => "unbekannt"), erwartet: ERGEBNIS_OHNE_BETRAG },
  { fall: "metadata ist eine Liste", id: "call_metadaten_liste", antwort: mitMetadaten(() => ["unbekannt"]), erwartet: ERGEBNIS_OHNE_BETRAG },
])
  test(`Meldet ElevenLabs ein fertiges Gespräch in unerwarteter Form (${fall}), bekommt der Kunde sein Ergebnis, und Betrag und Löschwunsch gelten, soweit sie genannt sind`, GRENZE, async () => {
    await aufgelegt(welt, id);

    await gespraechKommtAn(welt, id, antwort);

    assert.deepEqual(await kundeUndAnbieter(id), erwartet);
  });
