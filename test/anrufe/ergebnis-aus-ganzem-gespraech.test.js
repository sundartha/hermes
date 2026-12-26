import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import {
  AUFGABE, FERTIG, GESCHEITERT, NICHT_MEHR_DA, NUR_AGENT, OHNE_GESPROCHENE_ZEILE, TEXT_VON_ELEVENLABS, ZUSAMMENFASSUNG,
  beideLeitungenAufgelegt, folgenVon, legeVerbundenenAnrufAn, letzteZeile, starteModell, starteTelnyxUndGespraeche, umgebungNachAuflegen, werkzeug,
} from "./gespraech-nach-auflegen.js";
import { ANRUF_ANLEGEN_SQL, MINUTENTAKT_AUF_SIGNAL, MINUTE_MS, STUNDE_MS, ZEILE_ANLEGEN_SQL, starteMinutenlauf } from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const BETREIBER = seedCall().tenantId;
const TAKT_MS = 50;
const ABSTAND_MS = 1_000;
const SEKUNDE_MS = 1_000;
const WARTEZEIT_MS = 600 * SEKUNDE_MS;
const KURZ_VOR_ABLAUF_MS = 590 * SEKUNDE_MS;
const ZWEITER_VERSUCH_NACH_MS = 5 * MINUTE_MS + SEKUNDE_MS;
const DRITTER_VERSUCH_NACH_MS = 30 * MINUTE_MS + SEKUNDE_MS;
const TRANSKRIPT_FRIST_UM_MS = 24 * STUNDE_MS + SEKUNDE_MS;
const KOSTENLAUF_AB_MS = 2 * MINUTE_MS;

const NAECHSTE_ABFRAGE_SQL = `SELECT (extract(epoch FROM faellig_um) * 1000)::float8 AS ms FROM anruf_frist WHERE call_id = $1 AND art = 'abfrage'`;
const KOSTEN_SQL = "SELECT count(*)::int AS anzahl FROM anruf_kosten WHERE call_id = $1";
const SCHEITERN_SQL = "UPDATE call SET status = 'failed', ended_at = $2 WHERE id = $1";
const AUFGABEN_STOEREN_SQL = `CREATE FUNCTION aufgabe_gestoert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Datenbank gestoert'; END $$`;
const aufgabenStoerenFuerSql = (callId) => `CREATE TRIGGER aufgabe_gestoert BEFORE INSERT ON action_item FOR EACH ROW WHEN (NEW.call_id = '${callId}') EXECUTE FUNCTION aufgabe_gestoert()`;
const AUFGABEN_BEHEBEN_SQL = "DROP FUNCTION IF EXISTS aufgabe_gestoert() CASCADE";

async function starteWelt({ allowSummaries = true, uhrVorMs = 0, umgebung = {} } = {}) {
  const anbieter = await starteTelnyxUndGespraeche();
  const modell = await starteModell();
  const signer = makeTelnyxSigner();
  const schliesse = async () => {
    await anbieter.close();
    await modell.close();
  };
  try {
    const srv = await starteHermesAufPglite({
      env: { ...umgebungNachAuflegen({ anbieter, modell, signer, taktMs: TAKT_MS, pollMs: ABSTAND_MS }), ...MINUTENTAKT_AUF_SIGNAL, ...umgebung },
      seed: seedState({
        settings: { allowSummaries },
        tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }],
      }),
    });
    const neu = {
      srv, anbieter, modell, signer,
      jetztMs: nowSeconds() * SEKUNDE_MS - uhrVorMs,
      zeugen: 0,
      async vergehen(ms) {
        this.jetztMs += ms;
        await stelleUhr(this);
      },
      neuerZeuge() {
        this.zeugen += 1;
        return `call_zeuge_${this.zeugen}`;
      },
      async stop() {
        await this.srv.stop();
        await schliesse();
      },
    };
    await stelleUhr(neu);
    return neu;
  } catch (fehler) {
    await schliesse();
    throw fehler;
  }
}

const stelleUhr = ({ srv, jetztMs }) => srv.uhr.stellen(new Date(jetztMs).toISOString());

