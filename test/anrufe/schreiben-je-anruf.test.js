import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { ANRUFSTART_AUSGANG, makeAnrufstartAuftrag } from "../../src/elevenlabs/anrufstart-auftrag.ts";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { angehalteneZeit, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import {
  bisAngehalten,
  DATENBANKFEHLER,
  datenbankAntwortetWeiter,
  halteAn,
  LESEFRIST_MS,
  oeffneSpeicherMitHaltestellen,
  ohneZuWarten,
  vergissHaltestellen,
} from "../gemeinsam/speicher-mit-haltestellen.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 240_000 };
const FALL_GRENZE = { timeout: 40_000 };
const MANDANT = "t_schreiben_je_anruf";
const ZIEL = "+4915112340021";
const ABSENDER = "+4930555000421";
const ZEITPUNKT = "2026-12-24T10:00:00.000Z";
const FRIST_FAELLIG = "2099-01-01T00:00:00.000Z";
const TOKEN = "mandanten-token";
const VIELE_ANRUFE = 20;
const WARTENDE_ZEILEN = 12;
const RUNDEN_BIS_ZUR_FRIST = 400;
const WARTET_NOCH = "wartet noch";
const HAENGT_MS = 6_000;
const KNAPP_EINE_MINUTE_MS = 57_000;
const KNAPP_UEBER_EINE_MINUTE_MS = 63_000;

const IRGENDEINE_ABFRAGE = /./s;
const ANRUF_ANLEGEN = /^\s*INSERT INTO call\b/;
const TRANSKRIPT_ANHAENGEN = /INSERT INTO transcript_segment/;
const ANRUF_AENDERN = /UPDATE call SET/;
const FRIST_SETZEN = /INSERT INTO anruf_frist/;

const REIHENFOLGE_MITSCHREIBEN_SQL = `CREATE TABLE test_reihenfolge (nr serial PRIMARY KEY, call_id text, schritt text);
  CREATE FUNCTION test_mitschreiben() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF TG_TABLE_NAME = 'transcript_segment' THEN INSERT INTO test_reihenfolge (call_id, schritt) VALUES (NEW.call_id, NEW.text);
    ELSIF TG_OP = 'INSERT' THEN INSERT INTO test_reihenfolge (call_id, schritt) VALUES (NEW.id, 'angelegt');
    ELSIF NEW.status <> OLD.status THEN INSERT INTO test_reihenfolge (call_id, schritt) VALUES (NEW.id, NEW.status);
    END IF;
    RETURN NEW; END $$;
  CREATE TRIGGER test_reihenfolge_zeile AFTER INSERT ON transcript_segment FOR EACH ROW EXECUTE FUNCTION test_mitschreiben();
  CREATE TRIGGER test_reihenfolge_anruf AFTER INSERT OR UPDATE ON call FOR EACH ROW EXECUTE FUNCTION test_mitschreiben()`;

const legeAn = ({ store }) =>
  store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin", tenantId: MANDANT, provider: "telnyx" }).id;

async function gespeicherterAnruf(lage) {
  const callId = legeAn(lage);
  await lage.store.persistCall(callId);
  return callId;
}

const spalte = async ({ sql }, abfrage, callId) => (await sql(abfrage, [callId])).rows.map((zeile) => zeile.wert);
const transkriptVon = (lage, callId) => spalte(lage, "SELECT text AS wert FROM transcript_segment WHERE call_id = $1 ORDER BY id", callId);
const statusVon = (lage, callId) => spalte(lage, "SELECT status AS wert FROM call WHERE id = $1", callId);
const reihenfolgeVon = (lage, callId) => spalte(lage, "SELECT schritt AS wert FROM test_reihenfolge WHERE call_id = $1 ORDER BY nr", callId);
const fristenVon = (lage, callId) => spalte(lage, "SELECT art AS wert FROM anruf_frist WHERE call_id = $1 ORDER BY art", callId);
const fehlerserieVon = (lage, callId) => spalte(lage, "SELECT permanent_fehler_serie::int AS wert FROM call WHERE id = $1", callId);
const fehlergrundVon = (lage, callId) => spalte(lage, "SELECT failure_reason AS wert FROM call WHERE id = $1", callId);

const abgehobenVon = (lage, callId) => spalte(lage, "SELECT answered_at AS wert FROM call WHERE id = $1", callId);
const beendetVon = (lage, callId) => spalte(lage, "SELECT ended_at AS wert FROM call WHERE id = $1", callId);
const minutenVon = (lage, callId) => spalte(lage, "SELECT quantity::int AS wert FROM usage_event WHERE call_id = $1", callId);
const zeilenzeitenVon = (lage, callId) => spalte(lage, "SELECT at AS wert FROM transcript_segment WHERE call_id = $1 ORDER BY id", callId);

const setzeHoechstdauer = ({ store }, callId) => store.setzeHoechstdauerFrist({ callId, tenantId: MANDANT, faelligAt: FRIST_FAELLIG, maxDurationS: 600 });

const ausgang = (vorgang) =>
  vorgang.then(
    () => "gespeichert",
    (fehler) => fehler.message,
  );

const beiDerDatenbank = (halt) => ohneZuWarten(halt.angekommen, "Testaufbau: der Schreibvorgang kam nicht bei der Datenbank an");

async function mitAnrufstatus({ store }, t) {
  const tenant = { requestTenant: () => MANDANT, requireTenant: () => MANDANT, tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId };
  const app = express();
  app.use(makeReadRoutes({ store, config: {}, audit: () => {}, tenant }));
  const server = await new Promise((bereit) => {
    const http = app.listen(0, "127.0.0.1", () => bereit(http));
  });
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    server.closeAllConnections();
    return new Promise((zu) => server.close(zu));
  });
  const werkzeuge = new Map();
  registerTools(
    { registerTool: (name, _einstellung, werkzeug) => werkzeuge.set(name, werkzeug), registerResource() {} },
    mitTexterzeugung({ identity: null, scopedTenant: MANDANT, consultAllowed: true, language: "de" }),
  );
  return async (callId) => (await werkzeuge.get("get_call_status")({ call_id: callId, language: "de" })).structuredContent;
}

