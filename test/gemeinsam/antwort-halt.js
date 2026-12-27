import { EventEmitter } from "node:events";
import pg from "pg";

export const HALT_MELDUNG = "Testaufbau: Haltepunkt erreicht";
const OFFEN = "in progress";
const STAND_SQL = "SELECT pg_xact_status($1::xid8) AS stand";

const haltepunkte = new Map();

export const halteEreignisse = new EventEmitter();

export const haltMelden = (name) => `RAISE NOTICE USING MESSAGE = '${HALT_MELDUNG}', DETAIL = '${name} ' || pg_current_xact_id();`;

function haltepunkt(name) {
  if (!haltepunkte.has(name)) {
    const punkt = { anzahl: 0, frei: false };
    punkt.freigabe = new Promise((erfuellen) => {
      punkt.freigeben = () => {
        punkt.frei = true;
        erfuellen();
      };
    });
    haltepunkte.set(name, punkt);
  }
  return haltepunkte.get(name);
}

export const haltAnzahl = (name) => haltepunkt(name).anzahl;

export const haltFreigeben = (name) => haltepunkt(name).freigeben();

export const haeltGeradeAntworten = () => [...haltepunkte.values()].some(({ anzahl, frei }) => anzahl > 0 && !frei);

function erreichen(name) {
  const punkt = haltepunkt(name);
  punkt.anzahl += 1;
  halteEreignisse.emit("aenderung", "halt");
  return punkt;
}

export function mitAntwortHalt(senden, waehrendDesHalts = (freigabe) => freigabe) {
  const vorgemerkt = new Map();

  function beiMeldung({ message, detail }) {
    if (message !== HALT_MELDUNG) return;
    const [name, transaktion] = detail.split(" ");
    vorgemerkt.set(name, transaktion);
  }

  async function transaktionBeendet() {
    const [transaktion] = vorgemerkt.values();
    const stand = await senden(STAND_SQL, [transaktion]).then(({ rows }) => rows[0].stand, () => OFFEN);
    return stand !== OFFEN;
  }

  async function nachDerTransaktionHalten() {
    if (vorgemerkt.size === 0 || !(await transaktionBeendet())) return;
    const erreicht = [...vorgemerkt.keys()].map(erreichen);
    vorgemerkt.clear();
    if (erreicht.some(({ frei }) => !frei)) await waehrendDesHalts(Promise.all(erreicht.map(({ freigabe }) => freigabe)));
  }

  async function query(text, werte) {
    const [antwort] = await Promise.allSettled([senden(text, werte, beiMeldung)]);
    await nachDerTransaktionHalten();
    if (antwort.status === "rejected") throw antwort.reason;
    return antwort.value;
  }

  return { query, beiMeldung };
}

export function poolMitAntwortHalt() {
  const OhneHalt = pg.Pool;
  pg.Pool = class PoolMitHalt extends OhneHalt {
    async connect() {
      const verbindung = await super.connect();
      const senden = verbindung.query;
      const loslassen = verbindung.release;
      const { query, beiMeldung } = mitAntwortHalt((text, werte) => senden.call(verbindung, text, werte));
      verbindung.on("notice", beiMeldung);
      verbindung.query = query;
      verbindung.release = (...werte) => {
        verbindung.off("notice", beiMeldung);
        delete verbindung.query;
        verbindung.release = loslassen;
        loslassen(...werte);
      };
      return verbindung;
    }
  };
}
