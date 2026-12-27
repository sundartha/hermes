const PULL_TO_CLOSE_PX = 90;
const CLOSING = "geht";

export function wireSheet(id) {
  const sheet = document.getElementById(id);
  const handle = sheet.querySelector(".kb-zettel-kopf");
  let startY = null;
  let pulled = 0;
  let pressStartedBeside = false;

  function straighten() {
    startY = null;
    sheet.style.transition = "";
    sheet.style.transform = "";
  }

  function shut() {
    sheet.classList.remove(CLOSING);
    sheet.close();
  }

  function open() {
    sheet.classList.remove(CLOSING);
    straighten();
    if (!sheet.open) sheet.showModal();
  }

  async function close() {
    if (!sheet.open || sheet.classList.contains(CLOSING)) return;
    sheet.classList.add(CLOSING);
    await Promise.allSettled(sheet.getAnimations().map((animation) => animation.finished));
    const openedAgain = !sheet.classList.contains(CLOSING);
    if (!openedAgain) shut();
  }

  function letGo() {
    if (startY === null) return;
    startY = null;
    sheet.style.transition = "";
    if (pulled > PULL_TO_CLOSE_PX) close();
    else sheet.style.transform = "";
  }

  sheet.addEventListener("close", straighten);
  sheet.querySelector(".kb-zettel-zu").addEventListener("click", close);
  sheet.addEventListener("pointerdown", (event) => {
    pressStartedBeside = event.target === sheet;
  });
  sheet.addEventListener("click", (event) => {
    if (pressStartedBeside && event.target === sheet) close();
  });
  handle.addEventListener("touchstart", (event) => {
    if (sheet.classList.contains(CLOSING) || event.touches.length !== 1 || event.target.closest("button")) return;
    startY = event.touches[0].clientY;
    pulled = 0;
    sheet.style.transition = "none";
  }, { passive: true });
  handle.addEventListener("touchmove", (event) => {
    if (startY === null) return;
    pulled = Math.max(0, event.touches[0].clientY - startY);
    sheet.style.transform = `translateY(${pulled}px)`;
  }, { passive: true });
  handle.addEventListener("touchend", letGo);
  handle.addEventListener("touchcancel", letGo);

  return { shut, open };
}
