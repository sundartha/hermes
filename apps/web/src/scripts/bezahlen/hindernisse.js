import { t } from "../../lib/i18n.js";
import { markiere, melde, setzeZustimmung } from "./kaufformular.js";

const element = (id) => document.getElementById(id);

const OHNE_KAUF = {
  already_paid: ({ fehler }) => location.assign(fehler.body.rueckkehr),
  subscription_exists: ({ ansicht }) => ansicht.zeigeBestehendesAbo(),
};

export async function fuehrtVomKaufWeg(fehler, ansicht) {
  const weg = OHNE_KAUF[fehler?.code];
  if (!weg) return false;
  await weg({ fehler, ansicht });
  return true;
}

const AM_KNOPF = {
  account_exists({ tarif }) {
    element("anmeldenWeiter").href = `/auth/login?tarif=${tarif}`;
    element("kontoHindernis").hidden = false;
  },
  consent_outdated({ fehler, kauf }) {
    const { text, fassung } = fehler.body.zustimmung;
    kauf.merkeFassung(fassung);
    setzeZustimmung(text);
    melde("kaufMeldung", t("buchen.zustimmungNeu"));
  },
  email_invalid() {
    if (element("angaben").hidden) return melde("kaufMeldung", t("buchen.nichtGeklappt"));
    markiere("email", true);
    element("email").focus();
  },
  async checkout_expired({ neueKasse }) {
    await neueKasse();
    melde("kaufMeldung", t("buchen.sitzungAbgelaufen"));
  },
};

export async function nachAblehnung(fehler, umfeld) {
  if (await fuehrtVomKaufWeg(fehler, umfeld.ansicht)) return true;
  const weiter = AM_KNOPF[fehler?.code];
  if (weiter) await weiter({ ...umfeld, fehler });
  else melde("kaufMeldung", t("buchen.nichtGeklappt"));
  return false;
}
