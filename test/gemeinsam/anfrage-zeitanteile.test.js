import assert from "node:assert/strict";
import { after, afterEach, mock, test } from "node:test";
import { EventEmitter } from "node:events";

import { KEINE_TELEMETRIE } from "../../src/utils/telemetrie.ts";
import { anfrageMessung } from "../../src/utils/anfrage-messung.ts";
import { umhuelleAnbieter } from "../../src/utils/anbieter-messung.ts";
import { messeSpeichern } from "../../src/utils/betriebsmessung.ts";

const NS_JE_MS = 1_000_000n;
const STUNDE_MS = 3_600_000;
const LANGSAM_MS = 300;
const FELDER_ANBIETER = ["route", "method", "status", "dauerMs", "anbieterMs"];

let hrNanos = 0n;
let jetztMs = 0;

const echteUhr = { hrtime: Reflect.get(process, "hrtime") };
Object.assign(process, { hrtime: Object.assign(() => [0, 0], { bigint: () => hrNanos }) });
mock.method(performance, "now", () => jetztMs);

after(() => {
  Object.assign(process, echteUhr);
});

afterEach(() => {
  hrNanos = 0n;
  jetztMs = 0;
});

function schritt(ms) {
  hrNanos += BigInt(Math.round(ms * 1000)) * (NS_JE_MS / 1000n);
  jetztMs += ms;
}

function aufbau() {
  const zeilen = [];
  const middleware = anfrageMessung(KEINE_TELEMETRIE, {
    zeit: { hrtime: () => hrNanos, jetzt: () => 10 * STUNDE_MS },
    schreibe: (zeile) => zeilen.push(zeile),
  });
  const anfrage = async (arbeit, req = {}) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    let fertig;
    middleware({ method: "GET", originalUrl: "/x", ...req }, res, () => {
      fertig = Promise.resolve(arbeit());
    });
    await fertig;
    res.emit("close");
  };
  return { zeilen, anfrage };
}

function anbieter(dauerMs) {
  return umhuelleAnbieter("telnyx", {
    sendSms: async () => {
      schritt(dauerMs);
    },
  });
}

const speichern = (dauerMs) =>
  messeSpeichern(async () => {
    schritt(dauerMs);
  });

test("Langsame Anfrage mit Anbieter-Aufruf: Zeile traegt anbieterMs, aber kein datenbankMs", async () => {
  const { zeilen, anfrage } = aufbau();
  const telnyx = anbieter(120);
  await anfrage(async () => {
    await telnyx.sendSms();
    schritt(LANGSAM_MS);
  });
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":420,"anbieterMs":120}']);
});

test("Langsame Anfrage mit Speichern: Zeile traegt datenbankMs, aber kein anbieterMs", async () => {
  const { zeilen, anfrage } = aufbau();
  await anfrage(async () => {
    await speichern(80);
    schritt(LANGSAM_MS);
  });
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":380,"datenbankMs":80}']);
});

test("Mehrere Aufrufe werden summiert, beide Felder in fester Reihenfolge", async () => {
  const { zeilen, anfrage } = aufbau();
  const telnyx = anbieter(100);
  await anfrage(async () => {
    await speichern(30);
    await telnyx.sendSms();
    await speichern(20);
    await telnyx.sendSms();
    schritt(LANGSAM_MS);
  });
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":550,"anbieterMs":200,"datenbankMs":50}']);
});

test("Die Summe wird erst am Ende auf ganze Millisekunden gerundet", async () => {
  const { zeilen, anfrage } = aufbau();
  await anfrage(async () => {
    await speichern(0.4);
    await speichern(0.2);
    schritt(LANGSAM_MS);
  });
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":301,"datenbankMs":1}']);
});

test("Ein Aufruf mit 0 ms ist ein Aufruf: das Feld steht mit 0 in der Zeile", async () => {
  const { zeilen, anfrage } = aufbau();
  const telnyx = anbieter(0);
  await anfrage(async () => {
    await telnyx.sendSms();
    await speichern(0);
    schritt(LANGSAM_MS);
  });
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":300,"anbieterMs":0,"datenbankMs":0}']);
});

test("Ohne solche Aufrufe fehlen beide Felder", async () => {
  const { zeilen, anfrage } = aufbau();
  await anfrage(async () => schritt(LANGSAM_MS));
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":300}']);
});

test("Gleichzeitige Anfragen zaehlen nur ihre eigenen Aufrufe", async () => {
  const { zeilen, anfrage } = aufbau();
  const telnyx = anbieter(70);
  await Promise.all([
    anfrage(async () => {
      await telnyx.sendSms();
      schritt(LANGSAM_MS);
    }),
    anfrage(
      async () => {
        await speichern(0);
        schritt(LANGSAM_MS);
      },
      { originalUrl: "/y" },
    ),
  ]);
  const gelesen = zeilen.map((zeile) => JSON.parse(zeile.slice("[langsam] ".length))).sort((a, b) => a.route.localeCompare(b.route));
  assert.deepEqual(gelesen.map((zeile) => Object.keys(zeile)), [FELDER_ANBIETER, ["route", "method", "status", "dauerMs", "datenbankMs"]]);
  assert.equal(gelesen[0].anbieterMs, 70);
  assert.equal(gelesen[1].datenbankMs, 0);
});

test("Aufrufe ausserhalb einer Anfrage laufen ohne Fehler und fliessen in keine spaetere Anfrage", async () => {
  const { zeilen, anfrage } = aufbau();
  await anbieter(500).sendSms();
  await speichern(500);
  await anfrage(async () => schritt(LANGSAM_MS));
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":300}']);
});

test("Scheiternder Speichern-Aufruf zaehlt seine Dauer und gibt den Fehler weiter", async () => {
  const { zeilen, anfrage } = aufbau();
  await anfrage(async () => {
    await assert.rejects(
      messeSpeichern(async () => {
        schritt(60);
        throw new Error("kaputt");
      }),
      /kaputt/,
    );
    schritt(LANGSAM_MS);
  });
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":360,"datenbankMs":60}']);
});

test("Scheiternder Anbieter-Aufruf zaehlt seine Dauer", async () => {
  const { zeilen, anfrage } = aufbau();
  const telnyx = umhuelleAnbieter("telnyx", {
    sendSms: async () => {
      schritt(90);
      throw new Error("kaputt");
    },
  });
  await anfrage(async () => {
    await assert.rejects(telnyx.sendSms(), /kaputt/);
    schritt(LANGSAM_MS);
  });
  assert.deepEqual(zeilen, ['[langsam] {"route":"/x","method":"GET","status":200,"dauerMs":390,"anbieterMs":90}']);
});
