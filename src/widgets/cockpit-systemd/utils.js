// Shared by proxy.js (server) and component.jsx (browser): keep it free of Node-only imports.

export const VALID_ACTIONS = ["start", "stop", "restart"];
export const DEFAULT_ACTIONS = ["start", "stop", "restart"];
export const DEFAULT_CONFIRM = ["stop", "restart"];
export const DEFAULT_REFRESH_INTERVAL = 10000;

// Unit names: letters, digits and systemd's escaping characters. A leading "-" is refused so
// the name can never be read as a systemctl option.
const UNIT_PATTERN = /^[A-Za-z0-9@._:\\-]+$/;

/**
 * Normalise a unit name from the widget config: trim, append ".service" when there is no
 * suffix, and validate. Returns null for a missing or invalid name.
 */
export function normalizeUnit(rawUnit) {
  if (typeof rawUnit !== "string") return null;
  let unit = rawUnit.trim();
  if (!unit) return null;
  if (!unit.includes(".")) unit = `${unit}.service`;
  if (unit.startsWith("-") || !UNIT_PATTERN.test(unit)) return null;
  return unit;
}

/**
 * Parse an action list. Accepts an array (services.yaml), a JSON array string or a comma /
 * space separated string (Docker / Kubernetes labels), e.g. "[start, stop]" or "start,stop".
 * Unknown verbs are dropped; the order of VALID_ACTIONS is kept. `undefined` → defaults.
 */
export function parseActions(value, defaults) {
  if (value === undefined || value === null) return [...defaults];

  let list = value;
  if (typeof value === "string") {
    const text = value.trim();
    try {
      list = JSON.parse(text);
    } catch {
      list = text.replace(/^\[|\]$/g, "").split(/[\s,]+/);
    }
  }
  if (!Array.isArray(list)) return [...defaults];

  const wanted = list.map((item) =>
    String(item)
      .trim()
      .toLowerCase()
      .replace(/^["']|["']$/g, ""),
  );
  return VALID_ACTIONS.filter((action) => wanted.includes(action));
}
