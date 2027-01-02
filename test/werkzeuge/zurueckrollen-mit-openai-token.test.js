import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { zurueckrollen } from "../../tools/deploy-weg/zurueckrollen.mjs";
import { NACHKONTROLLE_LAUF_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { probeRepository, runIn } from "../gemeinsam/umgebung.mjs";
import { aufLoopback, OPENAI_ADRESSE, PROBE_SKRIPT, produktionAntwortetWieErwartet } from "../helpers/hermes-fuer-auth-probe.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const DIENST = "/services/srv-produktion";
const FEHLERHAFTER_COMMIT = "f".repeat(40);
const BEENDET = "2027-01-01T10:00:00Z";

function renderRolltZurueck(t, ziel) {
  const antworten = new Map([
    [`GET ${DIENST}`, [200, { autoDeployTrigger: "off" }]],
    [
      `GET ${DIENST}/deploys`,
      [
        200,
        [
          { deploy: { id: "dep-fehlerhaft", status: "live", trigger: "manual", finishedAt: BEENDET, commit: { id: FEHLERHAFTER_COMMIT } } },
          { deploy: { id: "dep-ziel", status: "deactivated", trigger: "manual", finishedAt: BEENDET, commit: { id: ziel } } },
        ],
      ],
    ],
    [`GET ${DIENST}/events`, [200, []]],
    [`POST ${DIENST}/rollback`, [201, { id: "dep-rollback" }]],
    [`GET ${DIENST}/deploys/dep-rollback`, [200, { id: "dep-rollback", status: "live", commit: { id: ziel } }]],
  ]);
  return aufLoopback(t, (anfrage, antwort) => {
    const { pathname } = new URL(anfrage.url, "http://127.0.0.1");
    const [status, koerper] = antworten.get(`${anfrage.method} ${pathname}`) ?? [404, {}];
    antwort.writeHead(status, { "content-type": "application/json" });
    antwort.end(JSON.stringify(koerper));
  });
}

async function produktionZurueckrollen(t, { openaiStatus, vorherGemeldet = [] }) {
  const repoDir = probeRepository(t, { "scripts/probe-auth.sh": readFileSync(PROBE_SKRIPT, "utf8") });
  const ziel = runIn(repoDir, "git", ["rev-parse", "HEAD"]).stdout.trim();
  const zeilen = [];
  const nochAlt = [...vorherGemeldet];
  const healthz = ({ headers }) => [200, { ok: true, commit: (headers["user-agent"] === "hermes-probe-auth" && nochAlt.shift()) || ziel }];
  const gruen = await zurueckrollen({
    einstellungen: {
      inActions: false,
      renderUrl: await renderRolltZurueck(t, ziel),
      renderSchluessel: NACHKONTROLLE_LAUF_TOKEN,
      serviceId: "srv-produktion",
      produktionUrl: await produktionAntwortetWieErwartet(t, { healthz, abweichend: { [OPENAI_ADRESSE]: openaiStatus } }),
      repoDir,
    },
    ziel,
    ausgabe: ausgabeAnlegen((zeile) => zeilen.push(zeile)),
    uhr: { jetzt: () => 0, warten: async () => {} },
  });
  return { gruen, abweichungen: zeilen.filter((zeile) => zeile.startsWith("Probe: Abweichung: ")), protokoll: zeilen.join("\n") };
}

test("Zurückrollen endet grün, wenn die Produktion ihr OpenAI-Token ausliefert und alles andere stimmt", ZEITGRENZE, async (t) => {
  const { gruen, protokoll } = await produktionZurueckrollen(t, { openaiStatus: 200 });
  assert.equal(gruen, true, protokoll);
});

test("Zurückrollen endet rot und nennt die OpenAI-Adresse, wenn die Produktion ihr OpenAI-Token nicht mehr ausliefert", ZEITGRENZE, async (t) => {
  const { gruen, abweichungen } = await produktionZurueckrollen(t, { openaiStatus: 404 });
  assert.deepEqual(
    { gruen, abweichungen },
    { gruen: false, abweichungen: ["Probe: Abweichung: GET /.well-known/openai-apps-challenge erwartet 200, ist 404, ABWEICHUNG"] },
  );
});

test("Zurückrollen endet grün, wenn die Probe zuerst noch die Instanz mit dem fehlerhaften Commit trifft und danach das Ziel", ZEITGRENZE, async (t) => {
  const { gruen, protokoll } = await produktionZurueckrollen(t, { openaiStatus: 200, vorherGemeldet: [FEHLERHAFTER_COMMIT] });
  assert.equal(gruen, true, protokoll);
});
