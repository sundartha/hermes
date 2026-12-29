import { EventEmitter } from "node:events";

import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { warteBis } from "../pg-helpers.js";

export const ZUORDNUNG_SPERREN_SQL = "LOCK TABLE anrufstart_marker IN EXCLUSIVE MODE";

export async function gleichzeitigZugestellt(t, { adresse, sperre }, zustellungen) {
  const sperren = await sperrAenderungen(t, adresse);
  const beantwortet = new EventEmitter();
  return mitVerbindung(adresse, async (halter) => {
    await halter.query("BEGIN");
    await halter.query(sperre);
    let fertig = 0;
    const antworten = [];
    try {
      for (const stelleZu of zustellungen) {
        antworten.push(
          stelleZu().finally(() => {
            fertig += 1;
            beantwortet.emit("aenderung");
          }),
        );
        await warteBis(t, { quellen: [sperren, beantwortet] }, async () => {
          const { sitzungen } = await sperren.lesen();
          return fertig + sitzungen.filter(({ wartet }) => wartet).length >= antworten.length;
        });
      }
    } finally {
      await halter.query("COMMIT");
    }
    return Promise.all(antworten);
  });
}
