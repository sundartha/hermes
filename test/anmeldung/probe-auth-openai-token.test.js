import assert from "node:assert/strict";
import { test } from "node:test";

import { OPENAI_ADRESSE, probeLaufen } from "../helpers/hermes-fuer-auth-probe.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });

for (const { umgebung, angabe, status, befund, exit } of [
  { umgebung: "mit gesetztem OpenAI-Token", angabe: { OPENAI_TOKEN_GESETZT: "ja" }, status: 200, befund: "OK", exit: 0 },
  { umgebung: "mit gesetztem OpenAI-Token", angabe: { OPENAI_TOKEN_GESETZT: "ja" }, status: 404, befund: "ABWEICHUNG", exit: 1 },
  { umgebung: "ohne OpenAI-Token", angabe: { OPENAI_TOKEN_GESETZT: "nein" }, status: 404, befund: "OK", exit: 0 },
  { umgebung: "ohne Angabe zum OpenAI-Token", angabe: {}, status: 404, befund: "OK", exit: 0 },
  { umgebung: "ohne Angabe zum OpenAI-Token", angabe: {}, status: 200, befund: "ABWEICHUNG", exit: 1 },
]) {
  test(`Antwortet die OpenAI-Adresse in einer Umgebung ${umgebung} mit ${status}, meldet die Auth-Probe ${befund} und endet mit Exit ${exit}`, ZEITGRENZE, async (t) => {
    const probe = await probeLaufen(t, { angabe, abweichend: { [OPENAI_ADRESSE]: status } });
    assert.deepEqual({ befund: probe.befunde.get(OPENAI_ADRESSE), exit: probe.exit }, { befund, exit });
  });
}

test("Steht in einer Umgebung mit gesetztem OpenAI-Token eine geschützte Adresse offen, meldet die Auth-Probe genau diese und endet rot", ZEITGRENZE, async (t) => {
  const { exit, befunde } = await probeLaufen(t, {
    angabe: { OPENAI_TOKEN_GESETZT: "ja" },
    abweichend: { [OPENAI_ADRESSE]: 200, "GET /api/state": 200 },
  });
  const beanstandet = [...befunde].filter(([, befund]) => befund !== "OK");
  assert.deepEqual({ exit, beanstandet }, { exit: 1, beanstandet: [["GET /api/state", "OFFEN (antwortet ohne Sitzung)"]] });
});

test("Eine unbekannte Angabe zum OpenAI-Token bricht die Auth-Probe mit Exit 2 ab und die Meldung nennt die Einstellung", ZEITGRENZE, async (t) => {
  const { exit, stderr } = await probeLaufen(t, { angabe: { OPENAI_TOKEN_GESETZT: "vielleicht" } });
  assert.equal(exit, 2);
  assert.match(stderr, /ABBRUCH: .*OPENAI_TOKEN_GESETZT/);
});
