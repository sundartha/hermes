const WISCH_ZU_ENDE = ["touchend", "touchcancel"];

let abschied = 0;

function rasteAbJetztEin() {
  document.documentElement.setAttribute("data-rastet-ein", "");
}

function warteAufWisch() {
  cancelAnimationFrame(abschied);
  addEventListener("scroll", rasteAbJetztEin, { once: true, passive: true });
}

function warteNichtMehr() {
  abschied = requestAnimationFrame(() => removeEventListener("scroll", rasteAbJetztEin));
}

addEventListener("touchstart", warteAufWisch, { capture: true, passive: true });
for (const ereignis of WISCH_ZU_ENDE) addEventListener(ereignis, warteNichtMehr, { capture: true, passive: true });
