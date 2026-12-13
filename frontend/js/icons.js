/** Custom chamfered HUD SVG icon helpers matching the CellGemma Studio UI sprite. */

export const ICON_IDS = new Set([
  "settings",
  "play",
  "stop",
  "pause",
  "spin",
  "refresh",
  "reset",
  "download",
  "up",
  "down",
  "arrow-right",
  "pulse",
  "zoom-in",
  "zoom-out",
  "reticle",
  "check",
  "close",
  "fail",
  "warn",
]);

/**
 * Returns inline SVG markup referencing a bespoke HUD symbol defined in index.html.
 * @param {string} name
 * @param {string} [extraClass=""]
 * @returns {string}
 */
export function iconSvg(name, extraClass = "") {
  const safeName = ICON_IDS.has(name) ? name : "reticle";
  const cls = extraClass ? `ui-icon ${extraClass}` : "ui-icon";
  return `<svg class="${cls}" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><use href="#ic-${safeName}"></use></svg>`;
}
