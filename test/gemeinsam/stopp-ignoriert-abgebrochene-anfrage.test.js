import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { mitAntwortfrist } from "./antwortfrist.mjs";
import { warteAuf } from "./instanz-ausgabe.js";

const ZEITGRENZE_MS = 120_000;

function abbrechbareAnfrage(srv) {
  const anfrage = mitAntwortfrist(
    http.request(`${srv.localUrl}/voice/turn?callId=call_haengend`, {
      method: "POST",
      agent: false,
      headers: { "content-type": "application/x-www-form-urlencoded", "content-length": "18", expect: "100-continue" },
    }),
  );
  const beiHermes = once(anfrage, "continue");
  const ausgang = new Promise((fertig) => {
    anfrage.on("response", () => fertig("beantwortet"));
    anfrage.on("error", () => fertig("abgebrochen"));
  });
  anfrage.write("Speec");
  return { beiHermes, ausgang, abbrechen: () => anfrage.destroy() };
}

test("B3: eine vom Client abgebrochene Anfrage haelt den Stopp nicht bis zur Teilfrist auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank();
  t.after(() => {
    if (srv.child.exitCode === null) srv.child.kill("SIGKILL");
  });
  const anfrage = abbrechbareAnfrage(srv);
  await warteAuf(() => "Hermes nimmt die Anfrage an", () => anfrage.beiHermes);
  await uhrAnhalten(srv);
  anfrage.abbrechen();
  assert.equal(await anfrage.ausgang, "abgebrochen");

  const prozessEnde = warteAuf(() => "Ende des Hermes-Prozesses nach SIGTERM, die Uhr und damit die Teilfrist steht", async () => (await once(srv.child, "close"))[0]);
  srv.child.kill("SIGTERM");

  assert.equal(await prozessEnde, 0);
});
