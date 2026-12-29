import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { antwortVon, beschreibeBefunde, ladeFassung, pruefeAntwort } from "./anbieter-pruefung.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import {
  antworteMit,
  starteEmpfaenger,
  starteErsatz,
  telnyxSignaturGueltig,
  waehleAngerufenen,
  waehleElBein,
  ZUGANGS_KOPF,
} from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_FEHLER = 500;
const LAUFENDES_GESPRAECH_MS = 600_000;
const HALBE_FEHLERQUOTE = 50;
const ANRUFE_HOECHSTENS = 40;
const VERSUCHE_HOECHSTENS = 60;
const AGENT_ID = "agent_ersatz_auflegen";
const VON = "+4930555000303";
const ZIEL = "+4915112340779";
const BINDUNGS_TOKEN = "bindung-ersatz-auflegen";
const AUFLEGEN_VORLAGE = "/v2/calls/{call_control_id}/actions/hangup";

const SCHON_BEENDET = Object.freeze({ code: "90018", title: "Call has already ended" });
const UNBEKANNT = Object.freeze({ code: "90015", title: "Invalid Call Control ID" });

const angerufener = (callId) => `cc_callee_${callId}`;
const elevenLabs = (callId) => `cc_el_${callId}`;
const LEITUNGEN = Object.freeze([
  { name: "zum Angerufenen", kennung: angerufener, andere: elevenLabs, betrag: "0.0421", abfrage: { callId: "a" } },
  { name: "zu ElevenLabs", kennung: elevenLabs, andere: angerufener, betrag: "0.0012", abfrage: { callId: "a", bein: "el" } },
]);

async function starteWelt(t, einstellungen = {}) {
  const hermes = await starteEmpfaenger(t, (meldung, antwort) => antworteMit(antwort, HTTP_OK));
  const starte = () =>
    starteErsatz(
      t,
      { HERMES_ADRESSE: hermes.url, ELEVENLABS_AGENT_ID: AGENT_ID },
      { gespraechMs: LAUFENDES_GESPRAECH_MS, ...einstellungen },
    );
  return { t, hermes, starte, ersatz: await starte() };
}

const meldungenVon = ({ hermes }, ereignis, kennung) =>
  hermes.meldungen().filter((meldung) => meldung.ereignis === ereignis && meldung.bein === kennung);
const auflegungen = (welt, kennung) => meldungenVon(welt, "call.hangup", kennung).length;

const warteAuf = (welt, ereignis, kennung) =>
  warteAufMeldungen(welt.t, welt.hermes, {
    worauf: `${ereignis} für ${kennung}`,
    bedingung: () => meldungenVon(welt, ereignis, kennung).length > 0,
  });

const waehleNurAngerufenen = ({ ersatz }, callId) =>
  waehleAngerufenen(ersatz, { callId, von: VON, ziel: ZIEL });
const waehleElevenLabs = ({ ersatz }, callId) =>
  waehleElBein(ersatz, {
    callId,
    von: VON,
    agentId: AGENT_ID,
    token: BINDUNGS_TOKEN,
    webhookUrl: `http://hermes.invalid/voice/vorspann?callId=${callId}&bein=el`,
  });

async function starteGespraech(welt, callId) {
  await waehleNurAngerufenen(welt, callId);
  await waehleElevenLabs(welt, callId);
  await warteAuf(welt, "call.answered", elevenLabs(callId));
}

async function legeAuf({ ersatz }, kennung) {
  const antwort = await antwortVon(
    await ersatz.hole(AUFLEGEN_VORLAGE.replace("{call_control_id}", kennung), {
      method: "POST",
      headers: { "content-type": "application/json", ...ZUGANGS_KOPF },
      body: "{}",
    }),
  );
  return { ...antwort, koerper: JSON.parse(antwort.text) };
}

function erwarteErfolg(antwort, fall) {
  assert.equal(antwort.status, HTTP_OK, `${fall}: antwortet 200, bekam ${antwort.text}`);
  assert.equal(antwort.koerper.data?.result, "ok", `${fall}: meldet data.result ok`);
}

