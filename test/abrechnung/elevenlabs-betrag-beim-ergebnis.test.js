import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import {
  FERTIG, GESCHEITERT, ZUSAMMENFASSUNG,
  beideLeitungenAufgelegt, letzteZeile, werkzeug,
} from "../anrufe/gespraech-nach-auflegen.js";
import { MINUTE_MS } from "../anrufe/transkript-lauf-hilfen.js";
import {
  ERSTER_ABRUF_NACH_MS, LETZTER_ABRUF_NACH_MS,
  aufgelegt, eingehend, eingehendAufgelegt, endeVon, ergebnisDa, ergebnisVon, erwarteKeineAuswertungMoeglich, wartetAufNaechstenAbruf, minutenlauf, starteWelt, verbunden, warte,
} from "../anrufe/welt-nach-auflegen.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { ersterKostenstand } from "./fehlende-kosten.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_STOERUNG = 500;
const VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS = LETZTER_ABRUF_NACH_MS - ERSTER_ABRUF_NACH_MS;

const GESAMT_SQL = "SELECT elevenlabs_mikro_usd::float8 AS elevenlabs, vollstaendig FROM anruf_kosten_gesamt WHERE call_id = $1";
const BEIDE_TELNYX_BETRAEGE_SQL = `INSERT INTO anruf_telnyx_kosten (call_id, bein, tenant_id, kosten_mikro_usd)
  SELECT id, unnest(ARRAY[COALESCE(call_control_id, 'leitung_a'), COALESCE(el_call_control_id, 'leitung_b')]), tenant_id, 1000 FROM call WHERE id = $1`;
const ZEILEN_JE_TABELLE_SQL = `SELECT (SELECT count(*) FROM anruf_kosten WHERE call_id = $1)::int AS anruf_kosten,
  (SELECT count(*) FROM call_cost_evidence WHERE call_id = $1)::int AS call_cost_evidence`;
const ABSENDER_SQL = "SELECT from_actual_e164 FROM call WHERE id = $1";
const NICHT_ANGENOMMEN_SQL = "UPDATE call SET answered_at = NULL, bridged_at = NULL WHERE id = $1";
const TRANSKRIPT_SCHON_GELOESCHT_SQL = `WITH zeilen AS (DELETE FROM transcript_segment WHERE call_id = $1)
  UPDATE call SET transcript_closed_at = now() WHERE id = $1`;

const mitMetadaten = (antwort, metadaten, felder = {}) => (callId) => {
  const { status, rumpf } = antwort(callId);
  return { status, rumpf: { ...rumpf, ...felder, metadata: { ...rumpf.metadata, ...metadaten } } };
};
const NOCH_IN_ARBEIT = mitMetadaten(FERTIG, { cost_fiat: 0.05 }, { status: "processing" });
const NOCH_IM_GESPRAECH = mitMetadaten(FERTIG, { cost_fiat: 0.05 }, { status: "in-progress" });
const OHNE_BETRAG = mitMetadaten(FERTIG, { cost_fiat: null });
const MIT_ABSENDER = mitMetadaten(FERTIG, { phone_call: { direction: "outbound", agent_number: "+4930123456" } });
const GESCHEITERT_MIT_ABSENDER = mitMetadaten(GESCHEITERT, { phone_call: { direction: "outbound", agent_number: "+4930123456" } });
const NICHT_LOESCHEN = mitMetadaten(FERTIG, { deletion_settings: { delete_transcript_and_pii: false } });
const NIE_ZUSTANDE_GEKOMMEN = mitMetadaten(FERTIG, { cost: 0, cost_fiat: undefined, call_duration_secs: 0 }, { transcript: [] });
const GESTOERT = () => ({ status: HTTP_STOERUNG, rumpf: { detail: "intern" } });

const RICHTUNGEN = [
  { richtung: "ausgehender", kennung: "aus", lege: verbunden, legeUndBeende: aufgelegt },
  { richtung: "eingehender", kennung: "ein", lege: eingehend, legeUndBeende: eingehendAufgelegt },
];

let welt;
let empfaenger;

before(async () => {
  empfaenger = await startEmpfaenger();
  welt = await starteWelt({ env: { METRIKEN_OTLP_URL: empfaenger.url, METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN, METRIKEN_INTERVALL_MS: "50" } });
}, START);

