const ROLLT = /auto|scroll/;

export function rolltSelbst(element) {
  if (document.querySelector("dialog[open]")) return true;
  for (let teil = element; teil && teil !== document.body; teil = teil.parentElement) {
    if (teil.scrollHeight > teil.clientHeight + 1 && ROLLT.test(getComputedStyle(teil).overflowY)) return true;
  }
  return false;
}
