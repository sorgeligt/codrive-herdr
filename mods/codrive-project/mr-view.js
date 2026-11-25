import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { checking, closeOverlay, exec, notify, openOverlay, props, setShared, shared, theme, window } from "herdr";
import { loadAttention } from "./attention.js";
import { DEFAULT_GITLAB, SCOPES, SORTS, TRACKER, displayRepository, emptySnapshot, externalURL, gitlabConfig, groupByRepository, loadGitlab, mergeReadiness, projectRequests, reviewState } from "./gitlab.js";
import { MOD, activePage, button, icon, rule } from "./ui.js";

const CONFIG = "codrive.gitlab.config";
const BADGE = "codrive.gitlab.attention";
const CHOICE = "codrive.gitlab.choice";
const DAY = 86400000;
const MONTHS = "янв. февр. марта апр. мая июня июля авг. сент. окт. нояб. дек.".split(" ");
const config = () => shared(CONFIG) ?? DEFAULT_GITLAB;
const configKey = ({ host, group }) => `${host}/${group}`;
const colors = t => ({ success: t.ansi2, working: t.ansi3, danger: t.ansi1, muted: t.muted });
const label = (text, color, size = 13) => div().min_w(0).truncate().text_size(size).text_color(color).child(text);

export function attentionBadge() {
  const badge = shared(BADGE);
  return badge?.config === configKey(config()) ? badge.count : 0;
}

export function openLink(value, cx, host) {
  const url = externalURL(value, host);
  if (!url) return;
  try { cx.open_url(url); }
  catch { notify({ title: "Не удалось открыть ссылку", level: "error" }); }
}

const menu = (kind, width, items) => openOverlay({
  mod: MOD, kind: "popup", width, height: Math.min(353, items.length * 30 + 12),
  props: { view: "pick", kind, items },
});

export function Picker() {
  const t = theme();
  const { items = [], kind, overlay } = props();
  return v_flex().id("mr-picker").size_full().p(6).bg(t.popover).overflow_y_scrollbar()
    .children(items.map(([id, name]) => button(`pick-${id}`, name, () => {
      setShared(CHOICE, { kind, id, token: `${Date.now()}-${Math.random()}` });
      closeOverlay(overlay);
    }).w_full().flex_none()));
}

export function MergeRequestMenu() {
  const { url: rawURL, issue, overlay } = props();
  const url = externalURL(rawURL, config().host);
  const task = /^[A-Z][A-Z0-9]+-[0-9]+$/.test(issue ?? "") ? `${TRACKER}/${issue}` : null;
  const row = (id, name, glyph, action) => button(id, name, (_e, cx) => {
    action(cx);
    closeOverlay(overlay);
  }, { glyph }).w_full().flex_none();
  return v_flex().size_full().p(6).bg(theme().popover).overflow_y_scrollbar()
    .when(Boolean(url), el => el.child(row("open-mr-link", "Открыть в GitLab", "gitlab", cx => openLink(url, cx, config().host)))
      .child(row("copy-mr-link", "Копировать ссылку на MR", "file-text", cx => {
        cx.write_to_clipboard(url);
        notify({ title: "Ссылка скопирована" });
      })))
    .when(Boolean(task), el => el.child(row("open-issue-link", `Открыть ${issue}`, "checklist", cx => openLink(task, cx))));
}

function field(id, state, framed = true) {
  const t = theme();
  return Input.new(state).id(id).h(32).px(framed ? 8 : 4).rounded(6)
    .when(framed, el => el.border_1().border_color(t.border))
    .bg(t.surface).text_size(14).text_color(t.foreground);
}

export class GitlabSettings {
  constructor() {
    const { host, group } = config();
    this.host = InputState.new({ placeholder: "Хост GitLab" });
    this.group = InputState.new({ placeholder: "Путь группы GitLab" });
    this.host.set_value(host);
    this.group.set_value(group);
  }

  save(cx) {
    try {
      setShared(CONFIG, gitlabConfig(this.host.value(), this.group.value()));
      closeOverlay(props().overlay);
    } catch (error) { this.error = error.message; cx.notify(); }
  }

