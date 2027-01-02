const WEICHE_TRENNSTELLE = "\u00AD";

function kopiereWortlaut(event) {
  const auswahl = String(getSelection());
  if (!auswahl.includes(WEICHE_TRENNSTELLE)) return;
  event.clipboardData.setData("text/plain", auswahl.replaceAll(WEICHE_TRENNSTELLE, ""));
  event.preventDefault();
}

document.addEventListener("copy", kopiereWortlaut);
