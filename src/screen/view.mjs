// Turns a UI Automation observation into the compact text an agent can act on,
// and resolves element names back to screen coordinates.

const USEFUL = new Set([
  "Button", "Link", "MenuItem", "TabItem", "Edit", "ComboBox", "CheckBox",
  "RadioButton", "ListItem", "TreeItem", "Slider", "SplitButton", "Hyperlink",
  "Text", "Document", "Window", "ToolBar", "MenuBar", "Menu",
]);

export function renderView(view, { max = 260 } = {}) {
  const lines = [];
  const active = view?.active ?? {};
  const rect = Array.isArray(active.rect) ? active.rect.join(",") : "?";
  lines.push(`ACTIVE WINDOW: ${JSON.stringify(active.title ?? "")} (${active.process ?? "?"}) rect ${rect}`);

  const elements = Array.isArray(view?.elements) ? view.elements : [];
  const focused = elements.find((e) => e.focus);
  if (focused) {
    const label = (focused.name || focused.value || "").trim();
    lines.push(`FOCUSED: [${focused.i}] ${focused.role} ${JSON.stringify(label)}`);
  }

  let shown = 0;
  for (const element of elements) {
    const label = (element.name || element.value || "").trim();
    if (!label) continue;
    if (!USEFUL.has(element.role)) continue;
    if (shown >= max) {
      lines.push("... more elements omitted, ask for a narrower view");
      break;
    }
    const box = Array.isArray(element.rect) ? element.rect.join(",") : "?";
    const value = element.value ? ` value=${JSON.stringify(String(element.value).slice(0, 120))}` : "";
    const notes = `${element.enabled === false ? " (disabled)" : ""}${element.focus ? " (focused)" : ""}`;
    lines.push(`[${element.i}] ${element.role} ${JSON.stringify(label.slice(0, 120))} @${box}${value}${notes}`);
    shown += 1;
  }

  if (shown === 0) lines.push("(this window exposes no named elements)");
  if (view?.fallbackImage) lines.push("(a downscaled screenshot of the screen is attached)");
  const stats = view?.stats ?? {};
  if (stats.truncated) lines.push("(view truncated: the tree is larger than the limit)");
  return lines.join("\n");
}

export function findElement(view, { name, index } = {}) {
  const elements = Array.isArray(view?.elements) ? view.elements : [];
  if (Number.isInteger(index)) {
    const hit = elements.find((e) => e.i === index);
    return hit ?? null;
  }
  if (!name || typeof name !== "string") return null;
  const wanted = name.trim().toLowerCase();
  const named = elements.filter((e) => ((e.name || "").trim() !== "" || (e.value || "").trim() !== ""));
  const exact = named.filter((e) => (e.name || "").trim().toLowerCase() === wanted);
  const pool = exact.length > 0 ? exact : named.filter((e) => (e.name || "").toLowerCase().includes(wanted));
  const usable = pool.filter((e) => {
    const [, , w, h] = e.rect ?? [];
    return e.enabled !== false && w > 0 && h > 0;
  });
  if (usable.length === 0) return null;
  // Smallest matching box is the specific control, not the container around it.
  usable.sort((a, b) => (a.rect[2] * a.rect[3]) - (b.rect[2] * b.rect[3]));
  return usable[0];
}

export function elementCenter(element) {
  const [x, y, w, h] = element?.rect ?? [];
  if (![x, y, w, h].every(Number.isFinite)) return null;
  return { x: Math.round(x + w / 2), y: Math.round(y + h / 2) };
}

// When nothing matches, tell the agent what does exist instead of leaving it blind.
export function closestNames(view, name, limit = 6) {
  const wanted = String(name ?? "").trim().toLowerCase();
  const names = (view?.elements ?? [])
    .map((e) => (e.name || e.value || "").trim())
    .filter((n) => n !== "");
  const bigrams = (text) => {
    const set = new Set();
    for (let i = 0; i < text.length - 1; i += 1) set.add(text.slice(i, i + 2));
    return set;
  };
  const target = bigrams(wanted);
  const scored = names.map((n) => {
    const own = bigrams(n.toLowerCase());
    let shared = 0;
    for (const g of target) if (own.has(g)) shared += 1;
    const bonus = n.toLowerCase().includes(wanted) || wanted.includes(n.toLowerCase()) ? 1 : 0;
    return { n, score: shared + bonus };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.n);
}
