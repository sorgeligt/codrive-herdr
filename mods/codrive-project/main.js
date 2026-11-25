import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, closeOverlay, exec, home, knownAgents, layout, notify, openOverlay, panes, pickFolder, props, run, shared, spaces, theme, window } from "herdr";
import { activeProject, AGENT_CHOICES, launchAgent } from "./project.js";
import { TRACKER } from "./gitlab.js";
import { GitlabPage, GitlabSettings, MergeRequestMenu, Picker, attentionBadge, openLink } from "./mr-view.js";
import { MOD, activePage, button, findLayoutNode, icon, rule, showPage } from "./ui.js";

const project = () => activeProject(spaces(), panes());
const reportError = (title, error) => notify({ title, level: "error", body: error?.message ?? String(error) });
const statusRank = { blocked: 3, done: 2, working: 1 };
const SIDEBAR_WIDTH = 320;

function tabTitle(tab, pane) {
  const program = pane?.program;
  const title = (pane?.title ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}~/]+/u, "").trim();
  const liveTitle = program?.agent && title && title !== program.name && title !== pane.terminal
    && !/^(?:[~/]|[A-Za-z]:\\)/.test(title) && !title.includes("@");
  return (tab.name === program?.name || !tab.named) && liveTitle ? title
    : tab.named ? tab.name : program?.name || "Терминал";
}

export default class CodriveProject extends View {
  init(input, cx) {
    this.width = SIDEBAR_WIDTH;
    this.collapsed = new Set();
    this.expanded = new Set();
    this.view = props()?.view ?? input?.view ?? "sidebar";
    if (this.view === "gitlab") this.page = new GitlabPage(cx);
    if (this.view === "gitlab-settings") this.settings = new GitlabSettings();
  }

  openProject(cx) {
    if (this.opening) return;
    this.opening = true;
    cx.spawn(async cx => {
      try {
        const folder = await pickFolder({ prompt: "Открыть проект" });
        if (!folder) return;
        const existing = spaces().find(s => !s.machine && s.folder === folder);
        if (existing) run("space.select", { id: existing.id });
        else run("space.new", { folder, machine: "" });
        showPage("work");
        const overlay = props()?.overlay;
        if (overlay) closeOverlay(overlay);
      } catch (error) {
        reportError("Не удалось открыть проект", error);
      } finally {
        this.opening = false;
        cx.notify();
      }
    });
  }

  worktree(action) {
    const target = project();
    if (!target?.folder) return;
    showPage("work");
    openOverlay({
      mod: "worktree", kind: "dialog",
      width: action === "new" ? 460 : 560,
      height: action === "new" ? 280 : 480,
      props: { space: target.id, folder: target.folder, action },
    });
  }

  toggleDiff() {
    const panel = findLayoutNode(layout(), "panel");
    const wasVisible = activePage() === "work" && panel && !panel.hidden && findLayoutNode(panel, "panel-body")?.active === "changes";
    showPage("work");
    if (wasVisible) run("layout.hide", { id: "panel" });
    else {
      run("layout.select", { stack: "panel-body", child: "changes" });
      run("layout.show", { id: "panel" });
    }
  }

  popup(view, sizes, args = {}) {
    openOverlay({ mod: MOD, kind: "popup", ...sizes, props: { view, ...args } });
  }

  launchMenu(withoutProject = false) {
    this.popup("launch", { width: 248, height: withoutProject || project()?.folder ? 132 : 100 }, { withoutProject });
  }

  launch(choice, cx, withoutProject) {
    if (this.launching) return;
    this.launching = true;
    const overlay = props().overlay;
    cx.notify();
    // Keep the popup alive while its own async check runs. Closing the popup cancels it.
    cx.spawn(async cx => {
      try {
        if (withoutProject) {
          const agent = (await knownAgents({ on: null })).find(agent => agent.key === choice.key);
          if (!agent?.installed) throw new Error(`${choice.name} не найден в PATH Herdr.`);
          const folder = home();
          const existing = spaces().find(s => !s.machine && s.name === "Без проекта" && s.folder === folder);
          if (existing) run("tab.new", { name: choice.name, space: existing.id, folder, argv: agent.run });
          else run("space.new", { name: "Без проекта", tab: choice.name, machine: "", folder, argv: agent.run });
        } else {
          await launchAgent(choice, { project, knownAgents, exec, run });
        }
        showPage("work");
        closeOverlay(overlay);
      } catch (error) {
        reportError(`Не удалось запустить ${choice.name}`, error);
      } finally {
        this.launching = false;
        cx.notify();
      }
    });
  }

  select(space, tab) {
    showPage("work");
    if (space && !space.active) run("space.select", { id: space.id });
    if (tab) run("tab.select", { id: tab.id });
    else if (space) {
      const active = space.tabs.find(tab => tab.active);
      if (active) run("tab.select", { id: active.id });
    }
  }

