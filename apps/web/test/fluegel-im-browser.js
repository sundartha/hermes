export function flyingWing({ inside = null } = {}) {
  const SHRINK = 6;
  const SOLID = 128;
  const RGBA = 4;
  const ALPHA = 3;
  const placeOnScreen = (canvas) => {
    const { transform, transformOrigin } = getComputedStyle(canvas);
    const matrix = new DOMMatrix(transform === "none" ? "" : transform);
    const [originLeft, originTop] = transformOrigin.split(" ").map(parseFloat);
    const turned = (left, top) => {
      const point = matrix.transformPoint(new DOMPoint(left - originLeft, top - originTop));
      return { left: point.x + originLeft, top: point.y + originTop };
    };
    const { offsetWidth: width, offsetHeight: height } = canvas;
    const corners = [turned(0, 0), turned(width, 0), turned(0, height), turned(width, height)];
    const box = canvas.getBoundingClientRect();
    const shiftLeft = box.left - Math.min(...corners.map((corner) => corner.left));
    const shiftTop = box.top - Math.min(...corners.map((corner) => corner.top));
    return (across, down) => {
      const point = turned(across * width, down * height);
      return { left: point.left + shiftLeft, top: point.top + shiftTop };
    };
  };
  const paintedSpots = (canvas) => {
    const small = document.createElement("canvas");
    small.width = Math.ceil(canvas.offsetWidth / SHRINK);
    small.height = Math.ceil(canvas.offsetHeight / SHRINK);
    const pen = small.getContext("2d", { willReadFrequently: true });
    pen.drawImage(canvas, 0, 0, small.width, small.height);
    const { data } = pen.getImageData(0, 0, small.width, small.height);
    const toScreen = placeOnScreen(canvas);
    const spots = [];
    for (let index = 0; index * RGBA < data.length; index += 1) {
      if (data[index * RGBA + ALPHA] < SOLID) continue;
      spots.push(toScreen((index % small.width) / small.width, Math.floor(index / small.width) / small.height));
    }
    return spots;
  };
  const shown = [...document.querySelectorAll("canvas")].filter((canvas) => canvas.width > 0 && canvas.height > 0 && canvas.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  const isInside = ({ left, top }) => !inside || (left >= inside.left && left <= inside.right && top >= inside.top && top <= inside.bottom);
  const spots = shown.flatMap(paintedSpots).filter(isInside);
  if (spots.length === 0) return null;
  const edge = (side, pick) => spots.reduce((found, spot) => pick(found, spot[side]), spots[0][side]);
  const [left, top, right, bottom] = [edge("left", Math.min), edge("top", Math.min), edge("left", Math.max), edge("top", Math.max)];
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