const HAENGENDE = [
  { name: "sein Anlegen", schreibt: ANRUF_ANLEGEN, neu: true, starte: ({ store }, callId) => store.persistCall(callId) },
  { name: "eine Transkriptzeile", schreibt: TRANSKRIPT_ANHAENGEN, starte: ({ store }, callId) => store.addTranscript(callId, "caller", "hängt") },
  { name: "sein Ende", schreibt: ANRUF_AENDERN, starte: ({ store }, callId) => store.endCallRecord(callId, "completed") },
];

async function starteHaengenden(lage, { schreibt, neu, starte }) {
  const vorhanden = neu ? null : await gespeicherterAnruf(lage);
  const halt = halteAn(schreibt, { betrifft: vorhanden ?? MANDANT });
  const vorgang = starte(lage, vorhanden ?? legeAn(lage));
  await bisAngehalten(halt, vorgang);
  return { halt, vorgang };
}

async function haengenderAnrufHaeltKeinenAnderenAuf(t, lage) {
  const { store } = lage;
  for (const fall of HAENGENDE) {
    await t.test(`Hängt bei einem Anruf ${fall.name}, wird die Transkriptzeile eines anderen Anrufs trotzdem gespeichert, und get_call_status zeigt sie`, FALL_GRENZE, async (u) => {
      const anrufstatus = await mitAnrufstatus(lage, u);
      const anderer = await gespeicherterAnruf(lage);
      const { halt, vorgang } = await starteHaengenden(lage, fall);
      const zeile = store.addTranscript(anderer, "caller", "Donnerstag um zehn");
      try {
        await ohneZuWarten(zeile, `Die Transkriptzeile wartet auf einen fremden Anruf, bei dem ${fall.name} hängt`);
        const { last_transcript_lines: zeilen } = await anrufstatus(anderer);
        assert.deepEqual(zeilen.map(({ text }) => text), ["Donnerstag um zehn"]);
      } finally {
        halt.weiter();
        await Promise.all([vorgang, zeile]);
      }
    });
  }

  await t.test(`Warten ${WARTENDE_ZEILEN} Zeilen hinter dem hängenden Schreiben ihres Anrufs, bekommt ein anderer Anruf trotzdem eine Datenbankverbindung`, FALL_GRENZE, async () => {
    const haengender = await gespeicherterAnruf(lage);
    const anderer = await gespeicherterAnruf(lage);
    const halt = halteAn(TRANSKRIPT_ANHAENGEN, { betrifft: haengender });
    const erste = store.addTranscript(haengender, "caller", "Zeile 0");
    await bisAngehalten(halt, erste);
    const texte = Array.from({ length: WARTENDE_ZEILEN }, (_, nr) => `Zeile ${nr + 1}`);
    const wartende = texte.map((text) => store.addTranscript(haengender, "caller", text));
    const zeile = store.addTranscript(anderer, "caller", "kommt durch");
    try {
      await ohneZuWarten(zeile, "Die wartenden Zeilen eines Anrufs halten einen anderen Anruf auf");
    } finally {
      halt.weiter();
      await Promise.all([erste, ...wartende, zeile]);
    }
    assert.deepEqual(await transkriptVon(lage, haengender), ["Zeile 0", ...texte]);
  });
}

