import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, knownAgents, layout, notify, openOverlay, panes, pickFolder, run, spaces, theme } from "herdr";
import { activeProject, AGENT_CHOICES, launchAgent } from "./project.js";

const project = () => activeProject(spaces(), panes());
const reportError = (title, error) => notify({ title, level: "error", body: error?.message ?? String(error) });

function actionButton(id, label, hint, enabled, onClick) {
  const t = theme();
  return h_flex().id(id).flex_1().min_w(0).h(27).px(6).items_center().justify_center().rounded(6)
    .border_1().border_color(t.border).bg(t.raised).text_color(enabled ? t.foreground : t.dim).tooltip(hint)
    .when(enabled, el => el.hover(s => s.bg(t.hover)).cursor_pointer().on_click(onClick))
    .child(div().min_w(0).truncate().child(label));
}

function findLayoutNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

export default class CodriveProject extends View {
  openProject(cx) {
    if (this.opening) return;
    this.opening = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const folder = await pickFolder({ prompt: "Open project" });
        if (folder) run("space.new", { folder, machine: "" });
      } catch (error) {
        reportError("Could not open project", error);
      } finally {
        this.opening = false;
        cx.notify();
      }
    });
  }

  worktree(action) {
    const target = project();
    if (!target?.folder) return;
    try {
      openOverlay({
        mod: "worktree",
        kind: "dialog",
        width: action === "new" ? 460 : 560,
        height: action === "new" ? 280 : 480,
        props: { space: target.id, folder: target.folder, action },
      });
    } catch (error) {
      reportError("Could not open the worktree dialog", error);
    }
  }

  toggleDiff() {
    const panel = findLayoutNode(layout(), "panel");
    if (panel && !panel.hidden && findLayoutNode(panel, "panel-body")?.active === "changes") {
      run("layout.hide", { id: "panel" });
    } else {
      run("layout.select", { stack: "panel-body", child: "changes" });
      run("layout.show", { id: "panel" });
    }
  }

  launch(choice, cx) {
    if (this.launching) return;
    this.launching = choice.name;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await launchAgent(choice, { project, knownAgents, exec, run });
      } catch (error) {
        reportError(`Could not launch ${choice.name}`, error);
      } finally {
        this.launching = null;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const target = project();
    const hasFolder = Boolean(target?.folder);
    const selectHint = "Open a project folder or select a space with a terminal first.";
    const worktreeHint = hasFolder ? `Git worktrees for ${target.folder}` : selectHint;
    return v_flex().size_full().gap(6).px(10).py(8).bg(t.chrome).border_b(1).border_color(t.border).text_size(12)
      .child(h_flex().h(29).gap(8).items_center()
        .child(div().flex_1().font_semibold().text_size(15).text_color(t.foreground).child("Codrive"))
        .child(actionButton("open-project", "Open folder…", "Open a folder as a local Herdr space", !this.opening, (_e, cx) => this.openProject(cx)).flex_none().w(91))
        .child(actionButton("toggle-diff", "Diff", hasFolder ? "Show or hide Herdr’s Changes panel" : selectHint,
          hasFolder, () => this.toggleDiff()).flex_none().w(40)))
      .child(h_flex().gap(6)
        .child(actionButton("new-worktree", "New worktree…", worktreeHint, hasFolder, () => this.worktree("new")))
        .child(actionButton("open-worktree", "Open worktree…", worktreeHint, hasFolder, () => this.worktree("open"))))
      .child(div().h(17).min_w(0).truncate().text_color(t.muted)
        .child(this.launching ? `Checking ${this.launching}…` : hasFolder ? `Launch CLI · ${target.name}` : "Select a project to launch a CLI"))
      .child(h_flex().gap(4).children(AGENT_CHOICES.map(choice => actionButton(`launch-${choice.key}`, choice.name,
        hasFolder ? `Start ${choice.name} in a new tab for ${target.folder}` : selectHint,
        hasFolder && !this.launching, (_e, cx) => this.launch(choice, cx)))));
  }
}
