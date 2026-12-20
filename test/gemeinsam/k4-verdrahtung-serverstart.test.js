import assert from "node:assert/strict";
import { test } from "node:test";

import { makeConfigOverrides } from "../helpers.js";
import { starteHermesAufPglite, warteBis } from "../pg-helpers.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { config } from "../../src/config.ts";
import { createQueue } from "../../src/nummern/eingang.ts";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { echteDatenbank } from "./echtes-postgres.js";
import { messwerte, startEmpfaenger, wert } from "./otlp-empfaenger.js";

const { withConfigOverrides } = makeConfigOverrides(config);
const EXPORT_INTERVALL_MS = "50";
const ART = "k4_verdrahtung";
const ANBIETER = ["elevenlabs", "telnyx"];
const ZEITGRENZE_MS = 120_000;

async function mitServer(starte, umgebung, lauf) {
  const empfaenger = await startEmpfaenger();
  const srv = await starte({
    METRIKEN_OTLP_URL: empfaenger.url,
    METRIKEN_OTLP_TOKEN: TOKEN,
    METRIKEN_INTERVALL_MS: EXPORT_INTERVALL_MS,
    ...umgebung,
  });
  try {
    const exportMit = (t, pruefung) =>
      warteBis(t, { quellen: [empfaenger.ereignisse, srv.ereignisse], kind: srv.child, ausgabe: () => srv.stdout }, () =>
        empfaenger.exporte.map(messwerte).findLast(pruefung),
      );
    return await lauf(exportMit);
  } finally {
    await srv.stop();
    await empfaenger.stop();
  }
}

const anbieterJePunkt = (punkte) => punkte.map((p) => p.attributes.map((a) => `${a.key}=${a.value.stringValue}`).join(","));

test("Serverstart: der Export enthaelt Leitungsbelegung und Kapazitaet je Anbieter ohne weiteres Label", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer((env) => starteHermesAufPglite({ env }), {}, async (exportMit) => {
    const werte = await exportMit(t, (w) => w["hermes.lines.occupied"] && w["hermes.lines.capacity"]);
    for (const name of ["hermes.lines.occupied", "hermes.lines.capacity"]) {
      assert.deepEqual(anbieterJePunkt(werte[name].punkte).sort(), ANBIETER.map((a) => `anbieter=${a}`));
    }
  });
});

test("Serverstart: der Export enthaelt Laenge und aeltestes Alter der Warteschlange", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const vorab = withConfigOverrides({ queueBackend: "pgboss" }, () => createQueue({ connectionString: db.adresse }));
  await vorab.enqueue({ kind: ART, payload: {}, idempotencyKey: ART });
  await vorab.stop();
  await mitServer((env) => starteHermesAufEchtemPostgres(db.adresse, env), { QUEUE_BACKEND: "pgboss" }, async (exportMit) => {
    const werte = await exportMit(t, (w) => w["hermes.queue.length"] && w["hermes.queue.oldest_age"]);
    const [laenge] = werte["hermes.queue.length"].punkte;
    assert.equal(wert([laenge]), 1);
    const art = laenge.attributes.find((a) => a.key === "art");
    assert.equal(art.value.stringValue, ART);
    assert.ok(wert(werte["hermes.queue.oldest_age"].punkte) >= 0);
  });
});
