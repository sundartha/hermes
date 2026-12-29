const FRAMES_LATE = 2;

function reportScrollPositionLate(framesLate) {
  const { get } = Object.getOwnPropertyDescriptor(window, "scrollY");
  const seen = [0];
  const remember = () => {
    seen.push(get.call(window));
    if (seen.length > framesLate + 1) seen.shift();
    requestAnimationFrame(remember);
  };
  requestAnimationFrame(remember);
  Object.defineProperty(window, "scrollY", { "configurable": true, "get": () => seen[0] });
}

export function reportLateLikeIphone(tab) {
  return tab.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${reportScrollPositionLate})(${FRAMES_LATE})` });
}
