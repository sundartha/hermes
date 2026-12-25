import { NUMBER_STATUS, agentInfo, numberPlaceholderText } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";

const EIGENER_TEXT = Object.freeze({
  [NUMBER_STATUS.BLOCKED]: "konto.nummerHaengt",
  [NUMBER_STATUS.NONE]: "konto.nummerFehlt",
});
const BRAUCHT_KONTAKT = Object.freeze([NUMBER_STATUS.FAILED, NUMBER_STATUS.BLOCKED, NUMBER_STATUS.NONE]);

export function nummernstand(data) {
  const { numberStatus } = agentInfo(data);
  const eigener = EIGENER_TEXT[numberStatus];
  return { text: eigener ? t(eigener) : numberPlaceholderText(data), kontakt: BRAUCHT_KONTAKT.includes(numberStatus) };
}