function erwarteFehler(antwort, { code, title }, fall) {
  const [fehler] = antwort.koerper.errors ?? [];
  assert.deepEqual(
    { status: antwort.status, code: fehler?.code, title: fehler?.title },
    { status: HTTP_NICHT_VERARBEITBAR, code, title },
    `${fall}: antwortet wie Telnyx mit ${code} "${title}", bekam ${antwort.status} ${antwort.text}`,
  );
}

async function warteBisFruehereMeldungenDaSind(welt) {
  const kennung = angerufener("schluss");
  await waehleNurAngerufenen(welt, "schluss");
  await warteAuf(welt, "call.answered", kennung);
  erwarteErfolg(await legeAuf(welt, kennung), "Auflegen des Schlussanrufs");
  await warteAuf(welt, "call.hangup", kennung);
}

for (const { name, kennung, andere } of LEITUNGEN) {
  test(
    `ERSATZ-AUFLEGEN-1: Auflegen der laufenden Leitung ${name} antwortet 200, Hermes bekommt genau ein call.hangup für sie und keins für die andere`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const welt = await starteWelt(t);
      await starteGespraech(welt, "a");
      erwarteErfolg(await legeAuf(welt, kennung("a")), `erstes Auflegen der Leitung ${name}`);
      await warteAuf(welt, "call.hangup", kennung("a"));
      await warteBisFruehereMeldungenDaSind(welt);
      assert.equal(auflegungen(welt, kennung("a")), 1, "genau ein call.hangup je Auflegen");
      assert.equal(auflegungen(welt, andere("a")), 0, "die andere Leitung läuft weiter");
    },
  );

  test(
    `ERSATZ-AUFLEGEN-2: zweites Auflegen der Leitung ${name} antwortet 422 mit 90018 ohne weiteres call.hangup, die andere Leitung lässt sich noch auflegen`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const welt = await starteWelt(t);
      await starteGespraech(welt, "a");
      erwarteErfolg(await legeAuf(welt, kennung("a")), `erstes Auflegen der Leitung ${name}`);
      const zweites = await legeAuf(welt, kennung("a"));
      erwarteFehler(zweites, SCHON_BEENDET, `zweites Auflegen der Leitung ${name}`);
      erwarteErfolg(await legeAuf(welt, andere("a")), "Auflegen der anderen, laufenden Leitung");
      await warteAuf(welt, "call.hangup", andere("a"));
      await warteBisFruehereMeldungenDaSind(welt);
      assert.equal(auflegungen(welt, kennung("a")), 1, "kein zweites call.hangup");
      assert.equal(auflegungen(welt, andere("a")), 1, "ein eigenes call.hangup je Leitung");
    },
  );

  test(
    `ERSATZ-AUFLEGEN-4: scheitert das Auflegen der Leitung ${name} an einem erfundenen Fehler, läuft sie weiter, und der nächste gelungene Versuch beendet sie`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const welt = await starteWelt(t, { fehlerquote: HALBE_FEHLERQUOTE });
      const gescheitert = await kennungMitGescheitertemAuflegen(welt, kennung);
      assert.equal(auflegungen(welt, gescheitert), 0, "ein gescheitertes Auflegen beendet nichts");
      const gelungen = await wiederholeBeiFehler(() => legeAuf(welt, gescheitert));
      erwarteErfolg(gelungen, `erneutes Auflegen der Leitung ${name} nach erfundenem Fehler`);
      await warteAuf(welt, "call.hangup", gescheitert);
      assert.equal(auflegungen(welt, gescheitert), 1, "genau ein call.hangup nach dem Erfolg");
    },
  );
}

