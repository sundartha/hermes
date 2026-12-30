import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { startpruefungMit } from "./startpruefung-mit.js";

const GEMEINSAMER_SCHLUESSEL = "Gq7vR2mK9wXc4TnB8zLp3HdY6sFj1UaE";
const STATUS_SCHLUESSEL = "St4tusN8rLes3K2pQ9wXmB7cV1zR5yHa";
const DEPLOY_SCHLUESSEL = "D3pl0yW3gK7mQ2xN9vB4cR8tY1sL6hJf";
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;

const nenntBeideNamen = (zeile) => zeile.includes("HERMES_STATUS_TOKEN") && zeile.includes("HERMES_DEPLOY_TOKEN");

const GLEICHE_SCHLUESSEL = [
  {
    fall: "zeichengleich",
    status: GEMEINSAMER_SCHLUESSEL,
    deploy: GEMEINSAMER_SCHLUESSEL,
    laden: () => import("../../src/config.ts?schluessel-zeichengleich"),
  },
  {
    fall: "Leerzeichen am Ende, Zeilenumbruch am Anfang",
    status: `${GEMEINSAMER_SCHLUESSEL} `,
    deploy: `\n${GEMEINSAMER_SCHLUESSEL}`,
    laden: () => import("../../src/config.ts?schluessel-leerzeichen"),
  },
  {
    fall: "Tab am Anfang, Zeilenumbruch am Ende",
    status: `\t${GEMEINSAMER_SCHLUESSEL}\n`,
    deploy: `  ${GEMEINSAMER_SCHLUESSEL}`,
    laden: () => import("../../src/config.ts?schluessel-tab"),
  },
  {
    fall: "Windows-Zeilenumbruch am Anfang",
    status: `${GEMEINSAMER_SCHLUESSEL}  `,
    deploy: `\r\n${GEMEINSAMER_SCHLUESSEL}`,
    laden: () => import("../../src/config.ts?schluessel-windows-umbruch"),
  },
];

for (const { fall, status, deploy, laden } of GLEICHE_SCHLUESSEL) {
  test(`gleicher Status- und Deploy-Schlüssel (${fall}): kein Start, die Meldung nennt beide Namen und nicht den Wert`, async () => {
    const { startet, ausgabe, befunde } = await startpruefungMit(
      { HERMES_STATUS_TOKEN: status, HERMES_DEPLOY_TOKEN: deploy },
      laden,
    );
    assert.equal(startet, false, "Hermes würde mit gleichen Schlüsseln starten");
    assert.equal(befunde.length, 1, ausgabe);
    assert.ok(nenntBeideNamen(befunde[0]), ausgabe);
    assert.equal(ausgabe.includes(GEMEINSAMER_SCHLUESSEL), false, "die Meldung enthält den Schlüsselwert");
  });
}

const ERLAUBTE_SCHLUESSEL = [
  {
    fall: "nur der Statusschlüssel",
    status: STATUS_SCHLUESSEL,
    deploy: "",
    laden: () => import("../../src/config.ts?schluessel-nur-status"),
  },
  {
    fall: "nur der Deploy-Schlüssel",
    status: "",
    deploy: DEPLOY_SCHLUESSEL,
    laden: () => import("../../src/config.ts?schluessel-nur-deploy"),
  },
  {
    fall: "keiner von beiden",
    status: "",
    deploy: "",
    laden: () => import("../../src/config.ts?schluessel-keiner"),
  },
];

for (const { fall, status, deploy, laden } of ERLAUBTE_SCHLUESSEL) {
  test(`${fall} gesetzt: der Start ist erlaubt`, async () => {
    const { startet, ausgabe } = await startpruefungMit({ HERMES_STATUS_TOKEN: status, HERMES_DEPLOY_TOKEN: deploy }, laden);
    assert.equal(startet, true, ausgabe);
  });
}

test("Start mit gleichem Schlüssel samt Leerraum: Exit 1, eine Zeile nennt beide Namen, der Wert steht nirgends", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    env: { HERMES_STATUS_TOKEN: `${GEMEINSAMER_SCHLUESSEL} `, HERMES_DEPLOY_TOKEN: `\n${GEMEINSAMER_SCHLUESSEL}` },
  });
  assert.equal(code, 1, `erwartet Exit 1, Ausgabe:\n${output}`);
  assert.equal(output.split("\n").filter(nenntBeideNamen).length, 1, output);
  assert.equal(output.includes(GEMEINSAMER_SCHLUESSEL), false, "Schlüsselwert in der Startausgabe");
  assert.doesNotMatch(output, /Gateway laeuft/, "darf NICHT gestartet sein");
});

test("verschiedene Schlüssel: Hermes startet, Status- und Deploy-Weg nehmen nur ihren eigenen Schlüssel an", async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { HERMES_STATUS_TOKEN: STATUS_SCHLUESSEL, HERMES_DEPLOY_TOKEN: DEPLOY_SCHLUESSEL },
  });
  t.after(() => srv.stop());
  const abruf = (pfad, schluessel) =>
    abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: { authorization: `Bearer ${schluessel}` } });

  assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, HTTP_OK);
  const status = await abruf("/intern/status", STATUS_SCHLUESSEL);
  assert.equal(status.status, HTTP_OK);
  assert.equal((await status.json()).datenbank, true);
  const laufend = await abruf("/intern/anrufe-laufend", DEPLOY_SCHLUESSEL);
  assert.equal(laufend.status, HTTP_OK);
  assert.deepEqual(await laufend.json(), { laufend: 0 });
  assert.equal((await abruf("/intern/status", DEPLOY_SCHLUESSEL)).status, HTTP_UNAUTHORIZED);
  assert.equal((await abruf("/intern/anrufe-laufend", STATUS_SCHLUESSEL)).status, HTTP_UNAUTHORIZED);
});
