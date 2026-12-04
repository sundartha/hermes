import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { echtWarten } from "../echt-warten.js";
import { starteDatenbankWeiche } from "../../scripts/ausfallproben/weiche.mjs";
import { pruefeErsteVerbindung } from "../../scripts/ausfallproben/proben/postgres-neustart.mjs";
import { BEREIT_FRIST_MS } from "../../scripts/ausfallproben/schwellen.mjs";

const SCHWELLE = { wiederBereitMs: 30_000 };
const LOOPBACK = "127.0.0.1";
const KURZE_FRIST_MS = 50;
const VERZOEGERUNG_MS = 100;
const GRUND = "Die Weiche sah keine Datenbankverbindung";

async function mitZiel(lauf) {
  const ziel = net.createServer((socket) => socket.on("error", () => {}));
  await new Promise((fertig) => ziel.listen(0, LOOPBACK, fertig));
  const weiche = await starteDatenbankWeiche({ zielHost: LOOPBACK, zielPort: ziel.address().port });
  try {
    return await lauf(weiche);
  } finally {
    await weiche.beende();
    ziel.closeAllConnections?.();
    await new Promise((fertig) => ziel.close(fertig));
  }
}

function verbindeSpaeter(weiche, verzoegerungMs) {
  return echtWarten(verzoegerungMs).then(() => {
    const socket = net.connect(weiche.port, LOOPBACK);
    socket.on("error", () => {});
    return socket;
  });
}

const kind = { ausgabe: { text: "kind-ausgabe" } };

test("Verbindung kommt erst nach dem Aufruf: die Probe wartet und meldet keinen Fehler", async () => {
  await mitZiel(async (weiche) => {
    assert.equal(weiche.zaehler.angenommen, 0);
    const spaeter = verbindeSpaeter(weiche, VERZOEGERUNG_MS);
    const ergebnis = await pruefeErsteVerbindung(kind, weiche, SCHWELLE);
    (await spaeter).destroy();
    assert.equal(ergebnis, null);
    assert.equal(weiche.zaehler.angenommen, 1);
  });
});

test("Verbindung war schon da: kein Warten, kein Fehler", async () => {
  await mitZiel(async (weiche) => {
    const socket = await verbindeSpaeter(weiche, 0);
    const ergebnis = await pruefeErsteVerbindung(kind, weiche, SCHWELLE);
    socket.destroy();
    assert.equal(ergebnis, null);
  });
});

test("keine Verbindung innerhalb der Frist: rot mit Grund und beleg angenommen 0", async () => {
  await mitZiel(async (weiche) => {
    const ergebnis = await pruefeErsteVerbindung(kind, weiche, SCHWELLE, KURZE_FRIST_MS);
    assert.deepEqual(ergebnis, {
      ergebnis: "rot",
      schwelle: 30_000,
      gemessen: null,
      grund: GRUND,
      beleg: { angenommen: 0, gekappt: 0, abgewiesen: 0 },
      kindAusgabeVoll: "kind-ausgabe",
    });
  });
});

test("die Standardfrist ist die Bereit-Frist des Kindes", async () => {
  await mitZiel(async (weiche) => {
    const echt = globalThis.setTimeout;
    const fristen = [];
    globalThis.setTimeout = (fn, ms, ...rest) => {
      fristen.push(ms);
      return echt(fn, ms, ...rest);
    };
    try {
      const socket = await verbindeSpaeter(weiche, 0);
      await pruefeErsteVerbindung(kind, weiche, SCHWELLE);
      socket.destroy();
    } finally {
      globalThis.setTimeout = echt;
    }
    assert.ok(fristen.includes(BEREIT_FRIST_MS));
  });
});