  render() {
    const t = theme();
    return v_flex().size_full().p(18).gap(9).bg(t.popover).text_color(t.foreground)
      .child(div().font_semibold().text_size(15).child("Настройки GitLab"))
      .child(field("gitlab-host", this.host).accessibility_label("Хост GitLab").w_full())
      .child(field("gitlab-group", this.group).accessibility_label("Группа GitLab").w_full())
      .child(div().text_size(12).text_color(this.error ? t.ansi1 : t.muted)
        .child(this.error ?? "Используется существующая авторизация glab."))
      .child(h_flex().justify_end().gap(6)
        .child(button("cancel", "Отмена", () => closeOverlay(props().overlay)))
        .child(button("save", "Сохранить", (_e, cx) => this.save(cx), { fill: true })));
  }
}

function relativeDate(time) {
  if (!Number.isFinite(time)) return "—";
  const day = value => {
    const d = new Date(value);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY;
  };
  const age = day(Date.now()) - day(time);
  if (age === 0) return "сегодня";
  if (age === 1) return "вчера";
  if (age > 1 && age <= 7) return `${age} дн.`;
  const d = new Date(time);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : ""}`;
}

export class GitlabPage {
  constructor(cx) {
    this.snapshot = emptySnapshot();
    this.scope = "all";
    this.repository = "";
    this.sort = localStorage.getItem("mr-sort") || "newest";
    this.choice = shared(CHOICE)?.token;
    this.search = InputState.new({ placeholder: "Поиск MR…" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.attention = [];
    this.width = 900;
    if (!checking()) cx.timer.every(300, cx => this.tick(cx));
  }

  tick(cx) {
    if (activePage() !== "gitlab") return;
    const selection = shared(CHOICE);
    if (selection?.token && this.choice !== selection.token) {
      this.choice = selection.token;
      if (selection.kind === "repository") this.repository = selection.id;
      if (selection.kind === "sort" && SORTS.some(([id]) => id === selection.id)) {
        this.sort = selection.id;
        localStorage.setItem("mr-sort", this.sort);
      }
      cx.notify();
    }
    const key = configKey(config());
    const due = this.loadedAt && Date.now() - this.loadedAt >= 15 * 60 * 1000 && window()?.active !== false;
    if (key !== this.context || (!this.loading && due)) this.refresh(cx);
  }

  refresh(cx) {
    const target = config(), key = configKey(target);
    if (this.loading && key === this.context) return;
    if (key !== this.context) {
      this.snapshot = emptySnapshot();
      this.attention = [];
      this.repository = "";
      this.context = key;
    }
    const marker = {};
    const current = () => this.loading === marker && configKey(config()) === key;
    this.loading = marker;
    this.attentionError = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        await loadGitlab(target, exec, this.snapshot, snapshot => {
          if (this.snapshot.username && this.snapshot.username !== snapshot.username) {
            this.attention = [];
            setShared(BADGE, { config: key, count: 0 });
          }
          this.snapshot = snapshot;
          if (this.repository && !projectRequests(snapshot).repositories.includes(this.repository)) this.repository = "";
          cx.notify();
        }, current);
        if (!current()) return;
        const attention = await loadAttention(target, this.snapshot, exec, current);
        if (current()) {
          this.attention = attention;
          setShared(BADGE, { config: key, count: attention.length });
        }
      } catch {
        if (current()) this.attentionError = "Не удалось проверить MR, требующие внимания.";
      } finally {
        if (current()) { this.loading = null; this.loadedAt = Date.now(); cx.notify(); }
      }
    });
  }

  filters(projection) {
    const t = theme(), { group } = config();
    const display = path => displayRepository(path, group);
    const sizes = this.width >= 695;
    const scopes = h_flex().rounded(6).bg(t.raised).flex_none().gap(2).children(SCOPES.map(([id, name]) =>
      button(`scope-${id}`, `${name} ${projection.counts[id]}`, (_e, cx) => { this.scope = id; cx.notify(); }, {
        selected: id === this.scope, height: 25,
      }).when(id === this.scope, el => el.bg(t.accent).text_color("#ffffff"))));
    const menus = h_flex().min_w(0).gap(8).items_center()
      .child(button("mr-repository", this.repository ? display(this.repository) : "Все репозитории",
        () => menu("repository", 285, [["", "Все репозитории"], ...projection.repositories.map(path => [path, display(path)])]),
        { glyph: "chevron-down", height: 25, fill: true }).max_w(215).min_w(0))
      .child(div().flex_1())
      .child(button("mr-sort", SORTS.find(([id]) => this.sort === id)?.[1] ?? SORTS[0][1],
        () => menu("sort", 240, SORTS), { glyph: "chevron-down", height: 25, fill: true }).max_w(230).min_w(0));
    const wrap = v_flex().w_full().px(15).py(10).gap(7).text_size(12).flex_none();
    return sizes ? wrap.child(h_flex().items_center().gap(12).child(scopes).child(menus.flex_1()))
      : wrap.child(scopes).child(menus);
  }

  attentionBar() {
    const t = theme();
    const content = v_flex().w_full().flex_none();
    if (this.attention.length) {
      content.child(h_flex().id("attention-items").min_h(42).px(18).gap(9).items_center().overflow_x_scroll()
        .child(div().flex_none().font_semibold().text_size(14).child("На просмотр"))
        .child(div().flex_none().px(7).py(2).rounded(8).bg(t.raised).text_color(t.accent).child(String(this.attention.length)))
        .children(this.attention.map(({ mr, reasons }) => button(`attention-${mr.id}`, mr.reference,
          (_e, cx) => openLink(mr.url, cx, config().host), { hint: `${mr.title}\n${reasons.join("\n")}`, enabled: Boolean(mr.url) })
          .flex_none().text_color(t.accent))));
    }
    if (this.attentionError && !Object.keys(this.snapshot.errors).length) {
      content.child(div().px(18).py(5).text_color(t.muted).text_size(11).child(this.attentionError));
    }
    return content.child(rule());
  }

  row(mr, section) {
    const t = theme(), tones = colors(t), host = config().host;
    const state = reviewState(mr, section, this.snapshot.username);
    const readiness = section === "authored" ? mergeReadiness(mr) : null;
    const meta = [mr.path, mr.reference, section === "review" && mr.author].filter(Boolean).join("  ·  ");
    const goto = (_e, cx) => openLink(mr.url, cx, host);
    const hasActions = Boolean(mr.url || mr.issue);
    const actions = (_e, cx) => {
      cx.stop_propagation();
      openOverlay({
        mod: MOD, kind: "popup", width: 242, height: 12 + (mr.url ? 60 : 0) + (mr.issue ? 30 : 0),
        props: { view: "mr-actions", url: mr.url, issue: mr.issue },
      });
    };
    const wide = this.width >= 780;
    const status = v_flex().w(wide ? 155 : 115).flex_none().gap(4);
    if (state) status.child(h_flex().gap(5).items_center()
      .child(icon(state[2], tones[state[1]], 12)).child(label(state[0], t.muted, 12)));
    if (readiness) status.child(h_flex().gap(5).items_center().tooltip(readiness.problems.join("\n") || readiness.label)
      .child(icon(readiness.tone === "danger" ? "x" : readiness.tone === "success" ? "check" : "minus", tones[readiness.tone], 12))
      .child(label(readiness.label, t.muted, 12)));
    return v_flex().id(`mr-${mr.id}`).w_full().flex_none()
      .child(h_flex().w_full().h(72).gap(wide ? 13 : 7).pl(wide ? 26 : 10).pr(wide ? 22 : 8).items_center().hover(s => s.bg(t.hover))
        .when(Boolean(mr.url), el => el.cursor_pointer().on_click(goto))
        .when(hasActions, el => el.on_mouse_down("right", actions))
        .child(div().w(wide ? 14 : 7).flex_none()
          .when(this.attention.some(entry => entry.mr.id === mr.id), el => el.child(div().size(6).rounded(3).bg(t.accent))))
        .child(icon(mr.draft ? "square-pen" : "pull", mr.conflicts ? tones.danger : t.muted, 14))
        .child(v_flex().gap(4).flex_1().min_w(0)
          .child(label(mr.title, t.foreground, 16).font_semibold().id(`mr-title-${mr.id}`).tooltip(mr.title))
          .child(h_flex().items_center().min_w(0).gap(6)
            .child(label(meta, t.muted, 12))
            .when(Boolean(mr.issue), el => el.child(label(mr.issue, t.muted, 12).id(`mr-issue-${mr.id}`)
              .max_w(150).flex_none().cursor_pointer().hover(s => s.text_color(t.accent))
              .tooltip(`Открыть ${mr.issue} в Трекере`).on_click((_e, cx) => {
                cx.stop_propagation();
                openLink(`${TRACKER}/${mr.issue}`, cx);
              })))))
        .child(status)
        .when(this.width >= 550, el => el.child(h_flex().w(wide ? 56 : 37).justify_end().items_center().gap(4).flex_none()
          .when(mr.comments > 0, item => item.child(icon("message", t.muted, 13)).child(label(String(mr.comments), t.muted, 12)))))
        .when(this.width >= 650, el => el.child(h_flex().w(wide ? 82 : 65).justify_end().flex_none().child(label(relativeDate(mr.updated), t.muted, 12))))
        .child(button(`mr-actions-${mr.id}`, `Действия с ${mr.reference}`, actions, {
          glyph: "more", compact: true, enabled: hasActions,
        })))
      .child(div().ml(wide ? 75 : 40).h(1).bg(t.border));
  }

  render() {
    const t = theme(), projection = projectRequests(this.snapshot, {
      scope: this.scope, repository: this.repository, sort: this.sort, search: this.search.value(),
    });
    const hasRows = projection.groups.some(group => group.rows.length);
    const error = this.snapshot.errors.account;
    const sectionErrors = Object.entries(this.snapshot.errors)
      .filter(([id]) => id !== "account" && (this.scope === "all" || this.scope === id));
    return v_flex().size_full().min_h(0).min_w(0).bg(t.canvas).text_color(t.foreground)
      .on_size_change((size, cx) => { if (this.width !== size.width) { this.width = size.width; cx.notify(); } })
      .child(h_flex().h(58).px(28).gap(8).items_center().flex_none().border_b(1).border_color(t.border)
        .child(label("Merge Requests", t.foreground, 17).font_semibold().flex_1())
        .child(h_flex().w(this.width >= 650 ? 292 : 158).min_w(65).h(36).px(8).gap(4).items_center()
          .rounded(7).border_1().border_color(t.border).bg(t.surface)
          .child(icon("search", t.muted, 15))
          .child(field("mr-search", this.search, false).accessibility_label("Поиск MR").min_w(0).flex_1()))
        .child(button("mr-refresh", this.loading ? "Обновление…" : "Обновить Merge Requests", (_e, cx) => this.refresh(cx), {
          glyph: this.loading ? "clock" : "spinner", compact: true, enabled: !this.loading,
        }))
        .child(button("mr-settings", "Настройки GitLab", () => openOverlay({
          mod: MOD, kind: "dialog", width: 420, height: 224, props: { view: "gitlab-settings" },
        }), { glyph: "sliders", compact: true })))
      .child(this.filters(projection))
      .child(this.attentionBar())
      .child(v_flex().id("mr-list").flex_1().min_h(0).min_w(0).overflow_y_scrollbar()
        .when(Boolean(error), el => el.child(div().px(18).py(10).text_size(13).text_color(t.ansi1).child(error)))
        .children(sectionErrors.map(([id, message]) => div().px(18).py(7).text_size(12).text_color(t.ansi1)
          .child(`${id === "authored" ? "Мои MR" : "На ревью"}: ${message}`)))
        .when(!hasRows && !error && !sectionErrors.length, el => el.child(v_flex().flex_1().items_center().justify_center().gap(8).py(26)
          .child(icon(this.loading ? "clock" : "gitlab", t.muted, 23))
          .child(div().text_size(13).text_color(t.muted).child(this.loading ? "Загружаем merge requests…" :
            this.repository || this.search.value().trim() ? "По этому фильтру ничего не найдено" : "Нет открытых merge requests"))))
        .children(projection.groups.filter(group => group.rows.length).map(group => v_flex().id(`group-${group.id}`).w_full().flex_none()
          .child(div().px(12).py(13).border_b(1).border_color(t.border).text_size(12).text_color(t.muted).font_semibold()
            .child(`${group.label.toUpperCase()} · ${group.rows.length}`))
          .children(groupByRepository(group.rows).map(repo => v_flex().id(`${group.id}-${repo.path}`).w_full().flex_none()
            .child(h_flex().h(32).px(16).gap(7).items_center().bg(t.surface).border_b(1).border_color(t.border)
              .child(icon("folder", t.muted, 14))
              .child(label(`${displayRepository(repo.path, config().group)} · ${repo.rows.length}`, t.muted, 12)
                .font_semibold().tooltip(repo.path)))
            .children(repo.rows.map(mr => this.row(mr, group.id))))))));
  }
}
