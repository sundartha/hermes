import assert from "node:assert/strict";
import { test } from "node:test";

import { makeConfigOverrides } from "../helpers.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { prodEnv, warteschlangeAus } from "../prod-env.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { config } from "../../src/config.ts";
import { createQueue } from "../../src/nummern/eingang.ts";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { warteAuf } from "./instanz-ausgabe.js";
import { messwerte, startEmpfaenger, wert } from "./otlp-empfaenger.js";

const { withConfigOverrides } = makeConfigOverrides(config);
const EXPORT_INTERVALL_MS = "50";
const ART = "k4_verdrahtung";
const ART_NUMMERN = "provision_number";
const ANBIETER = ["elevenlabs", "telnyx"];
const ZEITGRENZE_MS = 120_000;

const exportierteNamen = (empfaenger) => [...new Set(empfaenger.exporte.flatMap((e) => Object.keys(messwerte(e))))].sort();

function artVon(punkt) {
  const art = punkt.attributes.find((a) => a.key === "art");
  return art.value.stringValue;
}

function warteschlangen(werte) {
  const alter = new Map(werte?.["hermes.queue.oldest_age"]?.punkte.map((punkt) => [artVon(punkt), wert([punkt])]));
  const laengen = werte?.["hermes.queue.length"]?.punkte ?? [];
  return laengen
    .map((punkt) => ({ art: artVon(punkt), laenge: wert([punkt]), alterSekunden: alter.get(artVon(punkt)) }))
    .sort((a, b) => a.art.localeCompare(b.art));
}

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
    const warteschlangenMit = (t, arten) =>
      warteAuf(
        () => `Export mit Länge und Alter der Warteschlangen ${arten.join(" und ")}, zuletzt gemeldet: ${JSON.stringify(warteschlangen(empfaenger.exporte.map(messwerte).at(-1)))}`,
        async () => warteschlangen(await exportMit(t, (werte) => arten.every((art) => warteschlangen(werte).some((zeile) => zeile.art === art)))),
        t.signal,
      );
    return await lauf({ exportMitAllen, warteschlangenMit });
  } finally {
    await srv.stop();
    await empfaenger.stop();
  }
}

const anbieterJePunkt = (punkte) => punkte.map((p) => p.attributes.map((a) => `${a.key}=${a.value.stringValue}`).join(","));

test("Serverstart: der Export enthaelt Leitungsbelegung und Kapazitaet je Anbieter ohne weiteres Label", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer((env) => starteHermesAufTestdatenbank({ env }), {}, async ({ exportMitAllen }) => {
    const werte = await exportMitAllen(t, ["hermes.lines.occupied", "hermes.lines.capacity"]);
    for (const name of ["hermes.lines.occupied", "hermes.lines.capacity"]) {
      assert.deepEqual(anbieterJePunkt(werte[name].punkte).sort(), ANBIETER.map((a) => `anbieter=${a}`));
    }
  });
});

test("Serverstart: der Export enthält die Anrufe des Tages je Richtung und Ergebnis, ohne dass der Betreiber etwas einrichtet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer((env) => starteHermesAufTestdatenbank({ env }), {}, async ({ exportMitAllen }) => {
    const werte = await exportMitAllen(t, ["hermes.today.calls"]);
    assert.equal(werte["hermes.today.calls"].punkte.length, 22, "zwei Richtungen mal elf Ergebnisse");
  });
});

test("Serverstart: der Export enthält belegte Datenbankverbindungen, ihre Grenze und das Alter der ältesten offenen Transaktion, ohne dass der Betreiber etwas einrichtet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer((env) => starteHermesAufTestdatenbank({ env }), {}, async ({ exportMitAllen }) => {
    const namen = ["hermes.db.connections.used", "hermes.db.connections.limit", "hermes.db.transaction.oldest_age"];
    const werte = await exportMitAllen(t, namen);
    assert.deepEqual(namen.map((name) => anbieterJePunkt(werte[name].punkte)), [[""], [""], [""]], "je Messwert genau ein Wert ohne Merkmal");
  });
});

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
    await mitServer((env) => starteHermesAufEchtemPostgres(db.adresse, env), umgebung(), async ({ warteschlangenMit }) => {
      const gemeldet = await warteschlangenMit(t, [ART, ART_NUMMERN]);
      assert.deepEqual(
        gemeldet.map(({ art, laenge }) => ({ art, laenge })),
        [{ art: ART, laenge: 1 }, { art: ART_NUMMERN, laenge: 0 }],
        "hermes.queue.length nennt nicht genau den einen wartenden Auftrag und die leere Warteschlange für Nummern",
      );
      const wartender = gemeldet.find(({ art }) => art === ART);
      assert.ok(wartender.alterSekunden > 0, `Alter des wartenden Auftrags: erwartet über 0 Sekunden, gemeldet ${wartender.alterSekunden}`);
    });
  });
}

const NUMMERNKAUF = [
  { wo: "mit eingeschaltetem Nummernkauf", schalter: "true" },
  { wo: "mit ausgeschaltetem Nummernkauf", schalter: "false" },
];

for (const { wo, schalter } of NUMMERNKAUF) {
  test(`Auf einer leeren Datenbank sieht der Betreiber ${wo} schon vor dem ersten Neukunden Länge 0 und Alter 0 für die Warteschlange der Nummern`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const umgebung = { QUEUE_BACKEND: "pgboss", PROVISIONING_ENABLED: schalter };
    await mitServer((env) => starteHermesAufEchtemPostgres(db.adresse, env), umgebung, async ({ warteschlangenMit }) => {
      assert.deepEqual(await warteschlangenMit(t, [ART_NUMMERN]), [{ art: ART_NUMMERN, laenge: 0, alterSekunden: 0 }]);
    });
  });
}