async function reihenfolgeJeAnruf(t, lage) {
  const { store, sql } = lage;
  await sql(REIHENFOLGE_MITSCHREIBEN_SQL);
  const ersteZeile = (callId) => store.addTranscript(callId, "agent", "Guten Tag");
  const zweiteZeileUndEnde = (callId) => [store.addTranscript(callId, "caller", "Hallo"), store.endCallRecord(callId, "completed")];
  const pruefe = async ({ halt, callId, vorgaenge }) => {
    await datenbankAntwortetWeiter(lage);
    halt.weiter();
    await Promise.all(vorgaenge);
    assert.deepEqual(await reihenfolgeVon(lage, callId), ["angelegt", "Guten Tag", "Hallo", "completed"]);
  };

  await t.test("Folgen auf ein langsames Anlegen sofort zwei Transkriptzeilen und das Ende, stehen sie in dieser Reihenfolge in der Datenbank", FALL_GRENZE, async () => {
    const halt = halteAn(ANRUF_ANLEGEN, { betrifft: MANDANT });
    const callId = legeAn(lage);
    const vorgaenge = [store.persistCall(callId), ersteZeile(callId), ...zweiteZeileUndEnde(callId)];
    await bisAngehalten(halt, vorgaenge[0]);
    await pruefe({ halt, callId, vorgaenge });
  });

  await t.test("Dauert schon das Nachschlagen des Anrufs für die erste Transkriptzeile länger, überholen die zweite Zeile und das Ende sie nicht", FALL_GRENZE, async () => {
    const callId = await gespeicherterAnruf(lage);
    const halt = halteAn(IRGENDEINE_ABFRAGE, { betrifft: callId });
    const erste = ersteZeile(callId);
    await bisAngehalten(halt, erste);
    await pruefe({ halt, callId, vorgaenge: [erste, ...zweiteZeileUndEnde(callId)] });
  });
}

