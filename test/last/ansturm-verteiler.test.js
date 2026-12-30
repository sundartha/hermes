import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ohneDocker } from "./nachbau-hilfe.js";
import { mitVerteiler, nachgestellterServer } from "./verteiler-welt.js";

const ZEITGRENZE_MS = 120_000;
const KAEUFER_ADRESSE = "203.0.113.7";

function ersterAufrufScheitert({ anfrage, antwort, nummer }) {
  if (nummer === 1) anfrage.socket.destroy();
  else antwort.end("ok");
}

async function rufeAuf(adresse, anzahl) {
  const status = [];
  for (let aufruf = 1; aufruf <= anzahl; aufruf += 1) {
    const antwort = await abrufMitFrist(adresse);
    await antwort.text();
    status.push(antwort.status);
  }
  return status;
}

test("Verteiler im Nachbau: scheitert auf jedem Server ein Aufruf, wird keiner wiederholt, und die nächsten 10 erreichen wieder beide Server und gelingen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const server = [await nachgestellterServer(t, ersterAufrufScheitert), await nachgestellterServer(t, ersterAufrufScheitert)];
  await mitVerteiler(t, server, async (adresse) => {
    const gescheitert = await rufeAuf(adresse, 2);
    const jeServer = server.map(({ aufrufe }) => aufrufe.length);
    assert.deepEqual({ gescheitert, jeServer }, { gescheitert: [502, 502], jeServer: [1, 1] }, "jeder Server bekam genau einen Aufruf, und beide scheiterten");

    const danach = await rufeAuf(adresse, 10);
    const neue = server.map(({ aufrufe }) => aufrufe.length - 1);
    assert.deepEqual(danach, Array(10).fill(200), `die Server bekamen danach ${neue.join(" und ")} Aufrufe`);
    assert.ok(neue.every((zahl) => zahl > 0), `beide Server bekommen wieder Aufrufe, waren ${neue.join(" und ")}`);
  });
});

test("Verteiler im Nachbau: Hermes sieht die Adresse des Käufers und den Host so, wie der Käufer sie geschickt hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const server = await nachgestellterServer(t);
  await mitVerteiler(t, [server], async (adresse) => {
    await (await abrufMitFrist(adresse, { headers: { "x-forwarded-for": KAEUFER_ADRESSE } })).text();
    const [{ kopf: { host, "x-forwarded-for": absender } }] = server.aufrufe;
    assert.deepEqual({ host, absender }, { host: new URL(adresse).host, absender: KAEUFER_ADRESSE });
  });
});
