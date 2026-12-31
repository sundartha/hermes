import assert from "node:assert/strict";
import { test } from "node:test";

import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { TRUNK_BENUTZER, falscherSipBenutzer, vorhandenerAusgang } from "../gemeinsam/el-nummernkonto.js";
import { SIP_PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { BELEG, FRUEHER, MIT_TRUNK_ZUGANG, REPARATUR_AN, e164Von, eintrag, gleicheNummernAb, kennungVon, nummer } from "../gemeinsam/start-abgleich.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";

const ZEITGRENZE_MS = 120_000;
const SCHREIBT_AUSGANG = { ...REPARATUR_AN, ...MIT_TRUNK_ZUGANG };
const AUSGANG_GESCHICKT = {
  outbound_trunk_config: {
    address: "sip.telnyx.com",
    transport: "tcp",
    media_encryption: "disabled",
    enabled_codecs: ["PCMU/8000"],
    credentials: { username: TRUNK_BENUTZER, password: SIP_PASSWORT_BEISPIEL },
  },
};

const NUMMER = Object.freeze({
  VOLLSTAENDIG: 1,
  OHNE_AUSGANG: 2,
  AUSGANG_EINES_FRUEHEREN: 3,
  OHNE_REGISTRIERUNG: 4,
  NICHT_GEFUNDEN: 5,
  AENDERUNG_ABGELEHNT: 6,
  DANACH_NICHT_LESBAR: 7,
  AUCH_EINGANG_FALSCH: 8,
  EINGANG_FALSCH_OHNE_WAIT_FOR_ACK: 9,
  FREMDER_AGENT_OHNE_AUSGANG: 10,
  FREMDE_NUMMER_OHNE_AUSGANG: 11,
  FREMDER_AGENT_MIT_AUSGANG: 12,
});
const BELEGT = ["VOLLSTAENDIG", "OHNE_AUSGANG", "AUSGANG_EINES_FRUEHEREN", "AENDERUNG_ABGELEHNT", "DANACH_NICHT_LESBAR", "AUCH_EINGANG_FALSCH", "EINGANG_FALSCH_OHNE_WAIT_FOR_ACK"];
const EINGANG_REPARIERT = ["AUCH_EINGANG_FALSCH", "EINGANG_FALSCH_OHNE_WAIT_FOR_ACK"];
const NICHT_REGISTRIERT = ["OHNE_REGISTRIERUNG"];
const BLEIBEN_OHNE_AUSGANG = ["OHNE_REGISTRIERUNG", "NICHT_GEFUNDEN", "AENDERUNG_ABGELEHNT", "DANACH_NICHT_LESBAR", "FREMDER_AGENT_OHNE_AUSGANG", "FREMDE_NUMMER_OHNE_AUSGANG"];

const FREMDER_AGENT = Object.freeze({ assigned_agent: { agent_id: "agent_fremd" } });

const eingang = (stelle, abweichung = {}) => ({ ...eintrag(stelle).inbound_trunk, ...abweichung });

const lauf = await gleicheNummernAb(dateiKontext(), {
  nummern: [
    nummer(NUMMER.VOLLSTAENDIG),
    nummer(NUMMER.OHNE_AUSGANG),
    nummer(NUMMER.AUSGANG_EINES_FRUEHEREN),
    nummer(NUMMER.OHNE_REGISTRIERUNG, { providerAgentPhoneNumberId: null }),
    nummer(NUMMER.NICHT_GEFUNDEN),
    nummer(NUMMER.AENDERUNG_ABGELEHNT, BELEG),
    nummer(NUMMER.DANACH_NICHT_LESBAR, BELEG),
    nummer(NUMMER.AUCH_EINGANG_FALSCH),
    nummer(NUMMER.EINGANG_FALSCH_OHNE_WAIT_FOR_ACK),
    nummer(NUMMER.FREMDER_AGENT_OHNE_AUSGANG),
    nummer(NUMMER.FREMDE_NUMMER_OHNE_AUSGANG),
    nummer(NUMMER.FREMDER_AGENT_MIT_AUSGANG),
  ],
  liste: [
    eintrag(NUMMER.VOLLSTAENDIG),
    eintrag(NUMMER.OHNE_AUSGANG, { outbound_trunk: null, inbound_trunk: eingang(NUMMER.OHNE_AUSGANG, { wait_for_ack: true }) }),
    eintrag(NUMMER.AUSGANG_EINES_FRUEHEREN, {
      outbound_trunk: vorhandenerAusgang({ username: "frueherer-benutzer" }),
      inbound_trunk: eingang(NUMMER.AUSGANG_EINES_FRUEHEREN, { wait_for_ack: true }),
    }),
    eintrag(NUMMER.AENDERUNG_ABGELEHNT, { outbound_trunk: null }),
    eintrag(NUMMER.DANACH_NICHT_LESBAR, { outbound_trunk: null }),
    eintrag(NUMMER.AUCH_EINGANG_FALSCH, {
      outbound_trunk: null,
      inbound_trunk: eingang(NUMMER.AUCH_EINGANG_FALSCH, { username: "falscher-sip-benutzer", wait_for_ack: true }),
    }),
    eintrag(NUMMER.EINGANG_FALSCH_OHNE_WAIT_FOR_ACK, { outbound_trunk: null, ...falscherSipBenutzer(e164Von(NUMMER.EINGANG_FALSCH_OHNE_WAIT_FOR_ACK)) }),
    eintrag(NUMMER.FREMDER_AGENT_OHNE_AUSGANG, { ...FREMDER_AGENT, outbound_trunk: null }),
    eintrag(NUMMER.FREMDE_NUMMER_OHNE_AUSGANG, { phone_number: "+12025559999", outbound_trunk: null }),
    eintrag(NUMMER.FREMDER_AGENT_MIT_AUSGANG, FREMDER_AGENT),
  ],
  statusJeKennung: {
    [kennungVon(NUMMER.AENDERUNG_ABGELEHNT)]: { aendern: 500 },
    [kennungVon(NUMMER.DANACH_NICHT_LESBAR)]: { nachlesen: 503 },
  },
  env: SCHREIBT_AUSGANG,
});

const aenderungenAn = (stelle) => lauf.aenderungen.filter(({ kennung }) => kennung === kennungVon(stelle)).map(({ koerper }) => koerper);

const ZAEHLER = ["aktiv", "belegt", "repariert", "ohne_registrierung", "ohne_ausgang"];
const zahlenIn = (ergebniszeile) => Object.fromEntries(ZAEHLER.map((name) => [name, Number(new RegExp(`\\b${name}=(\\d+)\\b`).exec(ergebniszeile)?.[1])]));

test("Die Ergebniszeile des Laufs, an der der Betrieb die Umstellung des Anrufwegs festmacht, zählt jede Nummer richtig", () => {
  assert.match(lauf.ergebnis, /sweep fertig /);
  assert.deepEqual(zahlenIn(lauf.ergebnis), {
    aktiv: Object.keys(NUMMER).length,
    belegt: BELEGT.length,
    repariert: EINGANG_REPARIERT.length,
    ohne_registrierung: NICHT_REGISTRIERT.length,
    ohne_ausgang: BLEIBEN_OHNE_AUSGANG.length,
  }, lauf.ergebnis);
});

test("Eine vollständig eingerichtete Nummer ändert Hermes nicht", () => {
  assert.deepEqual(aenderungenAn(NUMMER.VOLLSTAENDIG), []);
});

for (const { fall, stelle } of [
  { fall: "ohne Ausgang", stelle: NUMMER.OHNE_AUSGANG },
  { fall: "mit dem Ausgang eines früheren Benutzers", stelle: NUMMER.AUSGANG_EINES_FRUEHEREN },
]) {
  test(`Eine Nummer ${fall} bekommt beim nächsten Lauf unseren Ausgang, und ihr eingehender Teil bleibt samt wait_for_ack gleich`, () => {
    assert.deepEqual(aenderungenAn(stelle), [AUSGANG_GESCHICKT]);
    assert.deepEqual(lauf.beiElevenLabs(kennungVon(stelle)).outbound_trunk, vorhandenerAusgang());
    assert.deepEqual(lauf.beiElevenLabs(kennungVon(stelle)).inbound_trunk, eingang(stelle, { wait_for_ack: true }));
  });
}

test("Lehnt ElevenLabs den Ausgang mit 500 ab, versucht Hermes es in diesem Lauf nicht noch einmal, der Beleg des Eingangs bleibt, und die Zugangsdaten stehen nicht im Protokoll", () => {
  assert.deepEqual(aenderungenAn(NUMMER.AENDERUNG_ABGELEHNT), [AUSGANG_GESCHICKT]);
  assert.equal(lauf.zeitpunktDesBelegs(NUMMER.AENDERUNG_ABGELEHNT), FRUEHER);
  assert.ok(!lauf.protokoll.includes(TRUNK_BENUTZER), "der Benutzer steht im Protokoll");
  assert.ok(!lauf.protokoll.includes(SIP_PASSWORT_BEISPIEL), "das Passwort steht im Protokoll");
});

test("Lässt sich eine Nummer nach dem Nachrüsten nicht lesen, bleibt der Beleg des Eingangs", () => {
  assert.deepEqual(aenderungenAn(NUMMER.DANACH_NICHT_LESBAR), [AUSGANG_GESCHICKT]);
  assert.equal(lauf.zeitpunktDesBelegs(NUMMER.DANACH_NICHT_LESBAR), FRUEHER);
});

test("Fehlt einer Nummer der Ausgang und stimmt der SIP-Benutzer am Eingang nicht, ist nach einem Lauf beides richtig, und wait_for_ack bleibt an", () => {
  const { outbound_trunk: ausgang, inbound_trunk: eingangDanach } = lauf.beiElevenLabs(kennungVon(NUMMER.AUCH_EINGANG_FALSCH));

  assert.deepEqual(ausgang, vorhandenerAusgang());
  assert.equal(eingangDanach.username, EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER);
  assert.equal(eingangDanach.wait_for_ack, true);
});

test("Zeigt ElevenLabs am Eingang kein wait_for_ack, schickt Hermes beim Reparieren des Eingangs auch keines", () => {
  const stelle = NUMMER.EINGANG_FALSCH_OHNE_WAIT_FOR_ACK;

  assert.deepEqual(aenderungenAn(stelle), [
    AUSGANG_GESCHICKT,
    {
      inbound_trunk_config: {
        credentials: { username: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER, password: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD },
        allowed_numbers: [e164Von(stelle)],
        allowed_addresses: ["0.0.0.0/0"],
      },
    },
  ]);
});

test("Gehört eine Registrierung einem anderen Agenten oder einer anderen Nummer, ändert Hermes sie nicht", () => {
  const fremde = [NUMMER.FREMDER_AGENT_OHNE_AUSGANG, NUMMER.FREMDE_NUMMER_OHNE_AUSGANG, NUMMER.FREMDER_AGENT_MIT_AUSGANG];

  assert.deepEqual(fremde.flatMap(aenderungenAn), []);
});

test("Werden die Zugangsdaten erst später eingetragen, bleibt ein vorhandener Ausgang bis dahin, der erste Lauf zählt nur die Nummer ohne Ausgang, und der nächste rüstet beide nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ausgangEinesFrueheren = vorhandenerAusgang({ username: "frueherer-benutzer" });
  const { aenderungen, beiElevenLabs, ergebnis, starteErneut } = await gleicheNummernAb(t, {
    nummern: [nummer(1), nummer(2)],
    liste: [eintrag(1, { outbound_trunk: null }), eintrag(2, { outbound_trunk: ausgangEinesFrueheren })],
    env: REPARATUR_AN,
  });
  assert.deepEqual(aenderungen, []);
  assert.deepEqual(beiElevenLabs(kennungVon(2)).outbound_trunk, ausgangEinesFrueheren);
  assert.equal(zahlenIn(ergebnis).ohne_ausgang, 1, ergebnis);

  const zweitesErgebnis = await starteErneut(MIT_TRUNK_ZUGANG);

  assert.deepEqual([1, 2].map((stelle) => beiElevenLabs(kennungVon(stelle)).outbound_trunk), [vorhandenerAusgang(), vorhandenerAusgang()]);
  assert.equal(zahlenIn(zweitesErgebnis).ohne_ausgang, 0, zweitesErgebnis);
});