async function anlegenUndHoechstdauer(t, lage) {
  const { store } = lage;
  await t.test("Wird die Höchstdauer gesetzt, während das Anlegen noch läuft, steht sie danach in der Datenbank", FALL_GRENZE, async () => {
    const halt = halteAn(ANRUF_ANLEGEN, { betrifft: MANDANT });
    const callId = legeAn(lage);
    const angelegt = store.persistCall(callId);
    await bisAngehalten(halt, angelegt);
    const frist = setzeHoechstdauer(lage, callId);
    await datenbankAntwortetWeiter(lage);
    halt.weiter();
    await Promise.all([angelegt, frist]);
    assert.ok((await fristenVon(lage, callId)).includes("hoechstdauer"), "die Höchstdauer ist verloren gegangen, das Gespräch liefe unbegrenzt");
  });

  await t.test("Ist das Gespräch bei ElevenLabs nicht auffindbar, während das Anlegen des Anrufs noch läuft, zählt dieser Fehler mit", FALL_GRENZE, async () => {
    const halt = halteAn(ANRUF_ANLEGEN, { betrifft: MANDANT });
    const callId = legeAn(lage);
    const angelegt = store.persistCall(callId);
    await bisAngehalten(halt, angelegt);
    const gezaehlt = store.fortschreibeFehlerserie({ callId, tenantId: MANDANT, permanent: true });
    await datenbankAntwortetWeiter(lage);
    halt.weiter();
    await Promise.all([angelegt, gezaehlt]);
    assert.deepEqual(await fehlerserieVon(lage, callId), [1]);
  });

  await t.test("Scheitert das Anlegen, bekommt jeder den Fehler, der darauf gewartet hat, auch die Bestätigung vor der Wahl, und es bleibt keine Zeile", FALL_GRENZE, async () => {
    const halt = halteAn(ANRUF_ANLEGEN, { betrifft: MANDANT });
    const callId = legeAn(lage);
    const wartende = [
      ausgang(store.recordCostProfile(callId, KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI)),
      ausgang(setzeHoechstdauer(lage, callId)),
      ausgang(store.addTranscript(callId, "agent", "Guten Tag")),
    ];
    await beiDerDatenbank(halt);
    halt.scheitern();
    await wartende[0];
    assert.equal(await ausgang(store.persistCall(callId)), DATENBANKFEHLER, "ohne Anrufzeile darf nicht gewählt werden");
    const [kostenprofil, hoechstdauer, transkript] = await Promise.all(wartende);
    assert.deepEqual(
      { kostenprofil, hoechstdauer, transkript },
      { kostenprofil: DATENBANKFEHLER, hoechstdauer: DATENBANKFEHLER, transkript: DATENBANKFEHLER },
      "wer auf das Anlegen gewartet hat, darf keinen Erfolg gemeldet bekommen",
    );
    assert.deepEqual([await statusVon(lage, callId), await fristenVon(lage, callId)], [[], []]);
  });

  await t.test("Scheitert ein Anlegen, auf das niemand wartet, läuft Hermes weiter, und der nächste Anruf wird angelegt", FALL_GRENZE, async () => {
    const halt = halteAn(ANRUF_ANLEGEN, { betrifft: MANDANT });
    const gescheitert = legeAn(lage);
    await beiDerDatenbank(halt);
    halt.scheitern();
    const naechster = await gespeicherterAnruf(lage);
    assert.deepEqual([await statusVon(lage, gescheitert), await statusVon(lage, naechster)], [[], ["active"]]);
  });
}

const SCHEITERNDE = [
  { name: "eine Transkriptzeile", schreibt: TRANSKRIPT_ANHAENGEN, starte: ({ store }, callId) => store.addTranscript(callId, "caller", "geht verloren") },
  { name: "der Fehlergrund", schreibt: ANRUF_AENDERN, starte: ({ store }, callId) => store.recordFailureReason(callId, "geht-verloren") },
  { name: "die Höchstdauer", schreibt: FRIST_SETZEN, starte: setzeHoechstdauer },
];

async function fehlerTrifftNurDenAusloeser(t, lage) {
  const { store } = lage;
  for (const { name, schreibt, starte } of SCHEITERNDE) {
    await t.test(`Scheitert ${name} eines Anrufs, erfährt es nur der Auslöser, und die nächsten Schreibvorgänge desselben und eines anderen Anrufs gelingen`, FALL_GRENZE, async () => {
      const betroffen = await gespeicherterAnruf(lage);
      const anderer = await gespeicherterAnruf(lage);
      const halt = halteAn(schreibt, { betrifft: betroffen });
      const gescheitert = ausgang(starte(lage, betroffen));
      await beiDerDatenbank(halt);
      const folgende = [
        store.addTranscript(betroffen, "caller", "danach"),
        store.recordFailureReason(betroffen, "kein-anschluss"),
        store.addTranscript(anderer, "caller", "nebenan"),
      ];
      halt.scheitern();
      assert.equal(await gescheitert, DATENBANKFEHLER);
      await Promise.all(folgende);
      assert.deepEqual(
        { betroffen: await transkriptVon(lage, betroffen), grund: await fehlergrundVon(lage, betroffen), anderer: await transkriptVon(lage, anderer) },
        { betroffen: ["danach"], grund: ["kein-anschluss"], anderer: ["nebenan"] },
      );
    });
  }
}