after(async () => {
  await welt?.stop();
  await empfaenger?.stop();
}, START);

async function kostenVon(callId) {
  const { rows } = await welt.srv.sql(GESAMT_SQL, [callId]);
  return rows[0];
}

const telnyxNenntAlleBetraege = (callId) => welt.srv.sql(BEIDE_TELNYX_BETRAEGE_SQL, [callId]);

async function gezaehltJeQuelle(t) {
  const danachErfasste = exporteAbJetzt(empfaenger);
  return welt.srv.warteBis(t, () => ersterKostenstand(danachErfasste()), [empfaenger.ereignisse]);
}

const gezaehlt = async (t) => (await gezaehltJeQuelle(t)).elevenlabs;

async function dreiMinutenlaeufe(t) {
  await welt.vergehen(3 * MINUTE_MS);
  await minutenlauf(t, welt);
  await minutenlauf(t, welt);
  await minutenlauf(t, welt);
}

const protokoll = () => welt.srv.stdout.split("\n");
const fehltMeldungen = (callId) =>
  protokoll().filter((zeile) => zeile.includes("[anrufkosten] quelle=elevenlabs grund=") && zeile.endsWith(` call=${callId}`));

for (const { richtung, kennung, legeUndBeende } of RICHTUNGEN)
  test(`Ist das Gespräch eines ${richtung.replace(/er$/, "en")} Anrufs bei ElevenLabs fertig, steht mit dem Ergebnis auch dessen Betrag da, ohne Minutenlauf; mit den Beträgen von Telnyx sind die Kosten vollständig`, GRENZE, async (t) => {
    const id = `call_betrag_${kennung}`;
    welt.anbieter.gespraechIst(id, FERTIG);
    await legeUndBeende(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await ergebnisDa(t, welt, id);
    assert.deepEqual(await kostenVon(id), { elevenlabs: 120_000, vollstaendig: false }, "0,12 USD von ElevenLabs, von Telnyx fehlt noch jeder Betrag");

    await telnyxNenntAlleBetraege(id);

    assert.deepEqual(await kostenVon(id), { elevenlabs: 120_000, vollstaendig: true });
  });

for (const { fall, ursache } of [
  { fall: "lehnt der Angerufene ab", ursache: "call_rejected" },
  { fall: "ist besetzt", ursache: "user_busy" },
  { fall: "ist die Nummer nicht erreichbar", ursache: "unallocated_number" },
  { fall: "geht niemand ans Telefon", ursache: "no_answer" },
])
  test(`${fall}, fragt Hermes nach dem Ende nicht bei ElevenLabs nach, zählt keinen fehlenden Betrag, und mit den Kosten von Telnyx ist alles vollständig`, GRENZE, async (t) => {
    const id = `call_nicht_angenommen_${ursache}`;
    const vorher = await gezaehlt(t);
    await verbunden(welt, id);
    await welt.srv.sql(NICHT_ANGENOMMEN_SQL, [id]);
    welt.anbieter.gespraechIst(id, NIE_ZUSTANDE_GEKOMMEN);
    const { srv, signer, jetztMs } = welt;
    assert.deepEqual(await beideLeitungenAufgelegt([srv, srv], { callId: id, signer, jetztMs, ursache }), [HTTP_OK, HTTP_OK]);
    assert.equal((await endeVon(welt, id)).status, "failed", "Voraussetzung: der Anruf ist ohne Annahme beendet");

    await dreiMinutenlaeufe(t);
    await telnyxNenntAlleBetraege(id);

    assert.deepEqual(
      { abrufe: welt.anbieter.gefragt(id), kosten: await kostenVon(id), alsFehlendGezaehlt: (await gezaehlt(t)) - vorher },
      { abrufe: 0, kosten: { elevenlabs: null, vollstaendig: true }, alsFehlendGezaehlt: 0 },
    );
  });

for (const { richtung, kennung, lege } of RICHTUNGEN)
  test(`Bricht der Kunde ein ${richtung.replace(/er$/, "es")} Gespräch mittendrin ab, steht danach der Betrag des fertigen Gesprächs da, nicht der Zwischenstand vom Abbruch`, GRENZE, async (t) => {
    const id = `call_abbruch_${kennung}`;
    welt.anbieter.gespraechIst(id, NOCH_IM_GESPRAECH);
    await lege(welt, id);
    await werkzeug(welt.srv, "cancel_call", { call_id: id });
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await wartetAufNaechstenAbruf(t, welt, id);

    welt.anbieter.gespraechIst(id, FERTIG);
    await welt.vergehen(VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS);
    await ergebnisDa(t, welt, id);

    assert.equal((await kostenVon(id)).elevenlabs, 120_000);
  });

test("Ist ElevenLabs schon vor dem Auflegen fertig, steht mit dem Ergebnis der Betrag da", GRENZE, async (t) => {
  const id = await verbunden(welt, "call_fertig_vor_dem_auflegen");
  welt.anbieter.gespraechIst(id, FERTIG);
  await setzeFrist(welt.srv.sql, { callId: id, art: "abfrage", um: new Date(welt.jetztMs).toISOString() });
  await warte(t, welt, { worauf: `das fertige Gespräch beendet ${id}`, bis: async () => (await endeVon(welt, id)).status !== "active" });
  await ergebnisDa(t, welt, id);

  assert.equal((await kostenVon(id)).elevenlabs, 120_000);
});

test("Verarbeitet ElevenLabs das Gespräch noch, zählt der dabei genannte Betrag nicht; gespeichert wird erst der des fertigen Gesprächs", GRENZE, async (t) => {
  const id = "call_erst_in_arbeit";
  welt.anbieter.gespraechIst(id, NOCH_IN_ARBEIT);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await wartetAufNaechstenAbruf(t, welt, id);
  assert.equal((await kostenVon(id)).elevenlabs, null, "0,05 USD sind nur ein Zwischenstand");

  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS);
  await ergebnisDa(t, welt, id);

  assert.equal((await kostenVon(id)).elevenlabs, 120_000);
});

