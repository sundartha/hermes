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

async function fuehreAusUndGlaubeDemFrischenStand({ sende, erreicht, zeige, texte, grund }) {
  verbergeMeldung();
  const { angenommen, code, gefunden } = await imAuftrag(async () => ({ ...(await schicke(sende)), gefunden: await standDesAbos() }));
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
