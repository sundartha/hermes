function rasteAbJetztEin() {
  document.documentElement.setAttribute("data-rastet-ein", "");
}

function rasteBeimScrollenEin() {
  addEventListener("scroll", rasteAbJetztEin, { once: true, passive: true });
}

addEventListener("touchmove", rasteBeimScrollenEin, { capture: true, once: true, passive: true });
