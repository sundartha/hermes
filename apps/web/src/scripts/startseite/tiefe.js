const BEWEGT = "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)";
const TRAEGHEIT_MS = 160;
const GLEICH = 0.001;
const STELLEN = 3;
const HALB = 0.5;

export function gibTiefe(start) {
  const medium = matchMedia(BEWEGT);
  let ziel = [0, 0];
  const lage = [0, 0];
  let zuletzt = 0;
  let laeuft = false;

  const zeichne = (jetzt) => {
    const anteil = 1 - Math.exp((zuletzt - jetzt) / TRAEGHEIT_MS);
    zuletzt = jetzt;
    lage.forEach((wert, achse) => (lage[achse] = wert + (ziel[achse] - wert) * anteil));
    start.style.setProperty("--quer", lage[0].toFixed(STELLEN));
    start.style.setProperty("--tief", lage[1].toFixed(STELLEN));
    laeuft = lage.some((wert, achse) => Math.abs(ziel[achse] - wert) > GLEICH);
    if (laeuft) requestAnimationFrame(zeichne);
  };
  const rueckeZu = (quer, tief) => {
    ziel = [quer, tief];
    if (laeuft) return;
    laeuft = true;
    zuletzt = performance.now();
    requestAnimationFrame(zeichne);
  };

  start.addEventListener("pointermove", ({ clientX, clientY }) => {
    if (medium.matches) rueckeZu((clientX / innerWidth - HALB) / HALB, (clientY / innerHeight - HALB) / HALB);
  });
  start.addEventListener("pointerleave", () => rueckeZu(0, 0));
}