for (const { name, kennung, andere, betrag, abfrage } of LEITUNGEN) {
  test(
    `ERSATZ-AUFLEGEN-6: nach dem Auflegen der Leitung ${name} meldet der Ersatz wie Telnyx genau einmal deren Kosten von ${betrag} USD an die Adresse dieser Leitung`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const welt = await starteWelt(t);
      const { text: schluessel } = await antwortVon(await welt.ersatz.hole("/ersatz/telnyx-schluessel"));
      await starteGespraech(welt, "a");
      erwarteErfolg(await legeAuf(welt, kennung("a")), `Auflegen der Leitung ${name}`);
      await warteAuf(welt, "call.cost", kennung("a"));
      await warteBisFruehereMeldungenDaSind(welt);
      await warteAuf(welt, "call.cost", angerufener("schluss"));

      const kosten = meldungenVon(welt, "call.cost", kennung("a"));
      assert.equal(kosten.length, 1, "genau eine Kostenmeldung je aufgelegter Leitung");
      const [meldung] = kosten;
      const { status, total_cost: gesamt, cost_parts: teile } = meldung.daten.data.payload;
      assert.deepEqual({ status, gesamt }, { status: "success", gesamt: betrag }, "Status und Betrag der Meldung");
      assert.deepEqual([...new Set(teile.map(({ currency }) => currency))], ["USD"], "jeder Teilbetrag ist in USD");
      assert.deepEqual({ pfad: meldung.pfad, abfrage: meldung.abfrage }, { pfad: "/voice/vorspann", abfrage }, "Adresse der Leitung");
      assert.ok(telnyxSignaturGueltig(schluessel.trim(), meldung), "die Kostenmeldung ist gültig signiert");
      const zurLeitung = welt.hermes.meldungen().filter(({ bein }) => bein === kennung("a"));
      const folge = zurLeitung.map(({ ereignis }) => ereignis);
      assert.deepEqual(folge.slice(-2), ["call.hangup", "call.cost"], "erst das Auflegen, dann die Kosten");
      assert.deepEqual(meldungenVon(welt, "call.cost", andere("a")), [], "die andere Leitung läuft weiter und kostet noch nichts");
    },
  );
}

async function wiederholeBeiFehler(anfrage) {
  for (let versuch = 0; versuch < VERSUCHE_HOECHSTENS; versuch += 1) {
    const antwort = await anfrage();
    if (antwort.status !== HTTP_FEHLER) return antwort;
  }
  return assert.fail(`${VERSUCHE_HOECHSTENS} Versuche nacheinander antworteten 500`);
}

const waehleTrotzFehlern = ({ ersatz }, koerper) =>
  wiederholeBeiFehler(async () =>
    antwortVon(
      await ersatz.hole("/v2/calls", {
        method: "POST",
        headers: { "content-type": "application/json", ...ZUGANGS_KOPF },
        body: JSON.stringify({ from: VON, ...koerper }),
      }),
    ),
  );

async function kennungMitGescheitertemAuflegen(welt, kennung) {
  for (let nummer = 0; nummer < ANRUFE_HOECHSTENS; nummer += 1) {
    const callId = `f${nummer}`;
    await waehleTrotzFehlern(welt, { command_id: `vorspann-${callId}`, to: ZIEL });
    await waehleTrotzFehlern(welt, { command_id: `vorspann-${callId}-el`, to: `sip:${AGENT_ID}` });
    await warteAuf(welt, "call.answered", elevenLabs(callId));
    if ((await legeAuf(welt, kennung(callId))).status === HTTP_FEHLER) return kennung(callId);
  }
  return assert.fail(`bei ${ANRUFE_HOECHSTENS} Anrufen scheiterte kein erstes Auflegen mit 500`);
}

test(
  "ERSATZ-AUFLEGEN-2b: endet das Gespräch bei ElevenLabs, antwortet das Auflegen beider Leitungen 422 mit 90018 ohne weiteres call.hangup",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const welt = await starteWelt(t);
    await starteGespraech(welt, "a");
    const geloescht = await welt.ersatz.hole("/v1/convai/conversations/conv_a", {
      method: "DELETE",
      headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT },
    });
    await geloescht.arrayBuffer();
    assert.equal(geloescht.status, HTTP_OK, "DELETE des laufenden Gesprächs antwortet 200");
    for (const { kennung } of LEITUNGEN) await warteAuf(welt, "call.hangup", kennung("a"));
    for (const { name, kennung } of LEITUNGEN)
      erwarteFehler(await legeAuf(welt, kennung("a")), SCHON_BEENDET, `Leitung ${name}`);
    await warteBisFruehereMeldungenDaSind(welt);
    for (const { name, kennung } of LEITUNGEN)
      assert.equal(auflegungen(welt, kennung("a")), 1, `ein call.hangup für die Leitung ${name}`);
  },
);