const warte = (t, { srv, anbieter, modell }, { worauf, bis }) =>
  warteAuf(() => worauf, (signal) => srv.warteBis({ signal }, bis, [anbieter.ereignisse, modell.ereignisse]), t.signal);

async function aufgelegt(t, welt, callId) {
  const { srv, signer, jetztMs } = welt;
  await legeVerbundenenAnrufAn(srv.sql, { callId, tenantId: BETREIBER, jetztMs });
  assert.deepEqual(await beideLeitungenAufgelegt([srv, srv], { callId, signer, jetztMs }), [HTTP_OK, HTTP_OK]);
  return callId;
}

async function gefragtOhneErgebnis(t, welt, callId) {
  const { srv, modell, jetztMs } = welt;
  await warte(t, welt, { worauf: `${callId} ist aufgelegt und noch ohne Ergebnis, also muss Hermes ElevenLabs weiter nach dem Gespräch fragen`, bis: async () => {
    const { rows } = await srv.sql(NAECHSTE_ABFRAGE_SQL, [callId]);
    return modell.aufrufe(callId).length > 0 || rows[0]?.ms === jetztMs + ABSTAND_MS;
  } });
  assert.equal(modell.aufrufe(callId).length, 0, "ElevenLabs hat das Gespräch noch nicht fertig, also darf Hermes es noch nicht bewerten");
}

const ergebnisVon = ({ srv }, callId) => werkzeug(srv, "get_call_result", { call_id: callId });

const ergebnisDa = (t, welt, callId) =>
  warte(t, welt, { worauf: `get_call_result sagt für ${callId} nicht mehr, dass das Ergebnis noch kommt (result_pending: false)`, bis: async () => {
    const ergebnis = await ergebnisVon(welt, callId);
    return ergebnis.result_pending === false && ergebnis;
  } });

async function erwarteNochOffen(welt, callId) {
  const { status, failure_reason: grund } = await werkzeug(welt.srv, "get_call_status", { call_id: callId });
  assert.deepEqual({ status, grund }, { status: "completed", grund: null });
  const { result_pending, result_summary, result_state, result_reason } = await ergebnisVon(welt, callId);
  assert.deepEqual(
    { result_pending, result_summary, result_state, result_reason },
    { result_pending: true, result_summary: null, result_state: "unconfirmed", result_reason: null },
    "solange das Gespräch nicht fertig ist, sagt Hermes, dass das Ergebnis noch kommt, und urteilt nicht aus der Begrüßung",
  );
  assert.deepEqual((await folgenVon(welt.srv.sql, callId)).meldungen, []);
}

async function erwarteErgebnisAusGanzemGespraech(t, welt, { callId, modellaufrufe = 1 }) {
  const ergebnis = await ergebnisDa(t, welt, callId);
  assert.equal(ergebnis.result_summary, ZUSAMMENFASSUNG);
  await warte(t, welt, { worauf: `Meldung an den Kunden über das Ergebnis von ${callId}`, bis: async () => {
    const { meldungen: bisher } = await folgenVon(welt.srv.sql, callId);
    return bisher.length > 0;
  } });
  const aufrufe = welt.modell.aufrufe(callId);
  assert.equal(aufrufe.length, modellaufrufe, "Zahl der bezahlten Bewertungen");
  for (const aufruf of aufrufe) assert.ok(aufruf.includes(letzteZeile(callId)), "bewertet wird das ganze Gespräch bis zur letzten Zeile");
  const { meldungen, aufgaben, zeilen } = await folgenVon(welt.srv.sql, callId);
  assert.equal(meldungen.length, 1, `genau eine Meldung: ${JSON.stringify(meldungen)}`);
  assert.ok(meldungen[0].includes(ZUSAMMENFASSUNG), meldungen[0]);
  assert.deepEqual(aufgaben, [AUFGABE]);
  assert.equal(zeilen, 0, "nach dem Ergebnis ist das Transkript gelöscht");
}

