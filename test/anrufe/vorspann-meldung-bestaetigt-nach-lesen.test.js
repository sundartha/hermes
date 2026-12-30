import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, nowSeconds, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, makeTelnyxSigner, meldePfad, neueAnrufNummer, starteAnruf, starteAttrappe, verbindungen, vorspannUmgebung } from "./el-bein-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const MANDANTEN_ANZAHL = 20;
const WAHL_PFAD = "/v2/calls";
const TRANSKRIPT_SQL = "SELECT role, text FROM transcript_segment WHERE call_id = $1";
const STATUS_SQL = "SELECT status FROM call WHERE id = $1";

const umgebung = {};

before(async () => {
  umgebung.mandanten = vorspannMandanten({ kennung: "bestaetigt", anzahl: MANDANTEN_ANZAHL, angaben: { ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME } });
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "9467" }),
      ...umgebung.mandanten.env,
    },
    seed: seedState(umgebung.mandanten.saat),
  });
}, START);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

let zaehler = 0;

const meldung = (callId, typ, { leitung, ...angaben }) => ({
  pfad: meldePfad(callId, leitung),
  rumpf: JSON.stringify({ data: { id: `evt-9467-${(zaehler += 1)}`, event_type: typ, payload: { call_control_id: leitung, ...angaben } } }),
});
const abgehoben = (callId) => meldung(callId, "call.answered", { leitung: calleeVon(callId) });
const ansageZuEnde = (callId, status = "completed") => meldung(callId, "call.playback.ended", { leitung: calleeVon(callId), status });
const elNimmtAb = (callId) => meldung(callId, "call.answered", { leitung: elVon(callId) });

async function stelleZu({ pfad, rumpf }) {
  const zeit = String(nowSeconds() - 120 + (zaehler += 1));
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, rumpf) },
    body: rumpf,
  });
  return antwort.status;
}

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
function verarbeitet(callId, ereignis) {
  const { stdout } = umgebung.srv;
  return stdout.split(`[vorspann] verarbeitet ${JSON.stringify({ callId, ereignis })}`).length - 1;
}
function befehle(leitung, aktion) {
  const { pfade } = umgebung.attrappe;
  return pfade.filter((pfad) => pfad === `${WAHL_PFAD}/${leitung}/actions/${aktion}`).length;
}
const istElWahl = (callId) => (pfad, rumpf) => pfad === WAHL_PFAD && rumpf.includes(`vorspann-${callId}-el"`);

function wirkung(callId) {
  const { waehlbefehle } = umgebung.attrappe;
  return {
    ansagen: befehle(calleeVon(callId), "playback_start"),
    elWahlen: waehlbefehle.filter((befehl) => befehl === `vorspann-${callId}-el`).length,
    verbindungen: verbindungen(umgebung.attrappe, callId),
    aufgelegt: befehle(calleeVon(callId), "hangup") + befehle(elVon(callId), "hangup"),
  };
}
const NICHTS = { ansagen: 0, elWahlen: 0, verbindungen: [], aufgelegt: 0 };
const ANSAGE_LAEUFT = { ...NICHTS, ansagen: 1, elWahlen: 1 };
const verbunden = (callId) => ({ ...ANSAGE_LAEUFT, verbindungen: [{ von: calleeVon(callId), zu: elVon(callId) }] });

async function neuerAnruf() {
  const { status, koerper } = await starteAnruf(umgebung.srv, neueAnrufNummer((zaehler += 1)), { kopf: umgebung.mandanten.naechster().kopf });
  assert.equal(status, HTTP_OK, JSON.stringify(koerper));
  return koerper.callId;
}

async function verarbeite(t, callId, { zustellung, ereignis }) {
  const vorher = verarbeitet(callId, ereignis);
  assert.equal(await stelleZu(zustellung), HTTP_OK);
  await warteAuf(t, () => verarbeitet(callId, ereignis) > vorher);
}

const angerufenerHebtAb = (t, callId) => verarbeite(t, callId, { zustellung: abgehoben(callId), ereignis: "abgehoben" });
const ansageEndet = (t, callId) => verarbeite(t, callId, { zustellung: ansageZuEnde(callId), ereignis: "wiedergabe_ende" });
const elevenLabsNimmtAb = (t, callId) => verarbeite(t, callId, { zustellung: elNimmtAb(callId), ereignis: "abgehoben" });

async function anrufMitLaufenderAnsage(t) {
  const callId = await neuerAnruf();
  await angerufenerHebtAb(t, callId);
  assert.deepEqual(wirkung(callId), ANSAGE_LAEUFT, "Vorbedingung: die Ansage laeuft und ElevenLabs ist gewaehlt");
  return callId;
}

