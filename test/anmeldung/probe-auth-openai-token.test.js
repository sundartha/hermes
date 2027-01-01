import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { env } from "node:process";
import { test } from "node:test";

import { hermesAntwortetWieErwartet, OPENAI_ADRESSE, PROBE_SKRIPT } from "../helpers/hermes-fuer-auth-probe.js";

const COMMIT = "abcdef1234567890";
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const BEFUND_ZEILE = /^\S+ +([A-Z]+) +(\/\S*) +\S+ +\d{3} +\S+ +(.+)$/;

async function probeLaufen(t, { angabe = {}, abweichend }) {
  const url = await hermesAntwortetWieErwartet(t, { commit: COMMIT, abweichend });
  const { exit, stdout, stderr } = await new Promise((fertig) => {
    execFile("bash", [PROBE_SKRIPT, url, COMMIT], { env: { PATH: env.PATH, ...angabe } }, (fehler, standard, meldungen) =>
      fertig({ exit: fehler?.code ?? 0, stdout: standard, stderr: meldungen }),
    );
  });
  const treffer = stdout.split("\n").map((zeile) => BEFUND_ZEILE.exec(zeile)).filter(Boolean);
  const befunde = new Map(treffer.map(([, methode, pfad, befund]) => [`${methode} ${pfad}`, befund]));
  return { exit, befunde, stderr };
}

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