test(
  "ERSATZ-AUFLEGEN-3: Auflegen einer unbekannten Kennung antwortet 422 mit 90015, ohne Meldung an Hermes und ohne Eintrag unter unbekanntePfade",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const welt = await starteWelt(t);
    for (const kennung of [angerufener("nie"), elevenLabs("nie"), "fremd"])
      erwarteFehler(await legeAuf(welt, kennung), UNBEKANNT, `nie gewählte Kennung ${kennung}`);
    await warteBisFruehereMeldungenDaSind(welt);
    assert.deepEqual(
      welt.hermes.meldungen().filter((meldung) => meldung.bein !== angerufener("schluss")),
      [],
      "Hermes erfährt vom Auflegen einer unbekannten Kennung nichts",
    );
    assert.deepEqual((await welt.ersatz.status()).unbekanntePfade, [], "Auflegen ist umgesetzt");
  },
);

test(
  "ERSATZ-AUFLEGEN-3b: ist nur der Angerufene gewählt, ist die Leitung zu ElevenLabs unbekannt (90015), und die zum Angerufenen läuft weiter",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const welt = await starteWelt(t);
    await waehleNurAngerufenen(welt, "a");
    await warteAuf(welt, "call.answered", angerufener("a"));
    erwarteFehler(await legeAuf(welt, elevenLabs("a")), UNBEKANNT, "nie gewählte Leitung");
    erwarteErfolg(await legeAuf(welt, angerufener("a")), "Auflegen der gewählten Leitung");
    await warteAuf(welt, "call.hangup", angerufener("a"));
    await warteBisFruehereMeldungenDaSind(welt);
    assert.equal(auflegungen(welt, elevenLabs("a")), 0, "kein call.hangup ohne Leitung");
  },
);

test(
  "ERSATZ-AUFLEGEN-3c: nach einem Neustart des Ersatz-Servers sind vorher laufende Leitungen unbekannt (90015)",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const welt = await starteWelt(t);
    await starteGespraech(welt, "a");
    await welt.ersatz.stoppe();
    const danach = { ...welt, ersatz: await welt.starte() };
    for (const { name, kennung } of LEITUNGEN)
      erwarteFehler(await legeAuf(danach, kennung("a")), UNBEKANNT, `Leitung ${name}`);
    await warteBisFruehereMeldungenDaSind(danach);
    for (const { name, kennung } of LEITUNGEN)
      assert.equal(auflegungen(danach, kennung("a")), 0, `kein call.hangup, Leitung ${name}`);
  },
);

test(
  "ERSATZ-AUFLEGEN-5: beide Fehlerantworten beim Auflegen haben das Format aus der Beschreibung von Telnyx",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const welt = await starteWelt(t);
    const fassung = ladeFassung("telnyx");
    await starteGespraech(welt, "a");
    await legeAuf(welt, angerufener("a"));
    for (const [fehler, kennung] of [
      [SCHON_BEENDET, angerufener("a")],
      [UNBEKANNT, angerufener("nie")],
    ]) {
      const antwort = await legeAuf(welt, kennung);
      erwarteFehler(antwort, fehler, `Auflegen von ${kennung}`);
      const befunde = pruefeAntwort({
        fassung,
        methode: "POST",
        vorlage: AUFLEGEN_VORLAGE,
        ...antwort,
      });
      assert.deepEqual(befunde, [], `${fehler.code}: ${beschreibeBefunde(befunde)}`);
    }
  },
);
