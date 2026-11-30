import { PROBE_AGENT_MAENGEL, PROBE_MANGEL, PROBE_VORAB_METHODE } from "../../src/begriffe/anrufe.ts";

const NICHT_LESBAR = "vorab_nicht_lesbar";
const MAENGEL = Object.freeze([...Object.values(PROBE_MANGEL), ...PROBE_AGENT_MAENGEL]);
export const VORAB_GRUENDE = Object.freeze([...MAENGEL, NICHT_LESBAR]);

export function vorabBauen({ senden, auftraggeber, vorname }) {
  return async () => {
    try {
      const antwort = await senden({ method: PROBE_VORAB_METHODE, params: { auftraggeber, vorname } });
      if (!antwort.ok) return [NICHT_LESBAR];
      const { maengel } = JSON.parse(await antwort.text()).result;
      return maengel.every((mangel) => MAENGEL.includes(mangel)) ? maengel : [NICHT_LESBAR];
    } catch {
      return [NICHT_LESBAR];
    }
  };
}
