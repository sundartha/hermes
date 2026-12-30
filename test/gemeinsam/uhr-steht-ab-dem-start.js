const ZEITQUELLE = new URL("../../src/utils/zeitquelle.ts", import.meta.url).href;

export const UHR_STEHT_AB_DEM_START = Object.freeze({
  NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(`import { steuereTestUhr } from "${ZEITQUELLE}"; steuereTestUhr({ art: "anhalten" });`)}`,
});
