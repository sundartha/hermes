async function meanColor(base64) {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))]));
  const canvas = new OffscreenCanvas(1, 1).getContext("2d");
  canvas.imageSmoothingQuality = "high";
  canvas.drawImage(image, 0, 0, 1, 1);
  const [red, green, blue] = canvas.getImageData(0, 0, 1, 1).data;
  return [red, green, blue];
}

export const COLOR_BESIDE_PAGE = "getComputedStyle(document.body).backgroundColor";

export async function meanColorOnPage(tab, { left, top, width, height }) {
  const clip = { ["x"]: left, ["y"]: top, width, height, scale: 1 };
  const { data } = await tab.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip });
  return tab.evaluate(`(${meanColor})(${JSON.stringify(data)})`);
}