test("Meldet ElevenLabs das Gespräch als gescheitert, ist keine Auswertung möglich, aber der genannte Betrag steht da und fehlt nicht", GRENZE, async (t) => {
  const id = "call_gescheitert_mit_betrag";
  const vorher = await gezaehlt(t);
  welt.anbieter.gespraechIst(id, GESCHEITERT);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });

  assert.deepEqual({ betrag: (await kostenVon(id)).elevenlabs, alsFehlendGezaehlt: (await gezaehlt(t)) - vorher }, { betrag: 120_000, alsFehlendGezaehlt: 0 });
});

test("Meldet ElevenLabs das Gespräch als gescheitert, steht der gemeldete Absender am Anruf", GRENZE, async (t) => {
  const id = "call_gescheitert_mit_absender";
  welt.anbieter.gespraechIst(id, GESCHEITERT_MIT_ABSENDER);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });

  const { rows } = await welt.srv.sql(ABSENDER_SQL, [id]);
  assert.deepEqual(rows, [{ from_actual_e164: "+4930123456" }]);
});

for (const { richtung, kennung, legeUndBeende } of RICHTUNGEN)
  test(`Nennt ElevenLabs zum fertigen Gespräch eines ${richtung.replace(/er$/, "en")} Anrufs keinen Betrag, kommt das Ergebnis trotzdem, der Betrag gilt einmal als fehlend, und Hermes fragt nicht noch einmal`, GRENZE, async (t) => {
    const id = `call_ohne_betrag_${kennung}`;
    const vorher = await gezaehlt(t);
    welt.anbieter.gespraechIst(id, OHNE_BETRAG);
    await legeUndBeende(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    assert.equal((await ergebnisDa(t, welt, id)).result_summary, ZUSAMMENFASSUNG);
    assert.equal((await gezaehlt(t)) - vorher, 1, "der fehlende Betrag zählt mit dem Ergebnis, nicht erst im Minutenlauf");

    await telnyxNenntAlleBetraege(id);
    await dreiMinutenlaeufe(t);

    assert.deepEqual(
      { kosten: await kostenVon(id), alsFehlendGezaehlt: (await gezaehlt(t)) - vorher, abrufe: welt.anbieter.gefragt(id), geloescht: welt.anbieter.geloescht(id) },
      { kosten: { elevenlabs: null, vollstaendig: false }, alsFehlendGezaehlt: 1, abrufe: 1, geloescht: 0 },
    );
    const meldungen = fehltMeldungen(id);
    assert.equal(meldungen.length, 1, `genau eine Zeile im Protokoll nennt Anruf und Grund: ${meldungen.join("\n")}`);
    assert.match(meldungen[0], /grund=cost_fiat_fehlt /);
  });

test("Startet Hermes neu, nachdem ein Betrag als fehlend gezählt ist, zählt und fragt es nicht noch einmal", GRENZE, async (t) => {
  const id = "call_ohne_betrag_neustart";
  const vorher = await gezaehlt(t);
  welt.anbieter.gespraechIst(id, OHNE_BETRAG);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);
  assert.equal((await gezaehlt(t)) - vorher, 1, "Voraussetzung: vor dem Neustart ist der Betrag einmal gezählt");

  welt.srv = await welt.srv.neustart();
  await dreiMinutenlaeufe(t);

  assert.deepEqual({ nachDemNeustartGezaehlt: await gezaehlt(t), abrufe: welt.anbieter.gefragt(id) }, { nachDemNeustartGezaehlt: 0, abrufe: 1 });
});

