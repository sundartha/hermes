import { mock } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";

export const TABELLE_DES_FLUSHS = "number";
const TABELLE_VERSTECKT = "number_versteckt";
const SCHREIBEN_DES_FLUSHS = /^\s*INSERT INTO number\b/;

let laufendeNummer = 0;

export function offeneAenderungFuerDenFlush(speicher) {
  laufendeNummer += 1;
  speicher.load().numbers.push({
    id: `num_flush_${String(process.pid)}_${String(laufendeNummer)}`,
    tenantId: BOOTSTRAP_TENANT_ID,
    e164: null,
    provider: "telnyx",
    country: "US",
    status: NUMBER_STATUS.RELEASED,
    providerNumberId: null,
    paymentIntentId: null,
  });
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
