/*
 * Draws a laid-out element onto a canvas, so the trainer report can be shared
 * as a picture without a library or a server.
 *
 * It paints what the report uses: backgrounds, equal rounded corners, borders,
 * text, and SVG lines, paths, polylines, circles and rects. It does not know
 * about pseudo-elements, shadows, images, gradients, letter-spacing or font features,
 * so keep those out of `.rp-page`. Everything here is
 * synchronous: iOS only opens the share sheet shortly after a tap.
 */
window.paintElement = function (root, wantedScale) {
  "use strict";

  const origin = root.getBoundingClientRect();
  // Past these iOS Safari hands back a blank canvas, so a very long report is
  // drawn a little less sharp instead.
  const MAX_PIXELS = 16e6;
  const MAX_SIDE = 16000;
  const scale = Math.min(
    wantedScale,
    Math.sqrt(MAX_PIXELS / (origin.width * origin.height)),
    MAX_SIDE / Math.max(origin.width, origin.height),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(origin.width * scale);
  canvas.height = Math.round(origin.height * scale);
  const ctx = canvas.getContext("2d");
  const x = (left) => left - origin.left;
  const y = (top) => top - origin.top;
  const invisible = (colour) => colour === "transparent" || /^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(colour);

  function paintBox(el, style) {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const radius = Math.min(rect.width / 2, rect.height / 2, parseFloat(style.borderTopLeftRadius) || 0);
    if (!invisible(style.backgroundColor)) {
      ctx.fillStyle = style.backgroundColor;
      ctx.beginPath();
      ctx.roundRect(x(rect.left), y(rect.top), rect.width, rect.height, radius);
      ctx.fill();
    }
    const all = parseFloat(style.borderWidth) || 0;
    // One value means all four sides match, which is the only rounded case.
    if (radius && all && !/\s/.test(style.borderWidth.trim())) {
      ctx.strokeStyle = style.borderTopColor;
      ctx.lineWidth = all;
      ctx.beginPath();
      ctx.roundRect(x(rect.left) + all / 2, y(rect.top) + all / 2, rect.width - all, rect.height - all, radius - all / 2);
      ctx.stroke();
      return;
    }
    const width = (side) => parseFloat(style[`border${side}Width`]) || 0;
    const edge = (side, left, top, w, h) => {
      const colour = style[`border${side}Color`];
      if (!width(side) || style[`border${side}Style`] === "none" || invisible(colour)) return;
      ctx.fillStyle = colour;
      ctx.fillRect(x(left), y(top), w, h);
    };
    edge("Top", rect.left, rect.top, rect.width, width("Top"));
    edge("Bottom", rect.left, rect.bottom - width("Bottom"), rect.width, width("Bottom"));
    edge("Left", rect.left, rect.top, width("Left"), rect.height);
    edge("Right", rect.right - width("Right"), rect.top, width("Right"), rect.height);
  }

  // Asks the browser where it broke the lines, then draws each one there.
  function paintText(node, style) {
    const range = document.createRange();
    const lines = [];
    const text = node.data;
    for (let i = 0; i < text.length; ) {
      const size = text.codePointAt(i) > 0xffff ? 2 : 1;
      range.setStart(node, i);
      range.setEnd(node, i + size);
      const rect = range.getClientRects()[0];
      if (rect && rect.width) {
        const line = lines[lines.length - 1];
        const char = /\s/.test(text[i]) ? " " : text.slice(i, i + size);
        if (line && Math.abs(line.top - rect.top) < 2) line.text += char;
        else lines.push({ text: char, left: rect.left, top: rect.top, height: rect.height });
      }
      i += size;
    }
    if (!lines.length) return;
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    ctx.textBaseline = "alphabetic";
    const metrics = ctx.measureText("x");
    const ascent = metrics.fontBoundingBoxAscent;
    const content = ascent + metrics.fontBoundingBoxDescent;
    lines.forEach((line) => {
      const label = style.textTransform === "uppercase" ? line.text.toUpperCase() : line.text;
      ctx.fillText(label, x(line.left), y(line.top) + (ascent / content) * line.height);
    });
  }

  function paintShape(el, style) {
    const matrix = el.getScreenCTM();
    if (!matrix) return;
    const number = (name) => Number(el.getAttribute(name)) || 0;
    let path;
    if (el.localName === "path") path = new Path2D(el.getAttribute("d"));
    else {
      path = new Path2D();
      if (el.localName === "line") {
        path.moveTo(number("x1"), number("y1"));
        path.lineTo(number("x2"), number("y2"));
      } else if (el.localName === "circle") {
        path.arc(number("cx"), number("cy"), number("r"), 0, Math.PI * 2);
      } else if (el.localName === "rect") {
        path.rect(number("x"), number("y"), number("width"), number("height"));
      } else if (el.localName === "polyline") {
        Array.from(el.points).forEach((point, i) =>
          i ? path.lineTo(point.x, point.y) : path.moveTo(point.x, point.y));
      } else return;
    }
    ctx.save();
    ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, x(matrix.e), y(matrix.f));
    ctx.globalAlpha = Number(style.opacity);
    if (style.fill !== "none" && el.localName !== "line") {
      ctx.fillStyle = style.fill;
      ctx.fill(path);
    }
    if (style.stroke !== "none") {
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = parseFloat(style.strokeWidth) || 1;
      ctx.lineCap = style.strokeLinecap;
      ctx.lineJoin = style.strokeLinejoin;
      ctx.setLineDash(style.strokeDasharray === "none" ? [] : style.strokeDasharray.split(/[ ,]+/).map(parseFloat));
      ctx.stroke(path);
    }
    ctx.restore();
  }

  function walk(el) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return;
    if (el.namespaceURI === "http://www.w3.org/2000/svg") {
      if (el.localName !== "svg") paintShape(el, style);
    } else paintBox(el, style);
    el.childNodes.forEach((child) => {
      if (child.nodeType === Node.ELEMENT_NODE) walk(child);
      else if (child.nodeType === Node.TEXT_NODE && child.data.trim()) paintText(child, style);
    });
  }

  ctx.scale(scale, scale);
  walk(root);
  return canvas;
};
