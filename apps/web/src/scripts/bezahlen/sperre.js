let laufende = 0;
export const auftragLaeuft = () => laufende > 0;

function sperreAlleKnoepfeWaehrendEinAuftragLaeuft(schritt) {
  laufende += schritt;
  document.getElementById("abo").disabled = laufende > 0;
}

export async function imAuftrag(sende) {
  sperreAlleKnoepfeWaehrendEinAuftragLaeuft(1);
  try {
    return await sende();
  } finally {
    sperreAlleKnoepfeWaehrendEinAuftragLaeuft(-1);
  }
}
