import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, theme } from "herdr";

export const PAGE = "codrive-page";
export const MOD = "codrive-project";
export const showPage = child => run("layout.select", { stack: PAGE, child });

export function findLayoutNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

export const activePage = () => findLayoutNode(layout(), PAGE)?.active ?? "work";
const customIcons = new Set(["gitlab", "bell", "checklist", "message", "more", "pull", "sliders"]);

export function icon(name, color, size = 16) {
  const path = customIcons.has(name) ? `mods/${MOD}/icons/${name}.svg` : `mods/workspace-chrome/${name}.svg`;
  return svg(path).size(size).flex_none().text_color(color);
}

export function button(id, label, action, { glyph, hint = label, selected = false, enabled = true, compact = false, height = 30, fill = false } = {}) {
  const t = theme();
  return h_flex().id(id).h(height).px(compact ? 7 : 10).gap(8).items_center().rounded(7)
    .text_color(enabled ? t.foreground : t.dim).accessibility_label(hint).tooltip(hint)
    .when(fill || selected, el => el.bg(selected ? t.selected : t.raised))
    .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((event, cx) => {
        cx.stop_propagation();
        action(event, cx);
      }))
    .when(Boolean(glyph), el => el.child(icon(glyph, enabled ? (selected ? t.foreground : t.muted) : t.dim, compact ? 15 : 16)))
    .when(!compact || !glyph, el => el.child(div().min_w(0).truncate().child(label)));
}

export const rule = () => div().h(1).w_full().flex_none().bg(theme().border);
