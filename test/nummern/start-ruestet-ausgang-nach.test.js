import assert from "node:assert/strict";
import { test } from "node:test";

import { TRUNK_BENUTZER, falscherSipBenutzer, vorhandenerAusgang } from "../gemeinsam/el-nummernkonto.js";
import { SIP_PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { BELEG, FRUEHER, MIT_TRUNK_ZUGANG, REPARATUR_AN, e164Von, eintrag, gleicheBeimStartAb, kennungVon, nummer } from "../gemeinsam/start-abgleich.js";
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

const eingang = (stelle, abweichung = {}) => ({ ...eintrag(stelle).inbound_trunk, ...abweichung });

for (const { fall, ausgang } of [
  { fall: "ohne Ausgang", ausgang: null },
  { fall: "mit dem Ausgang eines früheren Benutzers", ausgang: vorhandenerAusgang({ username: "frueherer-benutzer" }) },
]) {
  test(`Eine Nummer ${fall} bekommt beim Start unseren Ausgang, und ihr eingehender Teil bleibt samt wait_for_ack gleich`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { aenderungen, beiElevenLabs, ergebnis } = await gleicheBeimStartAb(t, {
      nummern: [nummer(1), nummer(2)],
      liste: [eintrag(1), eintrag(2, { outbound_trunk: ausgang, inbound_trunk: eingang(2, { wait_for_ack: true }) })],
      env: SCHREIBT_AUSGANG,
    });

    assert.deepEqual(aenderungen, [{ kennung: kennungVon(2), koerper: AUSGANG_GESCHICKT }]);
    assert.deepEqual(beiElevenLabs(kennungVon(2)).outbound_trunk, vorhandenerAusgang());
    assert.deepEqual(beiElevenLabs(kennungVon(2)).inbound_trunk, eingang(2, { wait_for_ack: true }));
    assert.match(ergebnis, /sweep fertig aktiv=2 belegt=2 .*ohne_ausgang=0\b/);
  });
}

test("Werden die Zugangsdaten erst später eingetragen, meldet der erste Start die Nummer ohne Ausgang, und der nächste rüstet sie nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { aenderungen, beiElevenLabs, ergebnis, starteErneut } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1)],
    liste: [eintrag(1, { outbound_trunk: null })],
    env: REPARATUR_AN,
  });
  assert.deepEqual(aenderungen, []);
  assert.match(ergebnis, /sweep fertig .*ohne_ausgang=1\b/);

  const zweitesErgebnis = await starteErneut(MIT_TRUNK_ZUGANG);

  assert.deepEqual(beiElevenLabs(kennungVon(1)).outbound_trunk, vorhandenerAusgang());
  assert.match(zweitesErgebnis, /sweep fertig .*ohne_ausgang=0\b/);
});

for (const { fall, env } of [
  { fall: "fehlen beide Zugangsdaten", env: {} },
  { fall: "ist nur ein neuer Benutzer ohne Passwort eingetragen", env: { TELNYX_SIP_TRUNK_USERNAME: "neuer-benutzer" } },
]) {
  test(`Eine Nummer behält ihren vorhandenen Ausgang und zählt als versorgt: ${fall}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { aenderungen, ergebnis } = await gleicheBeimStartAb(t, {
      nummern: [nummer(1)],
      liste: [eintrag(1)],
      env: { ...REPARATUR_AN, ...env },
    });

    assert.deepEqual(aenderungen, []);
    assert.match(ergebnis, /sweep fertig .*ohne_ausgang=0\b/);
  });
}

test("Der Start zählt auch Nummern ohne Registrierung und bei ElevenLabs nicht gefundene als Nummern ohne Ausgang", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { ergebnis } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1), nummer(2, { providerAgentPhoneNumberId: null }), nummer(3)],
    liste: [eintrag(1)],
    env: SCHREIBT_AUSGANG,
  });

  assert.match(ergebnis, /sweep fertig aktiv=3 .* ohne_registrierung=1 ohne_ausgang=2\b/);
});

for (const status of [500, 429]) {
  test(`Lehnt ElevenLabs den Ausgang mit ${status} ab, versucht Hermes es in diesem Start nicht noch einmal, nennt Nummer und Status ohne Zugangsdaten, und der Beleg des Eingangs bleibt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { aenderungen, protokoll, ergebnis, zeitpunktDesBelegs } = await gleicheBeimStartAb(t, {
      nummern: [nummer(1, BELEG)],
      liste: [eintrag(1, { outbound_trunk: null })],
      aenderungStatus: status,
      env: SCHREIBT_AUSGANG,
    });

    assert.deepEqual(aenderungen, [{ kennung: kennungVon(1), koerper: AUSGANG_GESCHICKT }]);
    assert.match(protokoll, new RegExp(`nummer_id=num_abgleich_1 .*status=${status}\\b`));
    assert.match(ergebnis, /sweep fertig aktiv=1 belegt=1 .*ohne_ausgang=1\b/);
    assert.equal(zeitpunktDesBelegs(1), FRUEHER);
    assert.ok(!protokoll.includes(TRUNK_BENUTZER), "der Benutzer steht im Protokoll");
    assert.ok(!protokoll.includes(SIP_PASSWORT_BEISPIEL), "das Passwort steht im Protokoll");
  });
}

