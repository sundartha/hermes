import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { nowSeconds, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { bearer, SCHLUESSEL, STATUS_PATH } from "./statusroute-hilfe.mjs";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const GRENZE = Object.freeze({ timeout: 120_000 });
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const LAUFZEIT_S = 1800;
const SAATZEIT_MS = nowSeconds() * MS_PER_SECOND;
const ENV = Object.freeze({ HERMES_STATUS_TOKEN: SCHLUESSEL, SKIP_TWILIO_SIGNATURE_CHECK: "false" });
const HEALTHZ_OHNE_WARNUNG = ["commit", "instanz", "ok"];

const vorMinuten = (minuten) => new Date(SAATZEIT_MS - minuten * MS_PER_MINUTE).toISOString();

function anruf(id, alterMinuten, abweichung) {
  const start = vorMinuten(alterMinuten);
  return seedCall({ id, maxDurationS: LAUFZEIT_S, startedAt: start, answeredAt: start, ...abweichung });
}

async function abruf(adresse, optionen) {
  const antwort = await abrufMitFrist(adresse, optionen);
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

async function status({ srv }) {
  const { webhooksAbgewiesen, anrufeUeberHoechstdauer } = await abruf(`${srv.localUrl}${STATUS_PATH}`, {
    headers: { authorization: bearer(SCHLUESSEL) },
  });
  return { webhooksAbgewiesen, anrufeUeberHoechstdauer };
}

const healthz = ({ srv }) => abruf(`${srv.localUrl}/healthz`);

async function pruefeOhneWarnung(umgebung) {
  assert.deepEqual(await status(umgebung), { webhooksAbgewiesen: 0, anrufeUeberHoechstdauer: 0 });
  const koerper = await healthz(umgebung);
  assert.deepEqual(Object.keys(koerper).sort(), HEALTHZ_OHNE_WARNUNG);
  assert.equal(koerper.ok, true);
  assert.equal(umgebung.srv.stdout.includes("[fruehwarnung]"), false);
}

async function fremderWebhook({ srv }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: "CAfremd", From: "+4915112345678", To: "+4915112345679" }),
  });
  assert.equal(antwort.status, HTTP_FORBIDDEN);
}

function einHermes(optionen) {
  const umgebung = {};
  before(async () => {
    umgebung.srv = await starteHermesAufTestdatenbank({ env: ENV, ...optionen });
  }, GRENZE);
  after(() => umgebung.srv?.stop(), GRENZE);
  return umgebung;
}

describe("Abgewiesene Webhooks", () => {
  const umgebung = einHermes();

  test("Vor dem ersten abgewiesenen Webhook melden Status 0 und Healthz keine Warnung", GRENZE, () => pruefeOhneWarnung(umgebung));

  test("Status zaehlt jeden abgewiesenen Webhook einmal, ein Abruf aendert nichts", GRENZE, async () => {
    const { webhooksAbgewiesen: vorher } = await status(umgebung);
    for (const zuwachs of [1, 2]) {
      await fremderWebhook(umgebung);
      assert.equal((await status(umgebung)).webhooksAbgewiesen, vorher + zuwachs);
    }
    assert.equal((await status(umgebung)).webhooksAbgewiesen, vorher + 2);
  });

  test("Healthz nennt abgewiesene Webhooks und loggt die Fruehwarnung", GRENZE, async (t) => {
    const erwartet = (await status(umgebung)).webhooksAbgewiesen + 1;
    await fremderWebhook(umgebung);
    const koerper = await healthz(umgebung);
    assert.equal(koerper.webhooksAbgewiesen, erwartet);
    assert.equal("anrufeUeberHoechstdauer" in koerper, false);
    await umgebung.srv.warteBis(t, () =>
      umgebung.srv.stdout.includes(`[fruehwarnung] webhooksAbgewiesen=${erwartet} anrufeUeberHoechstdauer=0\n`),
    );
  });
});

describe("Anrufe ueber der Hoechstdauer", () => {
  const umgebung = einHermes({
    seed: {
      calls: [
        anruf("call_laeuft", 19),
        anruf("call_fertig", 21, { status: "completed", endedAt: vorMinuten(0) }),
      ],
    },
  });

  test("Ein laufender Anruf zaehlt mit 19 Minuten nicht, mit 21 in Status, Healthz und Log, ein beendeter nie", GRENZE, async (t) => {
    const { srv } = umgebung;
    await srv.uhr.stellen(vorMinuten(0));
    await pruefeOhneWarnung(umgebung);

    await srv.uhr.vorstellen(2 * MS_PER_MINUTE);
    assert.deepEqual(await status(umgebung), { webhooksAbgewiesen: 0, anrufeUeberHoechstdauer: 1 });
    const koerper = await healthz(umgebung);
    assert.equal(koerper.anrufeUeberHoechstdauer, 1);
    assert.equal("webhooksAbgewiesen" in koerper, false);
    await srv.warteBis(t, () => srv.stdout.includes("[fruehwarnung] webhooksAbgewiesen=0 anrufeUeberHoechstdauer=1\n"));
  });
});