async function alleSchreibwegeEinesAnrufs(lage, nr) {
  const { store } = lage;
  const callId = legeAn(lage);
  const angelegt = store.persistCall(callId);
  const frist = { callId, tenantId: MANDANT, faelligAt: FRIST_FAELLIG };
  await Promise.all([
    angelegt,
    store.recordCostProfile(callId, KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI),
    setzeHoechstdauer(lage, callId),
    store.setzeGeldFrist(frist),
    store.setzeAbfrageFrist(frist),
    store.setzeUebergabeFrist(frist),
    store.markAnswered(callId),
    store.recordBridgedAt(callId, ZEITPUNKT),
    store.recordCallControlId(callId, `cc_${nr}`),
    store.recordElevenlabsConversationId(callId, `conv_viele_${nr}`),
    store.addTranscript(callId, "agent", "Guten Tag"),
    store.emitConsult(callId, ["Passt Donnerstag?"]),
    store.noteConsultPoll(callId),
    store.fortschreibeFehlerserie({ callId, tenantId: MANDANT, permanent: true }),
    store.addTranscript(callId, "caller", "Hallo"),
    store.endCallRecord(callId, "completed"),
    store.recordProviderCollectedFields(callId, { amount: "49.90" }),
    store.zusammenfassungBelegen(callId),
    store.zusammenfassungVerbraucht(callId),
    store.transkriptGeschlossen(callId),
  ]);
  return callId;
}

const VOLLSTAENDIG_SQL = `SELECT count(*)::int AS anrufe, count(*) FILTER (WHERE status = 'completed' AND amount = '49.90' AND answered_at IS NOT NULL
    AND (SELECT array_agg(s.text ORDER BY s.id) FROM transcript_segment s WHERE s.call_id = call.id) = ARRAY['Guten Tag', 'Hallo'])::int AS vollstaendig
  FROM call WHERE id = ANY($1)`;

async function vieleAnrufeZugleich(t, lage) {
  await t.test(`Schreiben ${VIELE_ANRUFE} Anrufe gleichzeitig auf allen Wegen, werden alle mit den sechs Verbindungen des Pools fertig`, FALL_GRENZE, async () => {
    const callIds = await Promise.all(Array.from({ length: VIELE_ANRUFE }, (_, nr) => alleSchreibwegeEinesAnrufs(lage, nr)));
    const { rows } = await lage.sql(VOLLSTAENDIG_SQL, [callIds]);
    assert.deepEqual(rows, [{ anrufe: VIELE_ANRUFE, vollstaendig: VIELE_ANRUFE }]);
  });
}

const KENNUNG_SPEICHERN = [
  { name: "beim Anrufstart", starte: ({ store }, { callId, conversationId }) => store.recordElevenlabsConversationId(callId, conversationId) },
  {
    name: "beim eingehenden Anruf",
    starte: ({ store }, { callId, conversationId, stand }) => store.bindInboundElConversation(callId, { conversationId, nowIso: ZEITPUNKT, stand }).dauerhaft,
  },
];

function abgleichMitAnbieter({ store }, conversationId) {
  const gebunden = [];
  const abgefragt = Promise.withResolvers();
  const fuehreAus = makeAnrufstartAuftrag({
    store,
    starte: async () => assert.fail("ein schon versuchter Anruf wird nicht noch einmal gestartet"),
    anbieterGespraeche: {
      liste: async () => {
        abgefragt.resolve();
        return { conversations: [{ conversation_id: conversationId }], has_more: false };
      },
      hole: async () => ({ conversation_initiation_client_data: { dynamic_variables: { callee: ZIEL, tenant_token: TOKEN } } }),
    },
    haltAnrufStartFest: async (_call, kennung) => gebunden.push(kennung),
    beendeStartUnklar: async () => {},
    beendeOhneWahl: async () => {},
    armeTimer: () => {},
    sperren: { abgebrochen: () => false },
    mandantenToken: () => TOKEN,
    jetztMs: () => Date.parse(ZEITPUNKT),
  });
  return { gebunden, abgefragt: abgefragt.promise, starte: (callId) => fuehreAus({ payload: { callId } }) };
}

async function mitHaengenderKennung(lage, { starte }, lauf) {
  const { store } = lage;
  const bindender = await gespeicherterAnruf(lage);
  await store.recordCostProfile(bindender, KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI);
  const suchender = await gespeicherterAnruf(lage);
  const conversationId = `conv_${bindender}`;
  await store.anrufstartMarker.setze({ callId: suchender, tenantId: MANDANT, jetztIso: ZEITPUNKT });
  const stand = await store.leseCall(bindender);
  const halt = halteAn(ANRUF_AENDERN, { betrifft: bindender });
  const speichern = starte(lage, { callId: bindender, conversationId, stand });
  await bisAngehalten(halt, speichern);
  const abgleich = abgleichMitAnbieter(lage, conversationId);
  const stehtAus = { ausgang: WARTET_NOCH };
  const ergebnis = abgleich.starte(suchender).then((wert) => (stehtAus.ausgang = wert));
  await abgleich.abgefragt;
  try {
    await lauf({ halt, stehtAus, ergebnis });
  } finally {
    halt.weiter();
    await Promise.all([speichern, ergebnis]);
  }
  assert.deepEqual(abgleich.gebunden, [], "dasselbe Gespräch darf nicht an zwei Anrufen hängen");
}