for (const { fall, id, antwort, vorherSql } of [
  { fall: "Antwortet ElevenLabs bis zum Ende der Wartezeit nur mit Fehlern", id: "call_nie_geantwortet", antwort: GESTOERT },
  { fall: "Verarbeitet ElevenLabs das Gespräch auch am Ende der Wartezeit noch", id: "call_nie_fertig", antwort: NOCH_IN_ARBEIT },
  { fall: "Ist das Transkript gelöscht, bevor ElevenLabs das Gespräch fertig hatte", id: "call_nie_gelesen", antwort: NOCH_IN_ARBEIT, vorherSql: TRANSKRIPT_SCHON_GELOESCHT_SQL },
])
  test(`${fall}, ist keine Auswertung möglich, und der Betrag gilt genau einmal als fehlend`, GRENZE, async (t) => {
    const vorher = await gezaehlt(t);
    welt.anbieter.gespraechIst(id, antwort);
    await aufgelegt(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await wartetAufNaechstenAbruf(t, welt, id);
    assert.equal((await gezaehlt(t)) - vorher, 0, "solange Hermes noch auf das Gespräch wartet, fehlt nichts");
    if (vorherSql) await welt.srv.sql(vorherSql, [id]);
    await welt.vergehen(VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS);
    await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
    await telnyxNenntAlleBetraege(id);
    await dreiMinutenlaeufe(t);

    assert.deepEqual(
      { kosten: await kostenVon(id), alsFehlendGezaehlt: (await gezaehlt(t)) - vorher },
      { kosten: { elevenlabs: null, vollstaendig: false }, alsFehlendGezaehlt: 1 },
    );
  });

const betragSpeichern = (callId) => ({ tabelle: "anruf_kosten", bei: "INSERT", wenn: `NEW.call_id = '${callId}'` });

async function betragNichtSpeicherbar(t, id) {
  const stoerung = await stoereDatenbank(t, welt.srv.sql, betragSpeichern(id));
  welt.anbieter.gespraechIst(id, FERTIG);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await warte(t, welt, { worauf: `Hermes will den Betrag von ${id} speichern oder liefert schon das Ergebnis`, bis: async () => (await stoerung.treffer()) > 0 || (await ergebnisVon(welt, id)).result_pending === false });
  assert.equal((await ergebnisVon(welt, id)).result_pending, true, "ohne gespeicherten Betrag bleibt das Ergebnis innerhalb der Wartezeit offen, sonst holt niemand den Betrag nach");
  return stoerung;
}

test("Scheitert das Speichern des Betrags vorübergehend, wiederholt Hermes es beim letzten Abruf am Ende der Wartezeit; danach stehen ein Ergebnis und ein Betrag da", GRENZE, async (t) => {
  const id = "call_betrag_spaeter_gespeichert";
  const vorher = await gezaehlt(t);
  const stoerung = await betragNichtSpeicherbar(t, id);

  await stoerung.beheben();
  await welt.vergehen(VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS);
  await ergebnisDa(t, welt, id);

  assert.deepEqual(
    { betrag: (await kostenVon(id)).elevenlabs, bewertungen: welt.modell.aufrufe(id).length, alsFehlendGezaehlt: (await gezaehlt(t)) - vorher },
    { betrag: 120_000, bewertungen: 1, alsFehlendGezaehlt: 0 },
  );
});

test("Lässt sich der Betrag bis zum Ende der Wartezeit nicht speichern, bekommt der Kunde sein Ergebnis trotzdem, der Betrag gilt einmal als fehlend, und im Protokoll steht kein Gesprächstext", GRENZE, async (t) => {
  const id = "call_betrag_nie_gespeichert";
  const vorher = await gezaehlt(t);
  await betragNichtSpeicherbar(t, id);

  await welt.vergehen(VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS);
  const { result_summary: zusammenfassung } = await ergebnisDa(t, welt, id);
  await telnyxNenntAlleBetraege(id);

  assert.deepEqual(
    { zusammenfassung, kosten: await kostenVon(id), alsFehlendGezaehlt: (await gezaehlt(t)) - vorher },
    { zusammenfassung: ZUSAMMENFASSUNG, kosten: { elevenlabs: null, vollstaendig: false }, alsFehlendGezaehlt: 1 },
  );
  assert.ok(!welt.srv.stdout.includes(letzteZeile(id)), "das Protokoll enthält keinen Satz aus dem Gespräch");
});

test("Kann Hermes nicht vermerken, dass ein Betrag fehlt, bekommt der Kunde sein Ergebnis trotzdem, und Hermes zählt genau einen Speicherfehler", GRENZE, async (t) => {
  const id = "call_vermerk_nicht_speicherbar";
  const vorher = await gezaehltJeQuelle(t);
  await stoereDatenbank(t, welt.srv.sql, {
    tabelle: "call",
    bei: "UPDATE",
    wenn: `NEW.id = '${id}' AND OLD.elevenlabs_kosten_fehlen_gemeldet_am IS NULL AND NEW.elevenlabs_kosten_fehlen_gemeldet_am IS NOT NULL`,
  });
  welt.anbieter.gespraechIst(id, OHNE_BETRAG);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);

  const { result_summary: zusammenfassung } = await ergebnisDa(t, welt, id);
  const nachher = await gezaehltJeQuelle(t);

  assert.deepEqual(
    { zusammenfassung, speicherfehler: nachher.speicher - vorher.speicher, alsFehlendGezaehlt: nachher.elevenlabs - vorher.elevenlabs },
    { zusammenfassung: ZUSAMMENFASSUNG, speicherfehler: 1, alsFehlendGezaehlt: 0 },
  );
});

