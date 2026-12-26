function rasteAbJetztEin() {
  document.documentElement.setAttribute("data-rastet-ein", "");
}

addEventListener("touchstart", rasteAbJetztEin, { capture: true, once: true, passive: true });
