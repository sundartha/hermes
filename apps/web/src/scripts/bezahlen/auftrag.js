import { melde, verbergeMeldung } from "./meldung.js";
import { standDesAbos } from "./stand.js";

async function schicke(sende) {
  try {
    await sende();
    return { angenommen: true };
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return { angenommen: false, code: fehler.code };
  }
}

async function fuehreAusUndGlaubeDemFrischenStand({ knopfId, sende, erreicht, zeige, texte, grund }) {
  const knopf = document.getElementById(knopfId);
  knopf.disabled = true;
  verbergeMeldung();
  const { angenommen, code } = await schicke(sende);
  const gefunden = await standDesAbos();
  knopf.disabled = false;
  zeige(gefunden);
  const { ansicht, stand } = gefunden;
  if (stand ? erreicht(stand.subscription) : angenommen) return melde(texte.erledigt);
  if (stand) {
    const { text, gescheitert } = grund?.(stand.subscription, code) ?? { text: texte.gescheitert, gescheitert: true };
    return melde(text, { gescheitert });
  }
  if (ansicht !== "frei") melde(texte.ungewiss);
}

export function verbinde(auftrag) {
  document.getElementById(auftrag.knopfId).addEventListener("click", () => fuehreAusUndGlaubeDemFrischenStand(auftrag));
}
