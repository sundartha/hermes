import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

export const OFFEN = "offen";
export const BEENDET = "beendet";

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

export function gestellteZeit(t) {
  steuereTestUhr({ art: "anhalten" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return {
    async vergehen(ms) {
      await naechsteRunde();
      for (let vergangen = 0; vergangen < ms; vergangen += 1) {
        steuereTestUhr({ art: "vorstellen", ms: 1 });
        t.mock.timers.tick(1);
        await naechsteRunde();
      }
    },
    async stand(warten) {
      let stand = OFFEN;
      const beendet = () => (stand = BEENDET);
      warten.then(beendet, beendet);
      await naechsteRunde();
      return stand;
    },
  };
}
