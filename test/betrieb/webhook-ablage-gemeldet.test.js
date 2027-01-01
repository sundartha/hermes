import assert from "node:assert/strict";
import { test } from "node:test";

import { macheBetriebsdaten } from "../../src/betrieb/eingang.ts";
import { config } from "../../src/config.ts";

const DATENBANK_UNBENUTZT = {
  withClient: async () => {
    throw new Error("Testaufbau: das Anmelden des Löschlaufs liest nicht aus der Datenbank");
  },
};
const ZEITPLAN = { plane: async () => {} };

async function gemeldeteAblage(t, schluessel) {
  const vorher = config.auth.webhookZustellungSecret;
  t.after(() => {
    config.auth.webhookZustellungSecret = vorher;
  });
  config.auth.webhookZustellungSecret = schluessel;
  const ausgabe = t.mock.method(console, "log", () => {});
  const betriebsdaten = macheBetriebsdaten({
    lesend: DATENBANK_UNBENUTZT,
    schreibend: DATENBANK_UNBENUTZT,
    eigeneKennung: async () => "instanz_test",
  });
  await betriebsdaten.starteZustellungsLoeschtakt(ZEITPLAN);
  const zeilen = ausgabe.mock.calls.map(({ arguments: teile }) => teile.join(" "));
  const meldung = zeilen.join("\n");
  return meldung.match(/ablage=(\S+)/)?.[1] ?? `keine Ablage gemeldet: ${meldung}`;
}

for (const [fall, schluessel, ablage] of [
  ["Fehlt WEBHOOK_ZUSTELLUNG_SECRET", "", "speicher"],
  ["Ist WEBHOOK_ZUSTELLUNG_SECRET mit 31 Zeichen zu kurz", "k".repeat(31), "speicher"],
  ["Hat WEBHOOK_ZUSTELLUNG_SECRET 32 Zeichen", "k".repeat(32), "datenbank"],
])
  test(`${fall}, meldet Hermes dem Betreiber beim Start ablage=${ablage}`, async (t) => {
    assert.equal(await gemeldeteAblage(t, schluessel), ablage);
  });
