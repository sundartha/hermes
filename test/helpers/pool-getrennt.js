import pg from "pg";

export function merkeTrennungen(pool) {
  const getrennt = [];
  pool.on("connect", (client) => getrennt.push(new Promise((fertig) => client.once("end", fertig))));
  return () => Promise.all(getrennt);
}

export function merkeTrennungenNeuerPools(t) {
  const Unveraendert = pg.Pool;
  const abwarten = [];
  t.after(() => {
    pg.Pool = Unveraendert;
  });
  pg.Pool = class PoolMitTrennungen extends Unveraendert {
    constructor(optionen) {
      super(optionen);
      abwarten.push(merkeTrennungen(this));
    }
  };
  return () => Promise.all(abwarten.map((getrennt) => getrennt()));
}