const bestellt = (bestellung) => async (t, _callId, lauf) => {
  const gestoert = await stoereDatenbank(t, umgebung.srv.sql, bestellung);
  const ergebnis = await lauf();
  await gestoert.zurueckziehen();
  return ergebnis;
};
const mitBefehlen = (befehleFuer) => async (_t, callId, lauf) => {
  const { an, aus } = befehleFuer(callId);
  for (const befehl of an) await umgebung.srv.sql(befehl);
  try {
    return await lauf();
  } finally {
    for (const befehl of aus) await umgebung.srv.sql(befehl);
  }
};
const schreibenScheitert = ({ tabelle, spalte, schluessel, nurWenn = "true" }) => mitBefehlen((callId) => ({
  an: [
    "CREATE FUNCTION schreiben_scheitert_9467() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: nicht speicherbar'; END $$",
    `CREATE TRIGGER schreiben_scheitert_9467 BEFORE INSERT OR UPDATE ${spalte ? `OF ${spalte} ` : ""}ON ${tabelle} FOR EACH ROW
      WHEN (NEW.${schluessel} = '${callId}' AND ${nurWenn}) EXECUTE FUNCTION schreiben_scheitert_9467()`,
  ],
  aus: [`DROP TRIGGER IF EXISTS schreiben_scheitert_9467 ON ${tabelle}`, "DROP FUNCTION schreiben_scheitert_9467()"],
}));

const NICHT_LESBAR = [
  { was: "der Anruf nicht lesbar", stoerung: bestellt(sucheUeberAlleKunden("call")) },
  { was: "der Stand der Ansage nicht lesbar", stoerung: bestellt({ tabelle: "vorspann_zustand", bei: "lesen" }) },
];

for (const { was, stoerung } of [...NICHT_LESBAR, { was: "das Abheben nicht speicherbar", stoerung: schreibenScheitert({ tabelle: "vorspann_zustand", spalte: "abgehoben", schluessel: "call_id" }) }])
  test(`9467: Hebt der Angerufene ab und ist ${was}, bekommt Telnyx 503, und die erneute Zustellung startet das Gespraech genau einmal`, GRENZE, async (t) => {
    const callId = await neuerAnruf();
    const zustellung = abgehoben(callId);

    assert.equal(await stoerung(t, callId, () => stelleZu(zustellung)), HTTP_NICHT_ERREICHBAR, "ohne Datenbank darf Telnyx die Meldung nicht fuer erledigt halten");
    assert.deepEqual(wirkung(callId), NICHTS);

    await verarbeite(t, callId, { zustellung, ereignis: "abgehoben" });
    assert.deepEqual(wirkung(callId), ANSAGE_LAEUFT);
    await ansageEndet(t, callId);
    await elevenLabsNimmtAb(t, callId);
    assert.deepEqual(wirkung(callId), verbunden(callId));
  });

const VERBINDEN_NICHT_SPEICHERBAR = {
  was: "das Verbinden nicht speicherbar",
  stoerung: schreibenScheitert({ tabelle: "vorspann_zustand", spalte: "stand", schluessel: "call_id", nurWenn: "NEW.stand ? 'BRUECKE'" }),
};

async function pruefeOffenlegungEinmalImTranskript(callId) {
  const { rows } = await umgebung.srv.sql(TRANSKRIPT_SQL, [callId]);
  assert.equal(rows.length, 1, `die Ansage steht genau einmal im Transkript: ${JSON.stringify(rows)}`);
  assert.equal(rows[0].role, "agent");
  assert.match(rows[0].text, /\bAI assistant\b/);
}

const LETZTE_MELDUNG = [
  { fall: "Ist die Ansage zu Ende", davor: elevenLabsNimmtAb, letzte: ansageZuEnde, ereignis: "wiedergabe_ende" },
  { fall: "Nimmt ElevenLabs ab", davor: ansageEndet, letzte: elNimmtAb, ereignis: "abgehoben" },
];

for (const { fall, davor, letzte, ereignis } of LETZTE_MELDUNG)
  for (const { was, stoerung } of [...NICHT_LESBAR, VERBINDEN_NICHT_SPEICHERBAR])
    test(`9467: ${fall} und ist ${was}, bekommt Telnyx 503, und die erneute Zustellung verbindet beide Leitungen genau einmal, auch wenn danach beide Meldungen noch einmal kommen`, GRENZE, async (t) => {
      const callId = await anrufMitLaufenderAnsage(t);
      await davor(t, callId);
      const zustellung = letzte(callId);

      assert.equal(await stoerung(t, callId, () => stelleZu(zustellung)), HTTP_NICHT_ERREICHBAR, "ohne Datenbank darf Telnyx die Meldung nicht fuer erledigt halten");
      assert.deepEqual(wirkung(callId), ANSAGE_LAEUFT);

      await verarbeite(t, callId, { zustellung, ereignis });
      assert.deepEqual(wirkung(callId), verbunden(callId), "die erneute Zustellung muss den Angerufenen mit ElevenLabs verbinden");
      await pruefeOffenlegungEinmalImTranskript(callId);

      await davor(t, callId);
      await verarbeite(t, callId, { zustellung, ereignis });
      assert.deepEqual(wirkung(callId), verbunden(callId), "weitere Zustellungen duerfen nichts mehr ausloesen");
      await pruefeOffenlegungEinmalImTranskript(callId);
    });

