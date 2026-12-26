const RUHE_MS = 1800;

const istDa = (element) => element.getClientRects().length > 0;

export function folgeBenutzung(ziele, { benutzt, ruhe }) {
  const zielZu = (element) => {
    const ziel = element?.closest?.(ziele);
    return ziel && istDa(ziel) ? ziel : null;
  };
  let aktuell = null;
  let uhr = null;

  function benutze(ziel) {
    clearTimeout(uhr);
    if (ziel === aktuell) return;
    aktuell = ziel;
    benutzt(ziel);
  }

  function pruefeRuhe() {
    const nochImFokus = zielZu(document.activeElement);
    if (nochImFokus) return benutze(nochImFokus);
    aktuell = null;
    ruhe();
  }

  function verlasse() {
    clearTimeout(uhr);
    if (aktuell) uhr = setTimeout(pruefeRuhe, RUHE_MS);
  }

  function beruehre(ziel) {
    if (ziel) benutze(ziel);
    else verlasse();
  }

  document.addEventListener("focusin", ({ target }) => beruehre(zielZu(target)));
  document.addEventListener("click", ({ target }) => {
    const beiEnterStehtDerCursorNochImFeld = zielZu(document.activeElement);
    const inSafariOhneFokusGeklickt = zielZu(target);
    beruehre(beiEnterStehtDerCursorNochImFeld ?? inSafariOhneFokusGeklickt);
  });
  document.addEventListener("focusout", ({ target }) => {
    const naechstesZielSchonBenutzt = !aktuell?.contains(target);
    if (!naechstesZielSchonBenutzt) verlasse();
  });
}

export function meldeFokusWieEinEigenesFeld(zahlungsfeld, ort) {
  zahlungsfeld.on("focus", () => ort.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
  zahlungsfeld.on("blur", () => ort.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
}
