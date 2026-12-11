import { EventEmitter } from "node:events";
import { istSchreibend } from "../helpers/speicher-aenderung-melden.js";

const EREIGNIS_AENDERUNG = "aenderung";

export const pgliteAenderungen = new EventEmitter();
pgliteAenderungen.setMaxListeners(0);

const aenderungMelden = () => pgliteAenderungen.emit(EREIGNIS_AENDERUNG, "datenbank");

const sqlText = (teile) => (Array.isArray(teile) ? teile.join(" ") : teile);

function meldenWennSchreibend(versprechen, schreibend) {
  return versprechen.then((ergebnis) => {
    if (schreibend) aenderungMelden();
    return ergebnis;
  });
}

const NAECHSTE_TRANSAKTION_SQL = "SELECT pg_snapshot_xmax(pg_current_snapshot())::text AS naechste";

function transaktionenBeobachten(pg) {
  let bekannteNaechste = null;
  const nachTransaktionMelden = async () => {
    const { rows } = await pg.query(NAECHSTE_TRANSAKTION_SQL);
    const naechste = rows[0]?.naechste ?? null;
    const geschrieben = bekannteNaechste === null || naechste !== bekannteNaechste;
    bekannteNaechste = naechste;
    if (geschrieben) aenderungMelden();
  };
  return (argumente) =>
    pg.transaction(...argumente).then((ergebnis) => {
      nachTransaktionMelden().catch(() => {});
      return ergebnis;
    });
}

function eineRundeDerEreignisschleife() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

export function abfragenZaehlendeHuelle(pg, laufend) {
  const mitzaehlen = (versprechen) => {
    laufend.add(versprechen);
    const austragen = () => laufend.delete(versprechen);
    versprechen.then(austragen, austragen);
    return versprechen;
  };
  const transaktionMitMeldung = transaktionenBeobachten(pg);
  const gezaehlt = {
    query: (text, ...rest) => mitzaehlen(meldenWennSchreibend(pg.query(text, ...rest), istSchreibend(text))),
    exec: (text, ...rest) => mitzaehlen(meldenWennSchreibend(pg.exec(text, ...rest), istSchreibend(text))),
    transaction: (...argumente) => mitzaehlen(transaktionMitMeldung(argumente)),
    sql: (teile, ...rest) => mitzaehlen(meldenWennSchreibend(pg.sql(teile, ...rest), istSchreibend(sqlText(teile)))),
  };
  return new Proxy(pg, {
    get(ziel, name) {
      if (Object.hasOwn(gezaehlt, name)) return gezaehlt[name];
      const wert = Reflect.get(ziel, name, ziel);
      return typeof wert === "function" ? wert.bind(ziel) : wert;
    },
  });
}

export async function abwartenBisNichtsMehrLaeuft(laufend, vorJederRunde) {
  do {
    await vorJederRunde?.();
    await Promise.allSettled([...laufend]);
    await eineRundeDerEreignisschleife();
  } while (laufend.size > 0);
}