test("Lässt sich eine Nummer nach dem Nachrüsten nicht lesen, zählt sie weiter als ohne Ausgang, und der Beleg des Eingangs bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { aenderungen, ergebnis, zeitpunktDesBelegs } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1, BELEG)],
    liste: [eintrag(1, { outbound_trunk: null })],
    nachlesenStatus: 503,
    env: SCHREIBT_AUSGANG,
  });

  assert.deepEqual(aenderungen, [{ kennung: kennungVon(1), koerper: AUSGANG_GESCHICKT }]);
  assert.match(ergebnis, /sweep fertig aktiv=1 belegt=1 .*ohne_ausgang=1\b/);
  assert.equal(zeitpunktDesBelegs(1), FRUEHER);
});

test("Fehlt einer Nummer der Ausgang und stimmt der SIP-Benutzer am Eingang nicht, ist nach einem Start beides richtig, und wait_for_ack bleibt an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { beiElevenLabs, ergebnis } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1)],
    liste: [eintrag(1, { outbound_trunk: null, inbound_trunk: eingang(1, { username: "falscher-sip-benutzer", wait_for_ack: true }) })],
    env: SCHREIBT_AUSGANG,
  });

  const { outbound_trunk: ausgang, inbound_trunk: eingangDanach } = beiElevenLabs(kennungVon(1));
  assert.deepEqual(ausgang, vorhandenerAusgang());
  assert.equal(eingangDanach.username, EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER);
  assert.equal(eingangDanach.wait_for_ack, true);
  assert.match(ergebnis, /sweep fertig aktiv=1 belegt=1 repariert=1 .*ohne_ausgang=0\b/);
});

test("Zeigt ElevenLabs am Eingang kein wait_for_ack, schickt Hermes beim Reparieren des Eingangs auch keines", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { aenderungen } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1)],
    liste: [eintrag(1, { outbound_trunk: null, ...falscherSipBenutzer(e164Von(1)) })],
    env: SCHREIBT_AUSGANG,
  });

  assert.deepEqual(aenderungen.map(({ koerper }) => koerper), [
    AUSGANG_GESCHICKT,
    {
      inbound_trunk_config: {
        credentials: { username: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER, password: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD },
        allowed_numbers: [e164Von(1)],
        allowed_addresses: ["0.0.0.0/0"],
      },
    },
  ]);
});

test("Gehört eine Registrierung einem anderen Agenten oder einer anderen Nummer, ändert Hermes sie nicht und zählt sie nur, wenn ihr der Ausgang fehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fremderAgent = { assigned_agent: { agent_id: "agent_fremd" } };
  const { aenderungen, ergebnis } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1), nummer(2), nummer(3)],
    liste: [
      eintrag(1, { ...fremderAgent, outbound_trunk: null }),
      eintrag(2, { phone_number: "+12025559999", outbound_trunk: null }),
      eintrag(3, fremderAgent),
    ],
    env: SCHREIBT_AUSGANG,
  });

  assert.deepEqual(aenderungen, []);
  assert.match(ergebnis, /sweep fertig aktiv=3 .*ohne_ausgang=2\b/);
});
