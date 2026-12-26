import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pg from "pg";

import { warteBis } from "../pg-helpers.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";

const NUMMER_EINFUEGEN = /^\s*INSERT\s+INTO\s+number\b/i;
const WARTENDE_AUF = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))`;

export function nummerVorDemCommitAnhalten(runner) {
  const { promise: erreicht, resolve: melden } = Promise.withResolvers();
  const { promise: frei, resolve: weiter } = Promise.withResolvers();
  const withClient = (arbeit) =>
    runner.withClient((client) => {
      let eingefuegt = false;
      const query = async (text, werte) => {
        if (eingefuegt && text === "COMMIT") {
          const { rows } = await client.query("SELECT pg_backend_pid() AS pid");
          melden(rows[0].pid);
          await frei;
        }
        const ergebnis = await client.query(text, werte);
        eingefuegt ||= NUMMER_EINFUEGEN.test(text);
        return ergebnis;
      };
      return arbeit({ ...client, query });
    });
  return { runner: { withClient }, erreicht, weiter };
}

async function beobachterFuer(t, adresse) {
  const beobachter = new pg.Client({ connectionString: adresse });
  beobachter.on("error", () => {});
  await beobachter.connect();
  t.after(() => beobachter.end());
  return beobachter;
}

export async function neben(t, { adresse, halt, offen, daneben }) {
  const sperren = await sperrAenderungen(t, adresse);
  const beobachter = await beobachterFuer(t, adresse);
  const beendet = new EventEmitter();
  const laufOffen = offen();
  let laufDaneben;
  try {
    const ohneHalt = laufOffen.then((ergebnis) => {
      throw new Error(`Testaufbau: Der erste Kunde wurde fertig, ohne vor dem COMMIT seiner Nummer anzuhalten: ${JSON.stringify(ergebnis)}`);
    });
    const pid = await Promise.race([halt.erreicht, ohneHalt]);
    let fertig = false;
    laufDaneben = daneben().finally(() => {
      fertig = true;
      beendet.emit("aenderung");
    });
    const ausgang = await warteBis(t, { quellen: [sperren, beendet] }, async () => {
      if (fertig) return "fertig";
      const { rows } = await beobachter.query(WARTENDE_AUF, [pid]);
      return rows[0].anzahl > 0 && "wartet";
    });
    assert.equal(ausgang, "fertig", "der zweite Kunde wartet auf die offene Transaktion des ersten");
  } finally {
    halt.weiter();
    await Promise.allSettled([laufOffen, laufDaneben]);
  }
  return { offen: await laufOffen, daneben: await laufDaneben };
}
