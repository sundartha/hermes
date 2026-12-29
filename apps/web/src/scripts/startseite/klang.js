export const TON_EVENT = "hermes:ton";

let klang = null;

export const einKlangFuerDieGanzeSeite = () => (klang ??= new Audio());

export function sageObTonAnIst(an) {
  document.dispatchEvent(new CustomEvent(TON_EVENT, { detail: an }));
}

export function entsperreInDerGesteDesBesuchers(clip) {
  const element = einKlangFuerDieGanzeSeite();
  element.src = clip;
  element.muted = true;
  return element.play();
}
