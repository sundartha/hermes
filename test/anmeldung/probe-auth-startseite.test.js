import assert from "node:assert/strict";
import { test } from "node:test";

import { probeLaufen, STARTSEITE } from "../helpers/hermes-fuer-auth-probe.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const UMGELEITET = Object.freeze({ STARTSEITE_UMGELEITET: "ja" });
const NICHT_UMGELEITET = Object.freeze({ STARTSEITE_UMGELEITET: "nein" });
const AUF_WEBSITE = Object.freeze({ Location: "https://sundartha.com/" });
const AUF_FALSCHE_SEITE = Object.freeze({ Location: "https://app.sundartha.com/de/" });
const FALSCHES_ZIEL = "ABWEICHUNG (Ziel ist nicht die Startseite von sundartha.com)";

for (const { fall, angabe, status, kopf, befund, exit } of [
  { fall: "mit umgeleiteter Startseite 301 auf sundartha.com", angabe: UMGELEITET, status: 301, kopf: AUF_WEBSITE, befund: "OK", exit: 0 },
  { fall: "mit umgeleiteter Startseite 200", angabe: UMGELEITET, status: 200, kopf: {}, befund: "ABWEICHUNG", exit: 1 },
  { fall: "mit umgeleiteter Startseite 301 auf eine andere Seite", angabe: UMGELEITET, status: 301, kopf: AUF_FALSCHE_SEITE, befund: FALSCHES_ZIEL, exit: 1 },
  { fall: "ohne umgeleitete Startseite 200", angabe: NICHT_UMGELEITET, status: 200, kopf: {}, befund: "OK", exit: 0 },
  { fall: "ohne umgeleitete Startseite 301 auf sundartha.com", angabe: NICHT_UMGELEITET, status: 301, kopf: AUF_WEBSITE, befund: "ABWEICHUNG", exit: 1 },
  { fall: "ohne Angabe zur Startseite 200", angabe: {}, status: 200, kopf: {}, befund: "OK", exit: 0 },
  { fall: "ohne Angabe zur Startseite 301 auf sundartha.com", angabe: {}, status: 301, kopf: AUF_WEBSITE, befund: "ABWEICHUNG", exit: 1 },
]) {
  test(`Antwortet die Startseite in einer Umgebung ${fall}, meldet die Auth-Probe ${befund} und endet mit Exit ${exit}`, ZEITGRENZE, async (t) => {
    const probe = await probeLaufen(t, { angabe, abweichend: { [STARTSEITE]: status }, kopfzeilen: { [STARTSEITE]: kopf } });
    assert.deepEqual({ befund: probe.befunde.get(STARTSEITE), exit: probe.exit }, { befund, exit });
  });
}

test("Eine unbekannte Angabe zur Startseite bricht die Auth-Probe mit Exit 2 ab und die Meldung nennt die Einstellung", ZEITGRENZE, async (t) => {
  const { exit, stderr } = await probeLaufen(t, { angabe: { STARTSEITE_UMGELEITET: "vielleicht" } });
  assert.equal(exit, 2);
  assert.match(stderr, /ABBRUCH: .*STARTSEITE_UMGELEITET/);
});
