import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { starteDatenbankWeiche } from "../../scripts/ausfallproben/weiche.mjs";
import { pruefeErsteVerbindung } from "../../scripts/ausfallproben/proben/postgres-neustart.mjs";
import { BEREIT_FRIST_MS } from "../../scripts/ausfallproben/schwellen.mjs";

const SCHWELLE = { wiederBereitMs: 30_000 };
const LOOPBACK = "127.0.0.1";
const KURZE_FRIST_MS = 50;
const GRUND = "Die Weiche sah keine Datenbankverbindung";
const kind = { ausgabe: { text: "kind-ausgabe" } };

async function mitZiel(lauf) {
  const sockets = new Set();
  const ziel = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
  });
  await new Promise((fertig) => ziel.listen(0, LOOPBACK, fertig));
  const weiche = await starteDatenbankWeiche({ zielHost: LOOPBACK, zielPort: ziel.address().port });
  try {
    return await lauf(weiche);
  } finally {
    await weiche.beende();
    for (const socket of sockets) socket.destroy();
    await new Promise((fertig) => ziel.close(fertig));
  }
}

function verbinde(weiche) {
  return new Promise((resolve) => {
    const socket = net.connect(weiche.port, LOOPBACK, () => resolve(socket));
    socket.on("error", () => {});
  });
}

test("Verbindung kommt erst nach dem Aufruf: die Probe wartet auf das Ereignis und meldet keinen Fehler", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await mitZiel(async (weiche) => {
    assert.equal(weiche.zaehler.angenommen, 0);
    const ergebnis = pruefeErsteVerbindung({ kind, weiche }, SCHWELLE);
    const socket = await verbinde(weiche);
    assert.equal(await ergebnis, null);
    assert.equal(weiche.zaehler.angenommen, 1);
    socket.destroy();
  });
});

test("Verbindung war schon da: kein Fehler", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await mitZiel(async (weiche) => {
    const socket = await verbinde(weiche);
    assert.equal(await pruefeErsteVerbindung({ kind, weiche }, SCHWELLE), null);
    socket.destroy();
  });
});

test("keine Verbindung innerhalb der Frist: rot mit Grund und beleg angenommen 0", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await mitZiel(async (weiche) => {
    const ergebnis = pruefeErsteVerbindung({ kind, weiche }, SCHWELLE, KURZE_FRIST_MS);
    t.mock.timers.tick(KURZE_FRIST_MS);
    assert.deepEqual(await ergebnis, {
      ergebnis: "rot",
      schwelle: 30_000,
      gemessen: null,
      grund: GRUND,
      beleg: { angenommen: 0, gekappt: 0, abgewiesen: 0 },
      kindAusgabeVoll: "kind-ausgabe",
    });
  });
});

test("ohne Angabe gilt die Bereit-Frist des Kindes, auf die Millisekunde", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await mitZiel(async (weiche) => {
    let fertig = false;
    const ergebnis = pruefeErsteVerbindung({ kind, weiche }, SCHWELLE).then((wert) => {
      fertig = true;
      return wert;
    });
    t.mock.timers.tick(BEREIT_FRIST_MS - 1);
    await new Promise((weiter) => setImmediate(weiter));
    assert.equal(fertig, false);
    t.mock.timers.tick(1);
    assert.equal((await ergebnis).grund, GRUND);
  });
});
