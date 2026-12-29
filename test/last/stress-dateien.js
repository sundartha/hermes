import { ERSATZ_WERTE_LASTLAUF } from "../../scripts/last/arten.mjs";
import { laufeStufen } from "../../scripts/last/stress.mjs";

const STUFEN = [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const GESUND = { verloreneAnrufe: 0, eventloopP99Ms: { hoechst: 20 }, dbPoolWartend: { hoechst: 0 } };
const UNTER_UEBERLAST = { ...GESUND, verloreneAnrufe: 9 };
const NICHT_BEI_RENDER = { cpu: { nichtGemessen: "render_nicht_erreichbar" }, speicher: { nichtGemessen: "render_nicht_erreichbar" } };

export const POOL_STAUT = { dbPoolWartend: { hoechst: 3 } };
export const OHNE_EREIGNISSCHLEIFE = { eventloopP99Ms: { nichtGemessen: "grafana_nicht_erreichbar" } };

function misst(ergebnis, { verloreneAnrufe, ...server }) {
  const amEnde = { dbPoolWartendAmEnde: { wert: 0 }, warteschlangeAlterS: { hoechst: 1 }, warteschlangeAlterSAmEnde: { wert: 0 } };
  const ressourcen = { server: { ...NICHT_BEI_RENDER, ...server, ...amEnde }, datenbank: NICHT_BEI_RENDER, ersatz: { cpuProzent: { hoechst: 10 } } };
  return { ...ergebnis, verloreneAnrufe, anrufe: [], ressourcen };
}

export async function stressDateien(ergebnis, imAnstieg = {}) {
  let ueberlastVorbei = false;
  const fuehreAus = async (_befehl, { rate, belege }) => {
    if (belege) ueberlastVorbei = true;
    const abweichung = ueberlastVorbei ? {} : imAnstieg[rate];
    return misst(ergebnis, belege ? UNTER_UEBERLAST : { ...GESUND, ...abweichung });
  };
  const konfiguration = { wartezeiten: ERSATZ_WERTE_LASTLAUF.wartezeiten, bestandskunden: { start: 0 } };
  const { kurve, ...lauf } = await laufeStufen({ fuehreAus, k6Befehl: [], konfiguration, jetztMs: () => 0 });
  return { ...lauf, kurve: JSON.stringify(kurve) };
}

export function hielt(ergebnis, stufe) {
  const zuVielFuerDenPool = STUFEN.find((naechste) => naechste > stufe);
  return stressDateien(ergebnis, { [zuVielFuerDenPool]: POOL_STAUT });
}
