let box = null;
let owner = null;

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function ensure() {
  if (box) return box;
  box = node("div", "explain");
  box.id = "explain";
  box.setAttribute("role", "dialog");
  box.hidden = true;
  document.body.append(box);
  document.addEventListener("pointerdown", (e) => {
    if (!box.hidden && !box.contains(e.target) && !owner?.contains(e.target)) closeExplain();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !box.hidden) {
      e.stopPropagation();
      const back = owner;
      closeExplain();
      back?.focus();
    }
  }, true);
  addEventListener("resize", closeExplain);
  return box;
}

export function closeExplain() {
  if (!box || box.hidden) return;
  box.hidden = true;
  owner?.setAttribute("aria-expanded", "false");
  owner = null;
}

export function explain(anchor, entry, { now = "", hops = null, extra = "" } = {}) {
  if (!entry) return;
  const el = ensure();
  if (owner === anchor && !el.hidden) return closeExplain();
  owner?.setAttribute("aria-expanded", "false");
  owner = anchor;
  anchor.setAttribute("aria-expanded", "true");

  const parts = [node("h3", "", entry.title)];
  if (hops) {
    const strip = node("ol", "hops");
    strip.setAttribute("aria-label", hops.join(", then "));
    strip.append(...hops.map((h) => node("li", "", h)));
    parts.push(strip);
  }
  parts.push(node("p", "", entry.body));
  if (extra) parts.push(node("p", "", extra));
  const facts = node("dl");
  const fact = (k, v) => v && facts.append(node("dt", "", k), node("dd", "", v));
  fact("Now", now && now !== "-" ? now : "");
  fact("Normal", entry.normal);
  fact("Source", entry.source);
  if (facts.children.length) parts.push(facts);
  el.replaceChildren(...parts);
  el.setAttribute("aria-label", entry.title);
  el.hidden = false;
  place(el, anchor);
}

function place(el, anchor) {
  const r = anchor.getBoundingClientRect();
  const gap = 8;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const left = Math.min(Math.max(gap, r.left), innerWidth - w - gap);
  const below = r.bottom + gap + h <= innerHeight - gap;
  const top = below ? r.bottom + gap : Math.max(gap, r.top - gap - h);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}