async function erwarteKeineAuswertungMoeglich(t, welt, { callId, modellaufrufe = 0 }) {
  const ergebnis = await ergebnisDa(t, welt, callId);
  assert.deepEqual(
    { summary: ergebnis.result_summary, state: ergebnis.result_state, grund: ergebnis.result_reason },
    { summary: null, state: "unconfirmed", grund: null },
    "ohne Auswertung gibt es kein Urteil, auch nicht „nur Telefonmenü“ aus der Begrüßung",
  );
  const { status, failure_reason: grund } = await werkzeug(welt.srv, "get_call_status", { call_id: callId });
  assert.deepEqual({ status, grund }, { status: "completed", grund: null }, "das Gespräch hat stattgefunden und gilt nicht als gescheitert");
  assert.equal(welt.modell.aufrufe(callId).length, modellaufrufe);
  const { meldungen, zeilen } = await folgenVon(welt.srv.sql, callId);
  assert.deepEqual(meldungen, []);
  assert.equal(zeilen, 0, "das Transkript ist gelöscht");
}

const anfragenZu = ({ modell }, callId) => modell.aufrufe(callId).length;

const bewertungBegonnen = (t, welt, { callId, aufrufe }) =>
  warte(t, welt, { worauf: `${aufrufe}. Versuch, ${callId} zu bewerten`, bis: () => anfragenZu(welt, callId) >= aufrufe });

async function bewertungGescheitert(t, welt, { callId, aufrufe }) {
  await bewertungBegonnen(t, welt, { callId, aufrufe });
  await erwarteNochOffen(welt, callId);
  assert.equal(anfragenZu(welt, callId), aufrufe);
}

async function anrufMitErgebnis(t, welt, callId) {
  welt.anbieter.gespraechIst(callId, FERTIG);
  await aufgelegt(t, welt, callId);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId });
}

async function minutenlauf(t, welt) {
  const { srv, jetztMs } = welt;
  const zeuge = welt.neuerZeuge();
  const vor = (ms) => new Date(jetztMs - ms).toISOString();
  await srv.sql(ANRUF_ANLEGEN_SQL, [zeuge, BETREIBER, vor(KOSTENLAUF_AB_MS + MINUTE_MS)]);
  await srv.sql(ZEILE_ANLEGEN_SQL, [zeuge, BETREIBER, "agent", "Guten Tag.", vor(KOSTENLAUF_AB_MS + MINUTE_MS)]);
  await srv.sql(SCHEITERN_SQL, [zeuge, vor(KOSTENLAUF_AB_MS)]);
  starteMinutenlauf(srv);
  await srv.warteBis(t, async () => (await kostenzeilen(srv, zeuge)) === 1 && transkriptGeschlossen(srv.sql, zeuge));
}

async function kostenzeilen(srv, callId) {
  const { rows: [{ anzahl }] } = await srv.sql(KOSTEN_SQL, [callId]);
  return anzahl;
}

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

test("melden beide Leitungen „aufgelegt“, bevor ElevenLabs das Gespräch fertig hat, wird nichts bewertet und nichts gemeldet, und get_call_result sagt, dass das Ergebnis noch kommt", GRENZE, async (t) => {
  const id = await aufgelegt(t, welt, "call_noch_nicht_fertig");
  await gefragtOhneErgebnis(t, welt, id);
  await welt.vergehen(ABSTAND_MS);
  await gefragtOhneErgebnis(t, welt, id);
  await erwarteNochOffen(welt, id);
});

for (const { fall, id, nachMs } of [
  { fall: "kurz nach dem Auflegen", id: "call_gleich_fertig", nachMs: ABSTAND_MS },
  { fall: "erst 60 Sekunden nach dem Auflegen", id: "call_fertig_nach_60_s", nachMs: 60 * SEKUNDE_MS },
])
  test(`hat ElevenLabs das Gespräch ${fall} fertig, entstehen aus dem ganzen Gespräch genau ein Ergebnis, eine Meldung und eine Aufgabe`, GRENZE, async (t) => {
    await aufgelegt(t, welt, id);
    await gefragtOhneErgebnis(t, welt, id);
    welt.anbieter.gespraechIst(id, FERTIG);
    await welt.vergehen(nachMs);
    await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
  });

