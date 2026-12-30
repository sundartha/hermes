import { EventEmitter } from "node:events";
import { istSchreibend, schreibBeobachter } from "../helpers/speicher-aenderung-melden.js";

const EREIGNIS_AENDERUNG = "aenderung";

export const testdatenbankAenderungen = new EventEmitter();
testdatenbankAenderungen.setMaxListeners(0);

const aenderungMelden = () => testdatenbankAenderungen.emit(EREIGNIS_AENDERUNG, "datenbank");

const sqlText = (teile) => (Array.isArray(teile) ? teile.join(" ") : teile);

function meldenWennSchreibend(versprechen, schreibend) {
  return versprechen.then((ergebnis) => {
    if (schreibend) aenderungMelden();
    return ergebnis;
  });
}

function mitErsetzten(ziel, ersetzt) {
  return new Proxy(ziel, {
    get(original, name) {
      if (Object.hasOwn(ersetzt, name)) return ersetzt[name];
      const wert = Reflect.get(original, name, original);
      return typeof wert === "function" ? wert.bind(original) : wert;
    },
  });
}

function transaktionMitMarkierung(transaktion, markieren) {
  const markiert = (methode, text) => (erstes, ...rest) => {
    if (istSchreibend(text(erstes))) markieren();
    return transaktion[methode](erstes, ...rest);
  };
  const alsText = (erstes) => erstes;
  return mitErsetzten(transaktion, {
    query: markiert("query", alsText),
    exec: markiert("exec", alsText),
    sql: markiert("sql", sqlText),
  });
}

function transaktionenBeobachten(pg) {
  return (rueckruf, ...rest) => {
    let geschrieben = false;
    const markieren = () => {
      geschrieben = true;
    };
    const versprechen = pg.transaction((transaktion) => rueckruf(transaktionMitMarkierung(transaktion, markieren)), ...rest);
    return versprechen.then((ergebnis) => {
      if (geschrieben) aenderungMelden();
      return ergebnis;
    });
  };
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
  const meldet = schreibBeobachter();
  const gezaehlt = {
    query: (text, ...rest) => mitzaehlen(meldenWennSchreibend(pg.query(text, ...rest), meldet(text))),
    exec: (text, ...rest) => mitzaehlen(meldenWennSchreibend(pg.exec(text, ...rest), meldet(text))),
    transaction: (...argumente) => mitzaehlen(transaktionMitMeldung(...argumente)),
    sql: (teile, ...rest) => mitzaehlen(meldenWennSchreibend(pg.sql(teile, ...rest), meldet(sqlText(teile)))),
  };
  return mitErsetzten(pg, gezaehlt);
}

export async function abwartenBisNichtsMehrLaeuft(laufend, vorJederRunde) {
  do {
    await vorJederRunde?.();
    await Promise.allSettled([...laufend]);
    await eineRundeDerEreignisschleife();
  } while (laufend.size > 0);
}
