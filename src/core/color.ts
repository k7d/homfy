// ── Color conversion utilities ──────────────────────────────
//
// All hex values are 6-digit lowercase without "#" prefix (e.g. "ff8800").
// RGB: r, g, b each 0–255 integers.
// HSL: h 0–360, s 0–100, l 0–100.
// CIE xy: x, y in [0–1], brightness in [0–100].
//
// Conversions based on Philips Hue color conversion formulas:
// https://developers.meethue.com/develop/application-design-guidance/color-conversion-formulas-rgb-to-xy-and-back/

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface HSL {
  h: number;
  s: number;
  l: number;
}

export interface CieXy {
  x: number;
  y: number;
  brightness: number;
}

// ── Helpers ─────────────────────────────────────────────────

const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), max);

/** sRGB gamma expand (sRGB → linear) */
const gammaExpand = (c: number): number => (c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92);

/** sRGB gamma compress (linear → sRGB) */
const gammaCompress = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

const clamp255 = (v: number): number => clamp(Math.round(v), 0, 255);

// ── Hex ↔ RGB ───────────────────────────────────────────────

/** Hex string → RGB {r, g, b} (0–255). Accepts with or without "#" prefix. */
export const hexToRgb = (hex: string): RGB => {
  const h = hex.startsWith("#") ? hex.slice(1) : hex;
  const v = parseInt(h, 16);
  return { r: (v >> 16) & 0xff, g: (v >> 8) & 0xff, b: v & 0xff };
};

/** RGB {r, g, b} (0–255) → 6-digit lowercase hex (no "#"). */
export const rgbToHex = (rgb: RGB): string =>
  [rgb.r, rgb.g, rgb.b].map((c) => clamp(c, 0, 255).toString(16).padStart(2, "0")).join("");

// ── RGB ↔ HSL ───────────────────────────────────────────────

/** RGB {r, g, b} (0–255) → HSL {h, s, l}. */
export const rgbToHsl = (rgb: RGB): HSL => {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;

  if (d === 0) return { h: 0, s: 0, l: Math.round(l * 100) };

  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;

  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
};

/** HSL {h, s, l} → RGB {r, g, b} (0–255). */
export const hslToRgb = (hsl: HSL): RGB => {
  const sn = hsl.s / 100;
  const ln = hsl.l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hsl.h / 60) % 2) - 1));
  const m = ln - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;
  const h = hsl.h;

  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  return { r: clamp255((r + m) * 255), g: clamp255((g + m) * 255), b: clamp255((b + m) * 255) };
};

// ── RGB ↔ CIE xy ────────────────────────────────────────────

/** RGB {r, g, b} (0–255) → CIE xy + brightness (0–100). */
export const rgbToXy = (rgb: RGB): CieXy => {
  const r = gammaExpand(rgb.r / 255);
  const g = gammaExpand(rgb.g / 255);
  const b = gammaExpand(rgb.b / 255);

  const X = r * 0.4124 + g * 0.3576 + b * 0.1805;
  const Y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const Z = r * 0.0193 + g * 0.1192 + b * 0.9505;

  const sum = X + Y + Z;
  if (sum === 0) return { x: 0.3127, y: 0.329, brightness: 0 };

  return { x: X / sum, y: Y / sum, brightness: clamp(Y * 100, 0, 100) };
};

/** CIE xy + brightness (0–100) → RGB {r, g, b} (0–255). */
export const xyToRgb = (xy: CieXy): RGB => {
  const Y = xy.brightness / 100;
  if (xy.y === 0) return { r: 0, g: 0, b: 0 };
  const X = (Y / xy.y) * xy.x;
  const Z = (Y / xy.y) * (1 - xy.x - xy.y);

  let r = X * 1.656492 - Y * 0.354851 - Z * 0.255038;
  let g = -X * 0.707196 + Y * 1.655397 + Z * 0.036152;
  let b = X * 0.051713 - Y * 0.121364 + Z * 1.01153;

  r = gammaCompress(Math.max(r, 0));
  g = gammaCompress(Math.max(g, 0));
  b = gammaCompress(Math.max(b, 0));

  const mx = Math.max(r, g, b);
  if (mx > 1) {
    r /= mx;
    g /= mx;
    b /= mx;
  }

  return { r: clamp255(r * 255), g: clamp255(g * 255), b: clamp255(b * 255) };
};

// ── Hex ↔ CIE xy (convenience) ─────────────────────────────

/** 6-digit hex → CIE xy + brightness. */
export const hexToXy = (hex: string): CieXy => rgbToXy(hexToRgb(hex));

/** CIE xy + brightness → 6-digit hex. */
export const xyToHex = (xy: CieXy): string => rgbToHex(xyToRgb(xy));

// ── Hex ↔ HSL (convenience) ─────────────────────────────────

/** 6-digit hex → HSL. */
export const hexToHsl = (hex: string): HSL => rgbToHsl(hexToRgb(hex));

/** HSL → 6-digit hex. */
export const hslToHex = (hsl: HSL): string => rgbToHex(hslToRgb(hsl));
