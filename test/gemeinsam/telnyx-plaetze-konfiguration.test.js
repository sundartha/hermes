import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { rohwerteStore } from "../../src/konfiguration/rohwerte-store.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";
import { ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";

function plaetzeAus(umgebung) {
  const fehler = [];
  const { telnyxPlaetze, telnyxPlaetzeReserve } = rohwerteStore(umgebung, umgebungMit(fehler, umgebung));
  return { fehler, plaetze: telnyxPlaetze, reserve: telnyxPlaetzeReserve };
}

for (const { fall, umgebung, plaetze, reserve } of [
  { fall: "ohne Angabe", umgebung: {}, plaetze: 100, reserve: 10 },
  { fall: "beide leer", umgebung: { TELNYX_PLAETZE: "", TELNYX_PLAETZE_RESERVE: "" }, plaetze: 100, reserve: 10 },
  { fall: "10 Plätze, Reserve 2", umgebung: { TELNYX_PLAETZE: "10", TELNYX_PLAETZE_RESERVE: "2" }, plaetze: 10, reserve: 2 },
  { fall: "3 Plätze, Reserve 1", umgebung: { TELNYX_PLAETZE: "3", TELNYX_PLAETZE_RESERVE: "1" }, plaetze: 3, reserve: 1 },
  { fall: "1 Platz, Reserve 0, das Minimum", umgebung: { TELNYX_PLAETZE: "1", TELNYX_PLAETZE_RESERVE: "0" }, plaetze: 1, reserve: 0 },
  { fall: "11 Plätze ohne Reserve", umgebung: { TELNYX_PLAETZE: "11" }, plaetze: 11, reserve: 10 },
]) {
  test(`Telnyx-Plätze, ${fall}: Hermes rechnet mit ${plaetze} Plätzen und Reserve ${reserve}`, () => {
    assert.deepEqual(plaetzeAus(umgebung), { fehler: [], plaetze, reserve });
  });
}

for (const { fall, umgebung, meldung } of [
  { fall: "0 Plätze", umgebung: { TELNYX_PLAETZE: "0" }, meldung: /^TELNYX_PLAETZE=/ },
  { fall: "Plätze abc", umgebung: { TELNYX_PLAETZE: "abc" }, meldung: /^TELNYX_PLAETZE=/ },
  { fall: "2.5 Plätze", umgebung: { TELNYX_PLAETZE: "2.5" }, meldung: /^TELNYX_PLAETZE=/ },
  { fall: "Reserve -1", umgebung: { TELNYX_PLAETZE_RESERVE: "-1" }, meldung: /^TELNYX_PLAETZE_RESERVE=/ },
  { fall: "Reserve abc", umgebung: { TELNYX_PLAETZE_RESERVE: "abc" }, meldung: /^TELNYX_PLAETZE_RESERVE=/ },
  { fall: "10 Plätze, die Standard-Reserve 10 ist nicht kleiner", umgebung: { TELNYX_PLAETZE: "10" }, meldung: /^TELNYX_PLAETZE_RESERVE=10 .*TELNYX_PLAETZE=10/ },
  { fall: "3 Plätze, Reserve 3", umgebung: { TELNYX_PLAETZE: "3", TELNYX_PLAETZE_RESERVE: "3" }, meldung: /^TELNYX_PLAETZE_RESERVE=3 .*TELNYX_PLAETZE=3/ },
  { fall: "3 Plätze, Reserve 5", umgebung: { TELNYX_PLAETZE: "3", TELNYX_PLAETZE_RESERVE: "5" }, meldung: /^TELNYX_PLAETZE_RESERVE=5 .*TELNYX_PLAETZE=3/ },
]) {
  test(`Telnyx-Plätze, ${fall}: Hermes meldet genau diesen Fehler mit dem Namen der Einstellung`, () => {
    const { fehler } = plaetzeAus(umgebung);
    assert.equal(fehler.length, 1, `genau eine Meldung, waren: ${fehler.join(" | ")}`);
    assert.match(fehler[0], meldung);
  });
}

const FEHLER_DER_KONFIGURATION = `
const { configFatalErrors } = await import("./src/config.ts");
process.stdout.write(JSON.stringify(configFatalErrors()));
`;

test("Telnyx-Plätze: 3 Plätze mit Reserve 5 aus der Umgebung stehen in der Liste der Fehler, die den Start verhindern", () => {
  const env = kindUmgebung({ NODE_ENV: "test", TELNYX_PLAETZE: "3", TELNYX_PLAETZE_RESERVE: "5" });
  const ausgabe = execFileSync(process.execPath, ["--input-type=module", "-e", FEHLER_DER_KONFIGURATION], { cwd: ROOT, env, encoding: "utf8" });
  const genannt = JSON.parse(ausgabe).filter((meldung) => meldung.startsWith("TELNYX_PLAETZE_RESERVE="));
  assert.equal(genannt.length, 1, `die Fehlerliste nennt die Reserve, war: ${ausgabe}`);
});
