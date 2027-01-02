const WEICHE_TRENNSTELLE = "\u00AD";
const GESCHUETZTES_LEERZEICHEN = "\u00A0";

function kopiereWortlaut(event) {
  const auswahl = String(getSelection());
  const wortlaut = auswahl.replaceAll(WEICHE_TRENNSTELLE, "").replaceAll(GESCHUETZTES_LEERZEICHEN, " ");
  if (wortlaut === auswahl) return;
  event.clipboardData.setData("text/plain", wortlaut);
  event.preventDefault();
}

document.addEventListener("copy", kopiereWortlaut);
