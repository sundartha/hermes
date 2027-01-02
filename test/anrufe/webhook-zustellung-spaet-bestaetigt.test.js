import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { config } from "../../src/config.ts";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZUGRIFFSFRIST_MS = 1000;
const RUECKRUFE = { beiSpaeterFreigabe: () => {}, beiSpaeterFehler: () => {} };
const meldung = (name) => ({ anker: [`${name}-kennung`, `${name}-inhalt`], callSid: `CA_${name}` });

function mitSpaeterBestaetigung(db) {
  let halt = null;
  let erreichbar = true;
  const pruefeErreichbar = (text) => {
    if (!erreichbar && text.startsWith("BEGIN")) throw new Error("Datenbank nicht erreichbar");
  };
  const antworte = async (text, ergebnis) => {
    if (!halt || !text.startsWith(halt.anweisung)) return ergebnis;
    const { ausgefuehrt, freigabe } = halt;
    halt = null;
    ausgefuehrt.resolve();
    await freigabe.promise;
    return ergebnis;
  };
  return {
    query: async (text, werte) => {
      pruefeErreichbar(text);
      return antworte(text, await db.query(text, werte));
    },
    exec: async (text) => {
      pruefeErreichbar(text);
      return antworte(text, await db.exec(text));
    },
    setzeErreichbar: (wert) => {
      erreichbar = wert;
    },
    halteZurueck: (anweisung) => {
      halt = { anweisung, ausgefuehrt: Promise.withResolvers(), freigabe: Promise.withResolvers() };
      return { ausgefuehrt: halt.ausgefuehrt.promise, bestaetige: halt.freigabe.resolve };
    },
  };
}

async function starteInstanz(datenbank, modul) {
  poolAufTestdatenbank(datenbank);
  const { webhookZustellung } = await oeffneSpeicherAn(await modul());
  return webhookZustellung;
}

mock.timers.enable({ apis: ["setTimeout"] });
Object.assign(config.store, pgSpeicherKonfiguration("postgres://spaet-bestaetigt.invalid/hermes"));
config.auth.webhookZustellungSecret = WEBHOOK_ZUSTELLUNG_SECRET;
const datenbank = await neueHermesDatenbank();
const datenbankVonA = mitSpaeterBestaetigung(datenbank);
const a = await starteInstanz(datenbankVonA, () => import("../../src/store/eingang.js?instanz=a"));
const b = await starteInstanz(datenbank, () => import("../../src/store/eingang.js?instanz=b"));

async function bestaetigeErstNachDerFrist(anweisung, starteZugriff, { danachErreichbar = true } = {}) {
  const { ausgefuehrt, bestaetige } = datenbankVonA.halteZurueck(anweisung);
  const abgelehnt = assert.rejects(starteZugriff(), { frist: true }, "Instanz A gibt nach der Frist auf");
  await ausgefuehrt;
  mock.timers.tick(ZUGRIFFSFRIST_MS);
  await abgelehnt;
  datenbankVonA.setzeErreichbar(danachErreichbar);
  bestaetige();
  await offeneArbeitAbwarten();
  datenbankVonA.setzeErreichbar(true);
}

describe("Die Datenbank antwortet Instanz A erst nach der Frist, danach stellt Telnyx dieselbe Meldung an Instanz B zu", () => {
  it("A hatte die Meldung angenommen: B darf sie sofort selbst verarbeiten", async () => {
    const angenommen = meldung("angenommen");

    await bestaetigeErstNachDerFrist("COMMIT", () => a.annehmen(angenommen, RUECKRUFE));

    const { eigen } = await b.annehmen(angenommen);
    assert.equal(eigen, true, "die verspätete Annahme von A blockiert B nicht");
  });

  it("A war mit der Annahme noch nicht fertig und erreicht die Datenbank danach nicht mehr: sie wird zurückgenommen, und B darf die Meldung sofort selbst verarbeiten", async () => {
    const unfertig = meldung("unfertig");

    await bestaetigeErstNachDerFrist("INSERT INTO webhook_zustellung", () => a.annehmen(unfertig, RUECKRUFE), {
      danachErreichbar: false,
    });

    const { eigen } = await b.annehmen(unfertig);
    assert.equal(eigen, true, "die abgebrochene Annahme von A blockiert B nicht");
  });

  it("A hatte die Meldung von einer ausgefallenen Instanz übernommen: B darf sie sofort selbst verarbeiten", async () => {
    const uebernommen = meldung("uebernommen");
    const ausgefallen = await b.annehmen(uebernommen);

    await bestaetigeErstNachDerFrist("COMMIT", () => a.uebernehmen(ausgefallen.kennung, uebernommen, RUECKRUFE));

    const { eigen } = await b.annehmen(uebernommen);
    assert.equal(eigen, true, "die verspätete Übernahme durch A blockiert B nicht");
  });

  it("B verarbeitet die Meldung schon: sie bleibt bei B und wird nicht doppelt verarbeitet", async () => {
    const vergeben = meldung("vergeben");
    const vonB = await b.annehmen(vergeben);

    await bestaetigeErstNachDerFrist("ROLLBACK", () => a.annehmen(vergeben, RUECKRUFE));

    const { eigen, kennung } = await b.annehmen(vergeben);
    assert.deepEqual({ eigen, kennung }, { eigen: false, kennung: vonB.kennung }, "die Annahme von B besteht weiter");
  });
});