test("Lässt sich der von ElevenLabs gemeldete Absender nicht speichern, steht der Betrag des Gesprächs trotzdem da", GRENZE, async (t) => {
  const id = "call_absender_nicht_speicherbar";
  await stoereDatenbank(t, welt.srv.sql, { tabelle: "call", bei: "UPDATE", wenn: `NEW.id = '${id}' AND NEW.from_actual_e164 IS NOT NULL` });
  welt.anbieter.gespraechIst(id, MIT_ABSENDER);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);

  await wartetAufNaechstenAbruf(t, welt, id);

  assert.equal((await kostenVon(id)).elevenlabs, 120_000);
});

test("Der Betrag eines Gesprächs steht nur in anruf_kosten, die unbenutzte Tabelle call_cost_evidence bekommt keine Zeile", GRENZE, async (t) => {
  const id = "call_betrag_nur_einmal";
  welt.anbieter.gespraechIst(id, FERTIG);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);

  const { rows } = await welt.srv.sql(ZEILEN_JE_TABELLE_SQL, [id]);
  assert.deepEqual(rows, [{ anruf_kosten: 1, call_cost_evidence: 0 }]);
});

for (const { fall, id, antwort, geloescht } of [
  { fall: "Verlangt ElevenLabs das Löschen, löscht der Minutenlauf das Gespräch dort nach dem Ergebnis genau einmal", id: "call_wird_geloescht", antwort: FERTIG, geloescht: 1 },
  { fall: "Verlangt ElevenLabs kein Löschen, bleibt das Gespräch dort liegen", id: "call_bleibt_liegen", antwort: NICHT_LOESCHEN, geloescht: 0 },
])
  test(`${fall}, ohne es noch einmal zu lesen`, GRENZE, async (t) => {
    welt.anbieter.gespraechIst(id, antwort);
    await aufgelegt(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await ergebnisDa(t, welt, id);

    await dreiMinutenlaeufe(t);

    assert.deepEqual({ geloescht: welt.anbieter.geloescht(id), abrufe: welt.anbieter.gefragt(id) }, { geloescht, abrufe: 1 });
  });