test("9467: Nimmt ElevenLabs vor der Antwort auf die Wahl ab und laesst sich die Leitung nicht speichern, bekommt Telnyx 503, und die erneute Zustellung fuehrt zu genau einer Verbindung", GRENZE, async (t) => {
  const callId = await neuerAnruf();
  const halt = umgebung.attrappe.halteZurueck(istElWahl(callId));
  try {
    assert.equal(await stelleZu(abgehoben(callId)), HTTP_OK);
    await warteAuf(t, () => halt.angekommen.length === 1);
    const zustellung = elNimmtAb(callId);
    const leitungNichtSpeicherbar = schreibenScheitert({ tabelle: "call", spalte: "el_call_control_id", schluessel: "id" });
    assert.equal(await leitungNichtSpeicherbar(t, callId, () => stelleZu(zustellung)), HTTP_NICHT_ERREICHBAR);
    await verarbeite(t, callId, { zustellung, ereignis: "abgehoben" });
  } finally {
    halt.gibFrei();
  }
  await warteAuf(t, () => verarbeitet(callId, "abgehoben") === 2);
  await ansageEndet(t, callId);
  assert.deepEqual(wirkung(callId), verbunden(callId));
});

test("9467: Kommt jede Meldung zweimal gleichzeitig, gibt es trotzdem nur eine Ansage, eine Wahl zu ElevenLabs und eine Verbindung", GRENZE, async (t) => {
  const callId = await neuerAnruf();
  const zweimal = async (zustellung, ereignis, insgesamt) => {
    assert.deepEqual(await Promise.all([stelleZu(zustellung), stelleZu(zustellung)]), [HTTP_OK, HTTP_OK]);
    await warteAuf(t, () => verarbeitet(callId, ereignis) === insgesamt);
  };
  await zweimal(abgehoben(callId), "abgehoben", 2);
  await zweimal(ansageZuEnde(callId), "wiedergabe_ende", 2);
  await zweimal(elNimmtAb(callId), "abgehoben", 4);
  assert.deepEqual(wirkung(callId), verbunden(callId));
});

async function beendeterAnruf() {
  const callId = await neuerAnruf();
  await umgebung.srv.sql("UPDATE call SET status = 'failed', failure_reason = 'network', ended_at = now()::text WHERE id = $1", [callId]);
  return callId;
}

async function anrufMitAngenommenemElevenLabs(t) {
  const callId = await anrufMitLaufenderAnsage(t);
  await elevenLabsNimmtAb(t, callId);
  return callId;
}

const endetAuf = (aktion) => () => (pfad) => pfad.endsWith(`/actions/${aktion}`);
const OHNE_STOERUNG = (_t, _callId, lauf) => lauf();

for (const { fall, davor, melde, haelt, stoerung = OHNE_STOERUNG } of [
  { fall: "den Start der Ansage nach dem Abheben", davor: neuerAnruf, melde: abgehoben, haelt: endetAuf("playback_start") },
  { fall: "die Wahl zu ElevenLabs nach dem Abheben", davor: neuerAnruf, melde: abgehoben, haelt: istElWahl },
  { fall: "das Verbinden nach dem Ende der Ansage", davor: anrufMitAngenommenemElevenLabs, melde: ansageZuEnde, haelt: endetAuf("bridge") },
  { fall: "das Auflegen nach einer unvollstaendigen Ansage", davor: anrufMitLaufenderAnsage, melde: (callId) => ansageZuEnde(callId, "failed"), haelt: endetAuf("hangup") },
  {
    fall: "das Auflegen nach einem nicht speicherbaren Transkript",
    davor: anrufMitLaufenderAnsage,
    melde: ansageZuEnde,
    haelt: endetAuf("hangup"),
    stoerung: schreibenScheitert({ tabelle: "transcript_segment", schluessel: "call_id" }),
  },
  { fall: "das Auflegen einer Leitung, die sich nach dem Ende des Anrufs noch meldet", davor: beendeterAnruf, melde: abgehoben, haelt: endetAuf("hangup") },
])
  test(`9467: Beantwortet der Anbieter ${fall} noch nicht, bekommt Telnyx die 200 trotzdem sofort`, GRENZE, async (t) => {
    const callId = await davor(t);
    const halt = umgebung.attrappe.halteZurueck(haelt(callId));
    try {
      await stoerung(t, callId, async () => {
        assert.equal(await stelleZu(melde(callId)), HTTP_OK);
        assert.deepEqual(halt.abgebrochen, [], "die 200 kam erst, als Hermes das Warten auf den Anbieter aufgegeben hatte");
        await warteAuf(t, () => halt.angekommen.length > 0);
      });
    } finally {
      halt.gibFrei();
    }
  });

test("9467: Eine Meldung zu einem unbekannten Anruf bekommt 200, damit Telnyx sie nicht wiederholt", GRENZE, async () => {
  for (const melde of [abgehoben, ansageZuEnde, elNimmtAb]) assert.equal(await stelleZu(melde("call_9467_gibt_es_nicht")), HTTP_OK);
  assert.deepEqual((await umgebung.srv.sql(STATUS_SQL, ["call_9467_gibt_es_nicht"])).rows, []);
});
