const sicht = document.querySelector(".hs-sicht");
const teile = [document.querySelector(".kopf"), sicht];
const bilder = [...sicht.querySelectorAll("img")].filter(
  (bild) => bild.getClientRects().length > 0,
);

async function treteAuf() {
  await Promise.allSettled([document.fonts.ready, ...bilder.map((bild) => bild.decode())]);
  const auftritte = teile.flatMap((teil) => teil.getAnimations());
  for (const auftritt of auftritte) {
    const { delay } = auftritt.effect.getTiming();
    if (auftritt.currentTime < delay) auftritt.currentTime = delay;
  }
  await Promise.allSettled(auftritte.map((auftritt) => auftritt.finished));
  document.body.toggleAttribute("data-aufgetreten", true);
}

treteAuf();
