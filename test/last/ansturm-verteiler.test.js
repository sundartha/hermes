import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import test from "node:test";

import * as container from "../../scripts/last/nachbau-container.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { ohneDocker } from "./nachbau-hilfe.js";
import { mitReserviertemPort } from "./reservierter-port.js";

const ZEITGRENZE_MS = 120_000;
const KENNUNG_BYTES = 6;
const KAEUFER_ADRESSE = "203.0.113.7";

async function nachgestellterServer(t, { ersterAufrufScheitert = false } = {}) {
  const aufrufe = [];
  const server = createServer((anfrage, antwort) => {
    aufrufe.push(anfrage.headers);
    if (ersterAufrufScheitert && aufrufe.length === 1) anfrage.socket.destroy();
    else antwort.end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { port: server.address().port, aufrufe };
}

async function nimmtVerbindungenAn(port) {
  const verbindung = connect(port, "127.0.0.1");
  try {
    await once(verbindung, "connect");
    return true;
  } catch {
    return false;
  } finally {
    verbindung.destroy();
  }
}

async function mitVerteiler(t, server, arbeit) {
  const kennung = randomBytes(KENNUNG_BYTES).toString("hex");
  t.after(() => container.entferneContainer(kennung));
  await mitReserviertemPort(async (port) => {
    await container.starteVerteiler({ kennung, port, serverPorts: server.map((einer) => einer.port), signal: t.signal });
    await warteAuf("der Verteiler nimmt Verbindungen an", async (abbruch) => {
      while (!(await nimmtVerbindungenAn(port))) abbruch.throwIfAborted();
    });
    await arbeit(`http://127.0.0.1:${port}`);
  });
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
  const server = [await nachgestellterServer(t, { ersterAufrufScheitert: true }), await nachgestellterServer(t, { ersterAufrufScheitert: true })];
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
    const [{ host, "x-forwarded-for": absender }] = server.aufrufe;
    assert.deepEqual({ host, absender }, { host: new URL(adresse).host, absender: KAEUFER_ADRESSE });
  });
});