test("braucht ElevenLabs drei Minuten, bewertet auch der Lauf, der jede Minute fehlende Zusammenfassungen nachholt, das Gespräch nicht vorher", GRENZE, async (t) => {
  const id = await aufgelegt(t, welt, "call_fertig_nach_3_min");
  await gefragtOhneErgebnis(t, welt, id);
  await welt.vergehen(3 * MINUTE_MS);
  await gefragtOhneErgebnis(t, welt, id);
  await minutenlauf(t, welt);
  await minutenlauf(t, welt);
  assert.equal(welt.modell.aufrufe(id).length, 0, "der Minutenlauf darf nicht die bloße Begrüßung bewerten");
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ABSTAND_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
});

test("hat ElevenLabs das Gespräch 600 Sekunden nach dem Auflegen nicht fertig, ist der Anruf beendet, ohne Auswertung und ohne Fehlermeldung; nach 590 Sekunden kommt das Ergebnis noch", GRENZE, async (t) => {
  const id = await aufgelegt(t, welt, "call_nie_fertig");
  const rechtzeitig = await aufgelegt(t, welt, "call_fertig_nach_590_s");
  for (const callId of [id, rechtzeitig]) await gefragtOhneErgebnis(t, welt, callId);
  await welt.vergehen(KURZ_VOR_ABLAUF_MS);
  for (const callId of [id, rechtzeitig]) {
    await gefragtOhneErgebnis(t, welt, callId);
    await erwarteNochOffen(welt, callId);
  }
  welt.anbieter.gespraechIst(rechtzeitig, FERTIG);
  await welt.vergehen(ABSTAND_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: rechtzeitig });
  await gefragtOhneErgebnis(t, welt, id);
  await welt.vergehen(WARTEZEIT_MS - KURZ_VOR_ABLAUF_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
});

for (const { fall, id, antwort } of [
  { fall: "das Gespräch als gescheitert", id: "call_bei_elevenlabs_gescheitert", antwort: GESCHEITERT },
  { fall: "ein fertiges Gespräch ohne gesprochene Zeile", id: "call_ohne_gesprochene_zeile", antwort: OHNE_GESPROCHENE_ZEILE },
])
  test(`meldet ElevenLabs ${fall}, steht sofort fest, dass keine Auswertung möglich ist`, GRENZE, async (t) => {
    welt.anbieter.gespraechIst(id, antwort);
    await aufgelegt(t, welt, id);
    await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
  });

test("scheitert die erste Bewertung und ist das Gespräch danach bei ElevenLabs weg, entsteht das Ergebnis fünf Minuten später trotzdem aus dem ganzen Gespräch", GRENZE, async (t) => {
  const id = "call_zweiter_versuch";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(t, welt, id);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  welt.anbieter.gespraechIst(id, NICHT_MEHR_DA);
  welt.modell.behebe(id);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
});

test("scheitert die Bewertung dreimal, wartet get_call_result nicht für immer, sondern sagt, dass keine Auswertung möglich ist; die Kurzfassung von ElevenLabs sieht der Kunde nie", GRENZE, async (t) => {
  const id = "call_bewertung_scheitert";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(t, welt, id);
  const erwarteKeinenTextVonElevenLabs = async () => {
    const liste = await werkzeug(welt.srv, "list_calls");
    assert.ok(JSON.stringify(liste).includes(id), "Vorbedingung: list_calls nennt den Anruf");
    for (const antwort of [liste, await ergebnisVon(welt, id), await folgenVon(welt.srv.sql, id)]) assert.ok(!JSON.stringify(antwort).includes(TEXT_VON_ELEVENLABS), JSON.stringify(antwort));
  };
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  await erwarteKeinenTextVonElevenLabs();
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 2 });
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, modellaufrufe: 3 });
  await erwarteKeinenTextVonElevenLabs();
});

test("antwortet das Modell auf eine hängende Bewertung erst, wenn die nächste das Ergebnis schon geliefert hat, bekommt der Kunde keine zweite Meldung und keine zweite Aufgabe", GRENZE, async (t) => {
  const id = "call_ueberholte_bewertung";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.halteFest(id);
  await aufgelegt(t, welt, id);
  await bewertungBegonnen(t, welt, { callId: id, aufrufe: 1 });
  welt.modell.antworteWieder(id);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
  welt.modell.gibFrei();
  await anrufMitErgebnis(t, welt, "call_nach_spaeter_antwort");
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
});

