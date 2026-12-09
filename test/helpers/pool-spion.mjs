import pg from "pg";

export const POOL_OFFEN_MARKE = "POOL-SPION offen:";
export const POOL_ZU_MARKE = "POOL-SPION alle geschlossen:";

const offene = new Set();
let angelegt = 0;
const UrPool = pg.Pool;

pg.Pool = class BeobachteterPool extends UrPool {
  constructor(...argumente) {
    super(...argumente);
    angelegt += 1;
    offene.add(this);
  }

  end(...argumente) {
    offene.delete(this);
    return super.end(...argumente);
  }
};

process.on("exit", () => {
  const zeile = offene.size > 0 ? `${POOL_OFFEN_MARKE} ${offene.size}` : `${POOL_ZU_MARKE} ${angelegt}`;
  process.stderr.write(`${zeile}\n`);
});
