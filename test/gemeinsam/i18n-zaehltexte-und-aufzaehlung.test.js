import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { localeFor } from "../../src/i18n/locales.ts";
import { captureToolHandlers } from "./werkzeug-registrierung.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";

let gateway;
let antwort;

before(async () => {
  gateway = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(antwort));
    });
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  process.env.GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
});

after(async () => {
  delete process.env.GATEWAY_URL;
  await new Promise((resolve) => gateway.close(resolve));
});

async function werkzeugText(name, args) {
  const werkzeuge = captureToolHandlers(mitTexterzeugung({ identity: null, scopedTenant: "tenant_zaehltexte", language: "de", consultAllowed: true }));
  const ergebnis = await werkzeuge.get(name)(args);
  return ergebnis.content[0].text;
}

const ANGABEN = [
  [1, "1 detail passed on to the call."],
  [2, "2 details passed on to the call."],
];

for (const [anzahl, erwartet] of ANGABEN) {
  test(`answer_consult mit ${anzahl} uebernommenen Angaben: englischer Text im Singular oder Plural`, async () => {
    antwort = { accepted: true, merged_facts: anzahl };
    assert.equal(await werkzeugText("answer_consult", { call_id: "call_1", event_id: "c0", answers: ["Bello"] }), erwartet);
  });
}

test("get_agent_status bei 42 Prozent Nutzung: englische Nutzungszeile mit Prozentwert", async () => {
  antwort = {
    agent: { number: "+4930123", owner: "Firma" },
    usage: { calls: 3, planUsagePercent: 42 },
    settings: { allowSummaries: true, allowPersonalData: false, allowBankData: false },
    ...STATUSFELDER,
  };
  const zeilen = (await werkzeugText("get_agent_status", { language: "en" })).split("\n");
  assert.ok(zeilen.includes("Monthly usage: 42% of your included minutes"), zeilen.join("\n"));
});

const ERLAUBT = [
  ["de", ["A"], "Darf A weitergeben"],
  ["de", ["A", "B"], "Darf A und B weitergeben"],
  ["de", ["A", "B", "C"], "Darf A, B und C weitergeben"],
  ["en", ["A", "B", "C"], "May share A, B and C"],
  ["fr", ["A", "B", "C"], "Peut partager A, B et C"],
];

for (const [sprache, eintraege, erwartet] of ERLAUBT) {
  test(`permissionsAllowed(${sprache}, ${eintraege.length}): Aufzaehlung mit letztem Verbinder`, () => {
    assert.equal(localeFor(sprache).statusAnsicht.permissionsAllowed(eintraege), erwartet);
  });
}
