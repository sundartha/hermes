import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { config } from "../../src/config.ts";
import { makeLeitungsplaetze } from "../../src/store/eingang.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { makeConfigOverrides } from "../helpers.js";
import { startEmpfaenger, warteAufExport } from "./otlp-empfaenger.js";

const TOKEN = "t".repeat(20);
const KAPAZITAET = "hermes.lines.capacity";
const EXPORT_INTERVALL_MS = 50;
const ZEITGRENZE_MS = 120_000;

const anbieterVon = (punkt) => {
  const label = punkt.attributes.find((attribut) => attribut.key === "anbieter");
  return label.value.stringValue;
};
const jeAnbieter = (punkte) => Object.fromEntries(punkte.map((punkt) => [anbieterVon(punkt), Number(punkt.asDouble ?? punkt.asInt)]));

async function exportierteKapazitaet(t, belegung) {
  const empfaenger = await startEmpfaenger();
  const warnungen = mock.method(console, "warn", () => {});
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    token: TOKEN,
    intervallMs: EXPORT_INTERVALL_MS,
    poolZustand: () => ({ offen: 1, wartend: 0 }),
    leitungsplaetzeBelegung: belegung,
  });
  try {
    const werte = await warteAufExport(empfaenger, (metriken) => metriken[KAPAZITAET], { t });
    return jeAnbieter(werte[KAPAZITAET].punkte);
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
    warnungen.mock.restore();
  }
}

test("hermes.lines.capacity: TELNYX_PLAETZE=10 mit Reserve 2 meldet 10 fuer telnyx und fuer elevenlabs weiter den eigenen Wert", { timeout: ZEITGRENZE_MS }, async (t) => {
  assert.ok(Object.hasOwn(config.store, "telnyxPlaetze"), "config.store kennt die Einstellung telnyxPlaetze");
  const { withConfig } = makeConfigOverrides(config);
  await withConfig("elevenLabsPlaetze", 4, () =>
    withConfig("telnyxPlaetze", 10, () =>
      withConfig("telnyxPlaetzeReserve", 2, async () => {
        const plaetze = makeLeitungsplaetze({ jetztMs: () => 0 });
        assert.deepEqual(await exportierteKapazitaet(t, plaetze.belegung), { telnyx: 10, elevenlabs: 4 }, "Kennzahl folgt TELNYX_PLAETZE");
      }),
    ),
  );
});
