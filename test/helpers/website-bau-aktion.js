import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";

const WURZEL = resolve(import.meta.dirname, "../..");
const BAU_AKTION = "./.github/actions/website-bauen";

export function mitSchrittenDerBauAktion(job) {
  const steps = job.steps.flatMap((schritt) => {
    if (schritt.uses !== BAU_AKTION) return [schritt];
    const aktion = parse(readFileSync(join(WURZEL, BAU_AKTION, "action.yml"), "utf8"));
    return aktion.runs.steps.map((innen) => ({ ...innen, if: schritt.if }));
  });
  return { ...job, steps };
}