async function vergebeneGespraechskennung(t, lage) {
  for (const weg of KENNUNG_SPEICHERN) {
    await t.test(`Speichert ein Anruf ${weg.name} gerade seine Gesprächskennung, bekommt ein anderer Anruf dasselbe Gespräch nicht`, FALL_GRENZE, async () => {
      await mitHaengenderKennung(lage, weg, async ({ halt, ergebnis }) => {
        await datenbankAntwortetWeiter(lage);
        halt.weiter();
        assert.equal(await ergebnis, ANRUFSTART_AUSGANG.OFFEN);
      });
    });
  }
}

const PRIVATE_NUMMER = "+4915112349999";
const KUNDEN_FESTHALTEN_SQL = "SELECT 1 FROM tenant WHERE id = $1 FOR NO KEY UPDATE";

async function haltePrivateNummerAuf({ store, db }, t) {
  await store.handyFensterOeffnen(MANDANT);
  await store.handyAnruferMerken(MANDANT, PRIVATE_NUMMER);
  const halter = await db.verbinden();
  await halter.query("BEGIN");
  await halter.query(KUNDEN_FESTHALTEN_SQL, [MANDANT]);
  const sperren = await sperrAenderungen(t, db.adresse);
  const vorgang = store.handyBestaetigen(MANDANT, PRIVATE_NUMMER);
  const angekommen = warteBis(t, { quellen: [sperren] }, async () => (await sperren.wartendeHinter(halter.processID)).length === 1);
  return { halt: { angekommen, weiter: () => halter.query("COMMIT") }, vorgang };
}

const NEBENHER_HAENGEND = [
  {
    name: "eine Transkriptzeile desselben Anrufs",
    starte: ({ store }, callId) => ({ halt: halteAn(TRANSKRIPT_ANHAENGEN, { betrifft: callId }), vorgang: store.addTranscript(callId, "caller", "hängt") }),
  },
  {
    name: "die private Nummer des Kunden",
    starte: (lage, _callId, t) => haltePrivateNummerAuf(lage, t),
  },
];

async function freiesGespraechTrotzHaengendemSchreiben(t, lage) {
  for (const weg of NEBENHER_HAENGEND) {
    await t.test(`Hängt beim Anrufstart-Abgleich ${weg.name}, bekommt der Anruf sein freies Gespräch sofort`, FALL_GRENZE, async (u) => {
      const callId = await gespeicherterAnruf(lage);
      const conversationId = `conv_frei_${callId}`;
      await lage.store.anrufstartMarker.setze({ callId, tenantId: MANDANT, jetztIso: ZEITPUNKT });
      const { halt, vorgang } = await weg.starte(lage, callId, u);
      await bisAngehalten(halt, vorgang);
      const abgleich = abgleichMitAnbieter(lage, conversationId);
      const ergebnis = abgleich.starte(callId);
      try {
        const ausgangDesAbgleichs = await ohneZuWarten(ergebnis, `Der Abgleich wartet auf ${weg.name}, die mit fremden Gesprächen nichts zu tun hat`);
        assert.notEqual(ausgangDesAbgleichs, ANRUFSTART_AUSGANG.OFFEN);
        assert.deepEqual(abgleich.gebunden, [conversationId], "das Gespräch gehört keinem anderen Anruf und wird diesem zugeordnet");
      } finally {
        await halt.weiter();
        await Promise.allSettled([vorgang, ergebnis]);
      }
    });
  }
}

async function gespraechskennungHaengtUeberDieFrist(t, lage) {
  for (const weg of KENNUNG_SPEICHERN) {
    await t.test(`Hängt das Speichern einer Gesprächskennung ${weg.name} über die Lesefrist, gilt sie als vergeben, statt den anderen Anruf aufzuhalten`, FALL_GRENZE, async () => {
      await mitHaengenderKennung(lage, weg, async ({ stehtAus }) => {
        steuereTestUhr({ art: "anhalten" });
        for (let runde = 0; runde < RUNDEN_BIS_ZUR_FRIST && stehtAus.ausgang === WARTET_NOCH; runde += 1) {
          await lage.sql("SELECT 1");
          steuereTestUhr({ art: "vorstellen", ms: LESEFRIST_MS });
        }
        assert.equal(stehtAus.ausgang, ANRUFSTART_AUSGANG.OFFEN);
      });
    });
  }
}

