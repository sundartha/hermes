import { antwortMitFrist } from "./antwort-mit-frist.js";
import { t } from "./i18n.js";
import { MINUTENVERBRAUCH_URL } from "./routes.js";
import { fill, landNamen, vergleicheNamen } from "./subscribe.js";

const FRIST_MS = 30_000;
const AUFGELOESTER_CODE_MEHRERER_INSELN = "AN";

const zielName = (code) =>
  code === AUFGELOESTER_CODE_MEHRERER_INSELN ? t("minutenverbrauch.antillen") : landNamen(code.split("/"));

const spanneAlsText = ([von, bis]) => (von === bis ? `${von}` : fill(t("minutenverbrauch.spanne"), { von, bis }));

export async function ladeMinutenverbrauch() {
  const { body } = await antwortMitFrist(MINUTENVERBRAUCH_URL, { fristMs: FRIST_MS });
  return body;
}

export function verbrauchszeilen({ laender }, nummernland) {
  return laender
    .filter(({ verbrauch }) => verbrauch[nummernland])
    .map(({ land, verbrauch }) => ({
      land: zielName(land),
      festnetz: spanneAlsText(verbrauch[nummernland].festnetz),
      handy: spanneAlsText(verbrauch[nummernland].handy),
    }))
    .sort((eine, andere) => vergleicheNamen(eine.land, andere.land));
}