  renderSidebar() {
    const t = theme(), page = activePage(), compact = this.width < 165;
    const all = spaces(), live = agents();
    const waiting = live.filter(agent => agent.status === "blocked").length;
    const hasAttention = waiting || live.some(agent => agent.status === "done");
    const badge = attentionBadge();
    const lead = new Map();
    for (const pane of panes()) {
      if (!lead.has(pane.tab) || (pane.program?.agent && !lead.get(pane.tab).program?.agent)) lead.set(pane.tab, pane);
    }
    const action = (id, title, glyph, onClick, selected = false, count = 0) => {
      const row = button(id, title, onClick, { glyph, selected, compact, height: 39, hint: count ? `${title}: ${count}` : title })
        .font_semibold().text_size(15).min_w(0).flex_1();
      if (!compact && count) row.child(h_flex().ml_auto().px(6).h(18).rounded(9).items_center().bg(t.accent).text_color("#ffffff").text_size(11).child(count > 99 ? "99+" : String(count)));
      return row;
    };
    const sidebar = v_flex().size_full().min_h(0).bg(t.chrome)
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } })
      .child(div().h(window()?.platform === "macos" ? 44 : 12).flex_none())
      .child(h_flex().px(compact ? 4 : 14).h(41).items_center().gap(2).flex_none()
        .when(!compact, el => el.child(div().flex_1().pl(5).font_semibold().text_size(21).text_color(t.foreground).child("Codrive")))
        .child(button("collapse", compact ? "Развернуть панель" : "Свернуть панель",
          () => {
            if (!compact) this.wideWidth = Math.round(this.width);
            run("layout.resize", { id: "sidebar", px: compact ? (this.wideWidth ?? SIDEBAR_WIDTH) : 68 });
          },
          { glyph: "panel-left", compact: true }))
        .child(button("timeline", this.inbox ? "Показать проекты" : "Лента чатов", (_e, cx) => {
          this.inbox = !this.inbox; cx.notify();
        }, { glyph: "bell", compact: true, selected: this.inbox })
          .when(Boolean(hasAttention), el => el.child(div().size(6).rounded(3).bg(waiting ? t.blocked : t.accent)))));
    sidebar.child(v_flex().px(7).pt(10).pb(13).gap(1).flex_none()
      .child(h_flex().gap(1).child(action("new-chat", "Новый чат", "square-pen", () => this.launchMenu()))
        .when(!compact, el => el.child(button("no-project", "Новый чат без проекта", () => this.launchMenu(true), { glyph: "message", compact: true, height: 39 }))))
      .child(action("tasks-nav", "Задачи", "checklist", () => showPage("tasks"), page === "tasks"))
      .child(action("gitlab-nav", "Merge Requests", "gitlab", () => showPage("gitlab"), page === "gitlab", badge)));
    sidebar.child(div().mx(compact ? 5 : 14).child(rule()));
    sidebar.child(v_flex().id("codrive-projects").flex_1().min_h(0).px(compact ? 5 : 8).py(8).overflow_y_scrollbar()
      .child(h_flex().px(7).h(28).items_center().gap(4).flex_none()
        .child(div().flex_1().font_semibold().text_size(11).text_color(t.muted).child(compact ? "" : this.inbox ? "ЛЕНТА ЧАТОВ" : "ПРОЕКТЫ"))
        .child(button("open-project", "Открыть папку…", (_e, cx) => this.openProject(cx), { glyph: "plus", compact: true, height: 24 })))
      .children(this.inbox
        ? [...live].sort((a, b) => (statusRank[b.status] ?? 0) - (statusRank[a.status] ?? 0) || b.seq - a.seq)
          .map(agent => this.sidebarRow(`agent-${agent.address}`, agent.title || agent.tab_name, "terminal",
            () => { showPage("work"); run("agent.focus", { terminal: agent.address }); }, compact, false, agent.status, agent.space_name))
        : all.map(space => this.spaceSection(space, lead, compact, page))));
    return sidebar.child(rule())
      .child(h_flex().h(46).px(7).gap(2).items_center().flex_none()
        .child(button("workspace", "Рабочая область", () => this.select(all.find(space => space.active)), { glyph: "terminal", compact, selected: page === "work" }).flex_1())
        .child(button("project-tools", "Действия с проектом", () => this.popup("project", { width: 240, height: 158 }), { glyph: "folder", compact: true }))
        .when(!compact, el => el.child(button("settings", "Настройки Herdr", () => run("app.settings"), { glyph: "settings", compact: true }))));
  }

  sidebarRow(id, label, glyph, onClick, compact, selected, status, hint = label, action = null) {
    const t = theme();
    return button(id, label, onClick, { glyph, hint, selected, compact, height: 29 })
      .w_full().flex_none().text_size(13)
      .when(Boolean(statusRank[status]), el => el.child(div().ml_auto().size(6).rounded(3).bg(t[status])))
      .when(Boolean(action), el => el.child(action));
  }

  spaceSection(space, lead, compact, page) {
    const tabs = space.tabs.filter(tab => !tab.settled || tab.active);
    const folded = compact || this.collapsed.has(space.id);
    const more = this.expanded.has(space.id);
    const visible = more ? tabs : tabs.slice(0, 5);
    if (!folded && !more && !visible.some(tab => tab.active) && tabs.some(tab => tab.active)) visible[4] = tabs.find(tab => tab.active);
    const title = space.machine ? `${space.name} · ${space.machine}` : space.name;
    const jump = (_e, cx) => {
      if (!compact && folded) { this.collapsed.delete(space.id); cx.notify(); }
      this.select(space);
    };
    const fold = !compact && tabs.length > 0
      ? button(`fold-${space.id}`, folded ? "Развернуть проект" : "Свернуть проект", (_e, cx) => {
        cx.stop_propagation();
        if (folded) this.collapsed.delete(space.id); else this.collapsed.add(space.id);
        cx.notify();
      }, { glyph: folded ? "chevron-right" : "chevron-down", compact: true, height: 24 }).ml_auto() : null;
    return v_flex().id(`project-${space.id}`).mb(8).flex_none()
      .child(this.sidebarRow(`space-${space.id}`, title, "folder", jump, compact,
        space.active && page === "work" && folded, null, space.folder || title, fold).font_semibold())
      .when(!folded, el => el.child(v_flex().pl(15)
        .children(visible.map(tab => this.sidebarRow(`tab-${tab.id}`, tabTitle(tab, lead.get(tab.id)), "terminal",
          () => this.select(space, tab), false, page === "work" && space.active && tab.active, tab.status)))
        .when(tabs.length > 5, list => list.child(button(`more-${space.id}`, more ? "Свернуть" : "Показать больше", (_e, cx) => {
          if (more) this.expanded.delete(space.id); else this.expanded.add(space.id);
          cx.notify();
        }, { height: 26 }).text_size(11)))));
  }

  renderMenu(view) {
    const overlay = props().overlay;
    const close = () => closeOverlay(overlay);
    const row = (id, text, glyph, action, enabled = true) => button(id, text, action, { glyph, enabled, height: 33 }).w_full().flex_none();
    const body = v_flex().size_full().p(6).bg(theme().popover).text_size(13);
    if (view === "launch") {
      const without = props().withoutProject;
      if (!without && !project()?.folder) {
        return body.child(div().p(6).text_color(theme().muted).child("Сначала откройте проект или запустите чат без проекта."))
          .child(row("no-project", "Чат без проекта", "message", () => { close(); this.launchMenu(true); }));
      }
      return body.children(AGENT_CHOICES.map(choice => row(choice.key, choice.name, "terminal",
        (_e, cx) => this.launch(choice, cx, without), !this.launching)));
    }
    const hasFolder = Boolean(project()?.folder);
    return body.child(row("open-folder", "Открыть папку…", "folder-plus", (_e, cx) => this.openProject(cx)))
      .child(row("new-worktree", "Создать worktree…", "branch", () => { close(); this.worktree("new"); }, hasFolder))
      .child(row("open-worktree", "Открыть worktree…", "folder", () => { close(); this.worktree("open"); }, hasFolder))
      .child(row("diff", "Незакоммиченные изменения", "git-compare", () => { close(); this.toggleDiff(); }, hasFolder));
  }

  renderTasks() {
    const t = theme();
    return v_flex().size_full().bg(t.canvas)
      .child(h_flex().h(52).px(27).items_center().bg(t.canvas).font_semibold().text_size(15).child("Задачи"))
      .child(rule())
      .child(v_flex().flex_1().items_center().justify_center().gap(12).px(24)
        .child(icon("checklist", t.muted, 27))
        .child(div().font_semibold().text_size(16).child("Яндекс Трекер"))
        .child(div().text_size(13).text_color(t.muted).child("Задачи открываются в браузере с вашей текущей сессией."))
        .child(button("tracker-open", "Открыть Трекер", (_e, cx) => openLink(TRACKER, cx), { fill: true })));
  }

  render() {
    const view = this.view;
    if (view === "sidebar") return this.renderSidebar();
    if (view === "gitlab") return this.page?.render() ?? div();
    if (view === "tasks") return this.renderTasks();
    if (view === "gitlab-settings") return this.settings?.render() ?? div();
    if (view === "mr-actions") return MergeRequestMenu();
    if (view === "pick") return Picker();
    if (view === "project" || view === "launch") return this.renderMenu(view);
    return div();
  }
}
