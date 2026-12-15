import { EventEmitter } from "node:events";
import { mock } from "node:test";
import pg from "pg";

export const TAKT_MS = 60000;
export const FRIST_MS = 5000;

export function zeitgeberAn(apis) {
  mock.timers.reset();
  mock.timers.enable({ apis });
}

export function zeitgeberAus() {
  mock.timers.reset();
}

export async function minuteVergeht(t, verhalten, { offeneVerbindungen }) {
  const { warteBis } = await import("../pg-helpers.js");
  for (const schrittMs of [FRIST_MS, TAKT_MS - FRIST_MS]) {
    mock.timers.tick(schrittMs);
    await warteBis(t, { quellen: [verhalten.ereignisse] }, () => verhalten.offen() === offeneVerbindungen);
  }
}

export function clientVerhalten(abfrage) {
  const Basis = pg.Client;
  const angelegt = [];
  const ereignisse = new EventEmitter();
  pg.Client = class VerhaltenClient extends Basis {
    constructor(optionen) {
      super(optionen);
      const echteAbfrage = this.query;
      const echtesEnde = this.end.bind(this);
      this.beendet = false;
      this.query = (...argumente) => abfrage(this, echteAbfrage, ...argumente);
      this.end = () => {
        this.beendet = true;
        ereignisse.emit("aenderung", "beendet");
        return echtesEnde();
      };
      angelegt.push(this);
      ereignisse.emit("aenderung", "angelegt");
    }
  };
  return {
    angelegt,
    ereignisse,
    offen: () => angelegt.filter((client) => !client.beendet).length,
    zuruecksetzen: () => {
      pg.Client = Basis;
    },
  };
}

export const haengt = () => new Promise(() => {});
