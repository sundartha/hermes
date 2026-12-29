import { melde, verbergeMeldung } from "./meldung.js";
import { imAuftrag } from "./sperre.js";
import { standDesAbos } from "../../bezahlen/stand.js";

async function schicke(sende) {
  try {
    await sende();
    return { angenommen: true };
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return { angenommen: false, code: fehler.code };
  }
}

async function fuehreAusUndGlaubeDemFrischenStand({ sende, erreicht, zeige, texte, grund, werte }) {
  verbergeMeldung();
  const { angenommen, code, gefunden } = await imAuftrag(async () => ({ ...(await schicke(sende)), gefunden: await standDesAbos() }));
  zeige(gefunden);
  const { ansicht, stand } = gefunden;
  if (stand ? erreicht(stand.subscription) : angenommen) return melde(texte.erledigt, { werte });
  if (stand) {
    const { text, ...art } = grund?.(stand.subscription, code) ?? { text: texte.gescheitert, gescheitert: true };
    return melde(text, art);
  }
  if (ansicht !== "frei") melde(texte.ungewiss, { werte });
}

export function verbinde(knopf, auftragBeimKlick) {
  knopf.addEventListener("click", () => fuehreAusUndGlaubeDemFrischenStand(auftragBeimKlick()));
}
