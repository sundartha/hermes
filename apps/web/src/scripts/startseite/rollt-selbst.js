const ROLLT = /auto|scroll/;

function hatVorfahren(element, rollt) {
  for (let teil = element; teil && teil !== document.body; teil = teil.parentElement) {
    if (rollt(teil, getComputedStyle(teil))) return true;
  }
  return false;
}

export function rolltSelbst(element) {
  if (document.querySelector("dialog[open]")) return true;
  return hatVorfahren(element, (teil, { overflowY }) => teil.scrollHeight > teil.clientHeight + 1 && ROLLT.test(overflowY));
}

export function rolltQuer(element) {
  return hatVorfahren(element, (teil, { overflowX }) => teil.scrollWidth > teil.clientWidth + 1 && ROLLT.test(overflowX));
}