test("meldet die Datenbank beim Speichern des Ergebnisses einmal einen Fehler, geht das Ergebnis nicht verloren, sondern entsteht fünf Minuten später genau einmal", GRENZE, async (t) => {
  const id = "call_speichern_scheitert";
  t.after(() => welt.srv.sql(AUFGABEN_BEHEBEN_SQL));
  await welt.srv.sql(AUFGABEN_STOEREN_SQL);
  await welt.srv.sql(aufgabenStoerenFuerSql(id));
  welt.anbieter.gespraechIst(id, FERTIG);
  await aufgelegt(t, welt, id);
  await bewertungBegonnen(t, welt, { callId: id, aufrufe: 1 });
  await anrufMitErgebnis(t, welt, "call_waehrend_der_stoerung");
  await erwarteNochOffen(welt, id);
  await welt.srv.sql(AUFGABEN_BEHEBEN_SQL);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
});

test("verlangt ElevenLabs, dass Hermes das Gespräch dort löscht, geschieht das erst, wenn das Ergebnis da ist oder keine Auswertung möglich ist", GRENZE, async (t) => {
  const mitErgebnis = "call_loeschen_nach_ergebnis";
  const ohneErgebnis = "call_loeschen_nach_ablauf";
  for (const id of [mitErgebnis, ohneErgebnis]) {
    welt.anbieter.gespraechIst(id, FERTIG);
    welt.modell.stoere(id);
    await aufgelegt(t, welt, id);
    await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  }
  await welt.vergehen(3 * MINUTE_MS);
  await minutenlauf(t, welt);
  for (const id of [mitErgebnis, ohneErgebnis]) assert.equal(welt.anbieter.geloescht(id), 0, "solange das Ergebnis aussteht, bleibt das Gespräch bei ElevenLabs");

  welt.modell.behebe(mitErgebnis);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: mitErgebnis, modellaufrufe: 2 });
  await bewertungGescheitert(t, welt, { callId: ohneErgebnis, aufrufe: 2 });
  await minutenlauf(t, welt);
  assert.deepEqual([await kostenzeilen(welt.srv, mitErgebnis), welt.anbieter.geloescht(mitErgebnis)], [1, 1], "nach dem Ergebnis: Kosten gespeichert, dann gelöscht");
  assert.equal(welt.anbieter.geloescht(ohneErgebnis), 0);

  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: ohneErgebnis, modellaufrufe: 3 });
  await minutenlauf(t, welt);
  assert.deepEqual([await kostenzeilen(welt.srv, ohneErgebnis), welt.anbieter.geloescht(ohneErgebnis)], [1, 1], "auch ohne Ergebnis: Kosten gespeichert, dann gelöscht");
});

test("startet Hermes zwischen dem Auflegen und dem fertigen Gespräch neu, entsteht das Ergebnis trotzdem", START, async (t) => {
  const eigene = await starteWelt();
  t.after(() => eigene.stop());
  const id = await aufgelegt(t, eigene, "call_neustart");
  await gefragtOhneErgebnis(t, eigene, id);
  eigene.srv = await eigene.srv.neustart();
  const vorher = eigene.anbieter.gefragt(id);
  await warte(t, eigene, { worauf: `nach dem Neustart fragt Hermes ElevenLabs wieder nach ${id}`, bis: () => eigene.anbieter.gefragt(id) > vorher });
  await erwarteNochOffen(eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id });
});

test("war Hermes nach dem Auflegen länger aus, als es auf ElevenLabs wartet, fragt es beim Start trotzdem zuerst nach und erstellt das Ergebnis", START, async (t) => {
  const eigene = await starteWelt({ uhrVorMs: 2 * WARTEZEIT_MS });
  t.after(() => eigene.stop());
  const id = await aufgelegt(t, eigene, "call_lange_aus");
  await gefragtOhneErgebnis(t, eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  eigene.srv = await eigene.srv.neustart();
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id });
});

