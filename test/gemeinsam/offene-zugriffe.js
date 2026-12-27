import { EventEmitter, once } from "node:events";
import pg from "pg";

const zugriffe = Object.assign(new EventEmitter(), { offen: new Set() });

export const naechsteRunde = () => new Promise(setImmediate);

export const offeneZugriffeNeuPruefen = () => zugriffe.emit("geaendert");

export function zugriffZaehlen() {
  const zugriff = Symbol("zugriff");
  zugriffe.offen.add(zugriff);
  return function beenden() {
    if (!zugriffe.offen.delete(zugriff)) return false;
    offeneZugriffeNeuPruefen();
    return true;
  };
}

export async function keineLesefristDurchUhrsprungAusloesen({ nichtLaengerWarten = () => false } = {}) {
  await naechsteRunde();
  const vorDemSprungBegonnen = [...zugriffe.offen];
  while (vorDemSprungBegonnen.some((zugriff) => zugriffe.offen.has(zugriff)) && !nichtLaengerWarten()) {
    await once(zugriffe, "geaendert");
    await naechsteRunde();
  }
}

export function poolZugriffeZaehlen() {
  const Ungezaehlt = pg.Pool;
  pg.Pool = class GezaehlterPool extends Ungezaehlt {
    async #ausleihen() {
      const beenden = zugriffZaehlen();
      try {
        const verbindung = await super.connect();
        const loslassen = verbindung.release;
        verbindung.release = (...werte) => {
          loslassen(...werte);
          beenden();
        };
        return verbindung;
      } catch (fehler) {
        beenden();
        throw fehler;
      }
    }

    connect(rueckruf) {
      const ausleihe = this.#ausleihen();
      if (!rueckruf) return ausleihe;
      ausleihe.then(
        (verbindung) => rueckruf(undefined, verbindung, verbindung.release),
        (fehler) => rueckruf(fehler, undefined, () => {}),
      );
    }
  };
}