const ENDE_OHNE_ZEITPUNKT = [
  { name: "endCallRecord", beende: ({ store }, callId) => store.endCallRecord(callId, "completed") },
  { name: "beendeAnrufEinmal", beende: ({ store }, callId) => store.beendeAnrufEinmal(callId, "completed", null) },
];

async function hinterHaengenderZeile(lage, callId, melde) {
  const halt = halteAn(TRANSKRIPT_ANHAENGEN, { betrifft: callId });
  const haengende = lage.store.addTranscript(callId, "caller", "hängt");
  await bisAngehalten(halt, haengende);
  const gemeldetUm = angehalteneZeit();
  const gemeldet = melde();
  try {
    await datenbankAntwortetWeiter(lage);
    steuereTestUhr({ art: "vorstellen", ms: HAENGT_MS });
  } finally {
    halt.weiter();
    await Promise.all([haengende, gemeldet]);
  }
  return gemeldetUm;
}

async function wartenVerschiebtKeinenZeitpunkt(t, lage) {
  const { store } = lage;
  steuereTestUhr({ art: "anhalten" });

  for (const { name, beende } of ENDE_OHNE_ZEITPUNKT) {
    await t.test(`Endet ein Gespräch von 57 s über ${name}, während eine Transkriptzeile hängt, zahlt der Kunde das Warten nicht mit`, FALL_GRENZE, async () => {
      const callId = await gespeicherterAnruf(lage);
      await store.markAnswered(callId);
      steuereTestUhr({ art: "vorstellen", ms: KNAPP_EINE_MINUTE_MS });
      const beendetUm = await hinterHaengenderZeile(lage, callId, () => beende(lage, callId));
      assert.deepEqual({ beendet: await beendetVon(lage, callId), minuten: await minutenVon(lage, callId) }, { beendet: [beendetUm], minuten: [1] });
    });
  }

  await t.test("Wird abgehoben, während eine Transkriptzeile hängt, zählt das Gespräch ab dem Abheben und nicht erst ab dem Speichern", FALL_GRENZE, async () => {
    const callId = await gespeicherterAnruf(lage);
    const abgehobenUm = await hinterHaengenderZeile(lage, callId, () => store.markAnswered(callId));
    steuereTestUhr({ art: "vorstellen", ms: KNAPP_UEBER_EINE_MINUTE_MS - HAENGT_MS });
    await store.endCallRecord(callId, "completed");
    assert.deepEqual({ abgehoben: await abgehobenVon(lage, callId), minuten: await minutenVon(lage, callId) }, { abgehoben: [abgehobenUm], minuten: [2] });
  });

  await t.test("Wartet eine Transkriptzeile hinter einer hängenden, trägt sie die Zeit, zu der sie gesprochen wurde", FALL_GRENZE, async () => {
    const callId = await gespeicherterAnruf(lage);
    const gesprochenUm = await hinterHaengenderZeile(lage, callId, () => store.addTranscript(callId, "caller", "wartet"));
    assert.equal((await zeilenzeitenVon(lage, callId)).at(1), gesprochenUm);
  });
}

test("Schreiben je Anruf", ZEITGRENZE, async (t) => {
  const lage = await oeffneSpeicherMitHaltestellen(t);
  if (!lage) return;
  await lage.sql("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [MANDANT]);
  t.beforeEach(vergissHaltestellen);
  await haengenderAnrufHaeltKeinenAnderenAuf(t, lage);
  await reihenfolgeJeAnruf(t, lage);
  await anlegenUndHoechstdauer(t, lage);
  await fehlerTrifftNurDenAusloeser(t, lage);
  await vieleAnrufeZugleich(t, lage);
  await vergebeneGespraechskennung(t, lage);
  await freiesGespraechTrotzHaengendemSchreiben(t, lage);
  await wartenVerschiebtKeinenZeitpunkt(t, lage);
  await gespraechskennungHaengtUeberDieFrist(t, lage);
});