test("hat der Kunde Zusammenfassungen abgeschaltet, wird nichts bewertet, das Transkript gelöscht, und der Text von ElevenLabs erscheint nicht als Ergebnis", START, async (t) => {
  const eigene = await starteWelt({ allowSummaries: false });
  t.after(() => eigene.stop());
  const id = await aufgelegt(t, eigene, "call_ohne_zusammenfassung");
  await gefragtOhneErgebnis(t, eigene, id);
  await erwarteNochOffen(eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  await eigene.vergehen(ABSTAND_MS);
  const ergebnis = await ergebnisDa(t, eigene, id);
  assert.equal(ergebnis.result_summary, null);
  assert.equal(eigene.modell.aufrufe(id).length, 0);
  assert.equal((await folgenVon(eigene.srv.sql, id)).zeilen, 0);
  assert.ok(!JSON.stringify(await werkzeug(eigene.srv, "list_calls")).includes(TEXT_VON_ELEVENLABS));
});

test("spricht im fertigen Gespräch nur der Agent, sagt get_call_result auch bei abgeschalteten Zusammenfassungen, dass nur ein Telefonmenü erreicht wurde", START, async (t) => {
  const eigene = await starteWelt({ allowSummaries: false });
  t.after(() => eigene.stop());
  const id = "call_nur_menue_ohne_zusammenfassung";
  eigene.anbieter.gespraechIst(id, NUR_AGENT);
  await aufgelegt(t, eigene, id);
  const { result_state: stand, result_reason: grund } = await ergebnisDa(t, eigene, id);
  assert.deepEqual({ stand, grund }, { stand: "not_done", grund: "menu-only" });
});

test("startet Hermes während des dritten und letzten Bewertungsversuchs neu, wartet get_call_result nicht für immer, sondern sagt, dass keine Auswertung möglich ist", START, async (t) => {
  const eigene = await starteWelt();
  t.after(() => eigene.stop());
  const id = "call_neustart_im_dritten_versuch";
  eigene.anbieter.gespraechIst(id, FERTIG);
  eigene.modell.stoere(id);
  await aufgelegt(t, eigene, id);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 1 });
  await eigene.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 2 });
  eigene.modell.halteFest(id);
  await eigene.vergehen(DRITTER_VERSUCH_NACH_MS);
  await bewertungBegonnen(t, eigene, { callId: id, aufrufe: 3 });
  eigene.srv = await eigene.srv.neustart();
  await eigene.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, eigene, { callId: id, modellaufrufe: 3 });
});

test("ist das Transkript nach 24 Stunden gelöscht, bevor eine Bewertung gelang, wartet get_call_result nicht für immer, sondern sagt, dass keine Auswertung möglich ist", START, async (t) => {
  const eigene = await starteWelt();
  t.after(() => eigene.stop());
  const id = "call_transkript_nach_24_h_weg";
  eigene.anbieter.gespraechIst(id, FERTIG);
  eigene.modell.stoere(id);
  await aufgelegt(t, eigene, id);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 1 });
  await eigene.vergehen(TRANSKRIPT_FRIST_UM_MS);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 2 });
  starteMinutenlauf(eigene.srv);
  await warte(t, eigene, { worauf: `das Transkript von ${id} ist 24 Stunden nach dem Anruf gelöscht`, bis: () => transkriptGeschlossen(eigene.srv.sql, id) });
  await eigene.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, eigene, { callId: id, modellaufrufe: 2 });
});

test("haben frühere Anrufe eines Kunden ihr Ergebnis, halten sie das Ergebnis eines späteren Anrufs nicht auf, auch wenn Hermes je Takt nur einen Anruf abfragt", START, async (t) => {
  const eigene = await starteWelt({ uhrVorMs: 10 * MINUTE_MS, umgebung: { FRISTEN_LIMIT_JE_MANDANT: "1" } });
  t.after(() => eigene.stop());
  for (const nr of [1, 2, 3, 4]) await anrufMitErgebnis(t, eigene, `call_frueher_${nr}`);
  eigene.srv = await eigene.srv.neustart();
  eigene.jetztMs = nowSeconds() * SEKUNDE_MS;
  await anrufMitErgebnis(t, eigene, "call_spaeter");
});
