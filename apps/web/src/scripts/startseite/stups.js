const STUPSBAR = ".fa-stage .f-fig, .schluss-fluegel";

export function lassStupsen(fassung) {
  fassung.addEventListener("click", ({ target }) => {
    const figur = target.closest(STUPSBAR);
    if (!figur) return;
    figur.classList.remove("gestupst");
    figur.getBoundingClientRect();
    figur.classList.add("gestupst");
  });
  fassung.addEventListener("animationend", ({ target }) => target.closest(".gestupst")?.classList.remove("gestupst"));
}
