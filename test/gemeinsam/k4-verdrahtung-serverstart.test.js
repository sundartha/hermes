import assert from "node:assert/strict";
import { test } from "node:test";

import { makeConfigOverrides } from "../helpers.js";
import { starteHermesAufPglite, warteBis } from "../pg-helpers.js";
import { prodEnv, warteschlangeAus } from "../prod-env.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { config } from "../../src/config.ts";
import { createQueue } from "../../src/nummern/eingang.ts";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { echteDatenbank } from "./echtes-postgres.js";
import { warteAuf } from "./instanz-ausgabe.js";
import { messwerte, startEmpfaenger, wert } from "./otlp-empfaenger.js";

const { withConfigOverrides } = makeConfigOverrides(config);
const EXPORT_INTERVALL_MS = "50";
const ART = "k4_verdrahtung";
const ANBIETER = ["elevenlabs", "telnyx"];
const ZEITGRENZE_MS = 120_000;

const exportierteNamen = (empfaenger) => [...new Set(empfaenger.exporte.flatMap((e) => Object.keys(messwerte(e))))].sort();

async function mitServer(starte, umgebung, lauf) {
  const empfaenger = await startEmpfaenger();
  const srv = await starte({
    ...umgebung,
    METRIKEN_OTLP_URL: empfaenger.url,
    METRIKEN_OTLP_TOKEN: TOKEN,
    METRIKEN_INTERVALL_MS: EXPORT_INTERVALL_MS,
  });
  try {
    const exportMit = (t, pruefung) =>
      warteBis(t, { quellen: [empfaenger.ereignisse, srv.ereignisse], kind: srv.child, ausgabe: () => srv.stdout }, () =>
        empfaenger.exporte.map(messwerte).findLast(pruefung),
      );
    const exportMitAllen = (t, namen) =>
      warteAuf(
        () => `Export mit ${namen.join(" und ")}, bisher exportiert: ${exportierteNamen(empfaenger).join(", ")}`,
        () => exportMit(t, (werte) => namen.every((name) => werte[name])),
        t.signal,
      );
    return await lauf(exportMitAllen);
  } finally {
    await srv.stop();
    await empfaenger.stop();
  }
}

const anbieterJePunkt = (punkte) => punkte.map((p) => p.attributes.map((a) => `${a.key}=${a.value.stringValue}`).join(","));

test("Serverstart: der Export enthaelt Leitungsbelegung und Kapazitaet je Anbieter ohne weiteres Label", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer((env) => starteHermesAufPglite({ env }), {}, async (exportMitAllen) => {
    const werte = await exportMitAllen(t, ["hermes.lines.occupied", "hermes.lines.capacity"]);
    for (const name of ["hermes.lines.occupied", "hermes.lines.capacity"]) {
      assert.deepEqual(anbieterJePunkt(werte[name].punkte).sort(), ANBIETER.map((a) => `anbieter=${a}`));
    }
  });
});

test("Serverstart: der Export enthält die Anrufe des Tages je Richtung und Ergebnis, ohne dass der Betreiber etwas einrichtet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer((env) => starteHermesAufPglite({ env }), {}, async (exportMitAllen) => {
    const werte = await exportMitAllen(t, ["hermes.today.calls"]);
    assert.equal(werte["hermes.today.calls"].punkte.length, 22, "zwei Richtungen mal elf Ergebnisse");
  });
});

function artVon(punkt) {
  const art = punkt.attributes.find((a) => a.key === "art");
  return art.value.stringValue;
}

const AUSGELIEFERT = [
  { wo: "in der Produktion (render.yaml)", umgebung: () => prodEnv({ BOOTSTRAP_E164: "+15005550006", ...warteschlangeAus("render.yaml", "Hermes") }) },
  { wo: "auf Staging (render-staging.yaml)", umgebung: () => warteschlangeAus("render-staging.yaml", "hermes-staging") },
];

for (const { wo, umgebung } of AUSGELIEFERT) {
  test(`Ein wartender Auftrag übersteht den Neustart ${wo}: Der Betreiber sieht danach Länge und ältestes Alter der Warteschlange`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const vorab = withConfigOverrides({ queueBackend: "pgboss" }, () => createQueue({ connectionString: db.adresse }));
    await vorab.enqueue({ kind: ART, payload: {}, idempotencyKey: ART });
    await vorab.stop();
    await mitServer((env) => starteHermesAufEchtemPostgres(db.adresse, env), umgebung(), async (exportMitAllen) => {
      const werte = await exportMitAllen(t, ["hermes.queue.length", "hermes.queue.oldest_age"]);
      assert.deepEqual(
        werte["hermes.queue.length"].punkte.map((punkt) => ({ art: artVon(punkt), laenge: wert([punkt]) })),
        [{ art: ART, laenge: 1 }],
        "hermes.queue.length nennt nicht genau den einen wartenden Auftrag",
      );
      assert.ok(wert(werte["hermes.queue.oldest_age"].punkte) >= 0);
    });
  });
}
