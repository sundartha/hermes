import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { ausrollen } from "../../tools/deploy-weg/ausrollen.mjs";
import { einstellungenLesen } from "../../tools/deploy-weg/einstellungen.mjs";
import { ausrollenUmgebung, repositoryAufGithub } from "../helpers/github-fuer-ausrollen.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });

function testuhr() {
  let jetzt = 0;
  return {
    jetzt: () => jetzt,
    warten: async (ms) => {
      jetzt += ms;
    },
  };
}

for (const [fall, healthz] of [
  ["nicht antwortet", [503, {}]],
  ["keinen gültigen Commit meldet", [200, { ok: true, commit: "unbekannt" }]],
]) {
  test(`Ein geprüfter Commit von master darf nicht in die Produktion, wenn die Produktion ${fall}`, ZEITGRENZE, async (t) => {
    const github = repositoryAufGithub(t);
    const commit = github.commit();
    const zeilen = [];
    const ausgabe = ausgabeAnlegen((zeile) => zeilen.push(zeile));
    const umgebung = await ausrollenUmgebung(t, { github, laeufe: [{ commit, art: "gruen" }], healthz });
    const erlaubt = await ausrollen({ einstellungen: einstellungenLesen("ausrollen", umgebung, ausgabe), commit, ausgabe, uhr: testuhr() });
    const protokoll = zeilen.join("\n");
    assert.equal(erlaubt, false, protokoll);
    assert.match(protokoll, /Produktion/);
    assert.doesNotMatch(protokoll, /darf in die Produktion/);
  });
}
