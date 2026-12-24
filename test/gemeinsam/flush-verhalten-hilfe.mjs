import { mock } from "node:test";

export const TABELLE_DES_FLUSHS = "tenant";
const TABELLE_VERSTECKT = "tenant_versteckt";
const SCHREIBEN_DES_FLUSHS = /^\s*INSERT INTO tenant\b/;

let laufenderMandant = 0;

export function offeneAenderungFuerDenFlush(speicher) {
  laufenderMandant += 1;
  speicher.load().tenants.push({ id: `t_flush_${String(process.pid)}_${String(laufenderMandant)}`, status: "active" });
}

export const FLUSH_HINDERNIS = /tenant/;

export function hindernisFuerDenFlush(speicher) {
  laufenderMandant += 1;
  const kaputt = { id: `t_flush_hindernis_${String(process.pid)}_${String(laufenderMandant)}`, status: null };
  speicher.load().tenants.push(kaputt);
  return () => {
    const { tenants } = speicher.load();
    tenants.splice(tenants.indexOf(kaputt), 1);
  };
}

async function umbenennen(db, von, nach) {
  const { rows } = await db.query("SELECT current_user AS rolle");
  await db.exec(
    `RESET ROLE; ALTER TABLE ${von} RENAME TO ${nach}; SET ROLE ${rows[0].rolle};`,
  );
}

export async function tabelleDesFlushsVerstecken(db) {
  await umbenennen(db, TABELLE_DES_FLUSHS, TABELLE_VERSTECKT);
}

export async function tabelleDesFlushsZurueck(db) {
  await umbenennen(db, TABELLE_VERSTECKT, TABELLE_DES_FLUSHS);
}

export async function mitGescheitertemFlush(db, speicher, aufruf) {
  await speicher.drainFlushes();
  await tabelleDesFlushsVerstecken(db);
  try {
    offeneAenderungFuerDenFlush(speicher);
    speicher.save();
    await speicher.drainFlushes().catch(() => {});
    return await aufruf();
  } finally {
    await tabelleDesFlushsZurueck(db);
    speicher.save();
    await speicher.drainFlushes();
  }
}

export async function mitHaengendemFlush(pool, speicher, aufruf) {
  await speicher.drainFlushes();
  const echteVerbindung = pool.connect.bind(pool);
  const festgehalten = [];
  const beobachtet = mock.method(pool, "connect", async () => {
    const client = await echteVerbindung();
    return {
      release: () => client.release(),
      query: (text, ...weitere) => {
        if (!SCHREIBEN_DES_FLUSHS.test(String(text))) return client.query(text, ...weitere);
        return new Promise((fertig, fehler) => {
          festgehalten.push(() => client.query(text, ...weitere).then(fertig, fehler));
        });
      },
    };
  });
  try {
    offeneAenderungFuerDenFlush(speicher);
    speicher.save();
    return await aufruf();
  } finally {
    beobachtet.mock.restore();
    for (const freigeben of festgehalten) freigeben();
    await speicher.drainFlushes();
  }
}
