import { startCheckoutSession } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { fuehrtVomKaufWeg } from "../bezahlen/hindernisse.js";
import { gewaehlterTarif } from "../bezahlen/seite.js";
import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";
import { PAYMENT, section } from "./sitzung.js";

const TITLES = Object.freeze({
  [PAYMENT.ARRIVED]: "nummer.zahlungDa",
  [PAYMENT.RUNNING]: "nummer.zahlungLaeuft",
  [PAYMENT.ENDED]: "nummer.keinAbo",
});

const byId = (id) => document.getElementById(id);
const area = byId("kb-nach-kauf");
const title = byId("kb-nach-kauf-titel");
const signedOutPart = byId("kb-nach-kauf-abgemeldet");
const nothingNew = byId("kb-noch-nicht");
const checkAgain = byId("kb-pruefen");

function draw(payment) {
  area.hidden = !payment;
  title.textContent = payment ? t(TITLES[payment]) : "";
  signedOutPart.hidden = payment !== PAYMENT.ARRIVED;
}

checkAgain.addEventListener("click", async () => {
  checkAgain.disabled = true;
  nothingNew.hidden = true;
  try {
    await startCheckoutSession(gewaehlterTarif().slug);
  } catch (err) {
    if (err.code === "already_paid") return fuehrtVomKaufWeg(err);
    console.error("[kundenbereich]", err);
  }
  nothingNew.hidden = false;
  checkAgain.disabled = false;
});
beiRueckkehrAusZwischenspeicher(() => {
  checkAgain.disabled = false;
});
section({ select: ({ payment }) => payment ?? null, draw });
