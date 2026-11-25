export const DEFAULT_GITLAB = { host: "gitlab.cm.expert", group: "rw" };
export const TRACKER = "https://st.yandex-team.ru";
export const SCOPES = [
  ["all", "Все"], ["authored", "Мои"], ["review", "На ревью"],
];
export const SORTS = [
  ["newest", "Недавно обновлённые"], ["oldest", "Давно не обновлялись"],
  ["titleAsc", "Название: А → Я"], ["titleDesc", "Название: Я → А"],
  ["repository", "Репозиторий: А → Я"], ["comments", "Больше комментариев"],
];
const SECTIONS = ["authored", "review"];

export function gitlabConfig(host, group) {
  host = host.trim().toLowerCase();
  group = group.trim().replace(/^\/+|\/+$/g, "");
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::[0-9]{1,5})?$/.test(host)) {
    throw new Error("Введите имя хоста GitLab без https:// и пути.");
  }
  if (!/^[a-z0-9_-][a-z0-9_.-]*(?:\/[a-z0-9_-][a-z0-9_.-]*)*$/i.test(group)) {
    throw new Error("Введите путь группы GitLab, например group/subgroup.");
  }
  return { host, group };
}

export function externalURL(value, host) {
  const match = /^https?:\/\/([a-z0-9.-]+(?::[0-9]+)?)(?:[/?#][^\s\\\x00-\x1f\x7f]*)?$/i.exec(value ?? "");
  return match && (!host || match[1].toLowerCase() === host) ? match[0] : null;
}

const string = value => typeof value === "string" ? value : "";
const positiveID = value => Number.isSafeInteger(value) && value > 0;
const trackerKey = value => /(?:^|[^A-Z0-9])([A-Z][A-Z0-9]+-[0-9]+)(?![A-Z0-9])/.exec(value)?.[1];
const sameUser = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

function normalize(raw, host) {
  const iid = raw?.iid;
  const path = string(raw?.references?.full).split("!")[0];
  const url = externalURL(raw?.web_url, host);
  const title = string(raw?.title);
  if (!positiveID(raw?.id) || !positiveID(iid) || !path || !title) {
    throw new Error("GitLab вернул MR без идентификатора, проекта или названия.");
  }
  const branch = string(raw.source_branch);
  return {
    id: raw.id, iid, path, url, title, branch,
    reference: string(raw.references?.short) || `!${iid}`,
    issue: trackerKey(title) ?? trackerKey(branch),
    username: string(raw.author?.username),
    author: string(raw.author?.name) || string(raw.author?.username),
    draft: raw.draft === true || raw.work_in_progress === true,
    updated: Date.parse(string(raw.updated_at)),
    comments: Math.max(0, Number(raw.user_notes_count) || 0),
    conflicts: raw.has_conflicts === true,
    status: string(raw.detailed_merge_status),
  };
}

function collator(usage) {
  try { return new Intl.Collator("ru", { usage, sensitivity: "base", numeric: usage === "sort" }); }
  catch { return null; }
}

const compare = collator("sort")?.compare ?? ((a, b) => a.localeCompare(b));
const fold = text => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function projectRequests(snapshot, { scope = "all", repository = "", search = "", sort = "newest" } = {}) {
  const authored = new Map(snapshot.authored.map(mr => [mr.id, mr]));
  const review = new Map(snapshot.review
    .filter(mr => !authored.has(mr.id) && !sameUser(mr.username, snapshot.username))
    .map(mr => [mr.id, mr]));
  const repositories = [...new Set([...authored.values(), ...review.values()].map(mr => mr.path))].sort(compare);
  const query = fold(search.trim());
  const matching = mr => (!repository || mr.path === repository)
    && (!query || [mr.title, mr.path, mr.reference, mr.author, mr.branch, mr.issue ?? ""].some(value => fold(value).includes(query)));
  const order = (a, b) => {
    const first = sort === "titleAsc" ? compare(a.title, b.title)
      : sort === "titleDesc" ? compare(b.title, a.title)
        : sort === "repository" ? compare(a.path, b.path) || compare(a.title, b.title)
          : sort === "comments" ? b.comments - a.comments : 0;
    if (first) return first;
    const aHasDate = Number.isFinite(a.updated), bHasDate = Number.isFinite(b.updated);
    if (aHasDate !== bHasDate) return aHasDate ? -1 : 1;
    return (aHasDate ? (sort === "oldest" ? a.updated - b.updated : b.updated - a.updated) : 0) || a.id - b.id;
  };
  const groups = [
    ["authored", "Мои MR", authored], ["review", "На ревью", review],
  ].filter(([id]) => scope === "all" || id === scope)
    .map(([id, label, requests]) => ({ id, label, rows: [...requests.values()].filter(matching).sort(order) }));
  return { groups, repositories, counts: { all: authored.size + review.size, authored: authored.size, review: review.size } };
}

export function groupByRepository(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.path)) groups.set(row.path, []);
    groups.get(row.path).push(row);
  }
  // Preserve the first matching row's order across repositories, and the existing sort within each.
  return Array.from(groups, ([path, rows]) => ({ path, rows }));
}

export const displayRepository = (path, group) => group && path.startsWith(`${group}/`) ? path.slice(group.length + 1) : path;

export const emptySnapshot = () => ({ authored: [], review: [], username: "", errors: {} });

export async function gitlabRequest(exec, host, endpoint, extra = []) {
  let result;
  try {
    result = await exec("glab", ["api", "--hostname", host, endpoint, ...extra], { on: null, timeout: 30000 });
  } catch (error) {
    const missing = /not found|no such file|cannot find/i.test(String(error?.message ?? error));
    throw new Error(missing ? "Установите glab (brew install glab)." : "Не удалось запустить glab.");
  }
  if (result.code !== 0) {
    const diagnostic = result.stderr ?? "";
    if (/HTTP 401|not logged|not authenticated|no token|glab auth login|authentication failed/i.test(diagnostic)) {
      throw new Error(`Авторизуйтесь: glab auth login --hostname ${host}`);
    }
    if (/HTTP 403|HTTP 404/i.test(diagnostic)) {
      throw new Error("Нет доступа к GitLab или группа не найдена. Проверьте хост, группу и доступ.");
    }
    throw new Error("Не удалось получить данные GitLab. Проверьте подключение и повторите.");
  }
  try { return JSON.parse(result.stdout); }
  catch { throw new Error("GitLab вернул некорректный JSON."); }
}

const APPROVALS = "approved approvedBy { nodes { username } } reviewers { nodes { username mergeRequestInteraction { reviewState } } }";
const CHECKS = "headPipeline { status } mergeabilityChecks { identifier status } discussions { nodes { resolvable resolved } }";

async function graphBatch(exec, host, rows, fields) {
  const vars = rows.map((_, i) => `$p${i}: ID!, $iid${i}: String!`).join(", ");
  const body = rows.map((_, i) => `item${i}: project(fullPath: $p${i}) { mergeRequest(iid: $iid${i}) { ${fields} } }`).join("\n");
  const args = ["-f", `query=query CodriveHerdr(${vars}) {\n${body}\n}`];
  rows.forEach((mr, i) => args.push("-f", `p${i}=${mr.path}`, "-f", `iid${i}=${mr.iid}`));
  const root = await gitlabRequest(exec, host, "graphql", args);
  if (!root?.data) return [];
  return rows.flatMap((row, i) => {
    const node = root.data[`item${i}`]?.mergeRequest;
    return node ? [[row.id, node]] : [];
  });
}

export async function loadGitlab(config, exec, previous = emptySnapshot(), publish = () => {}, current = () => true) {
  const { host, group } = config;
  const next = { ...previous, errors: {} };
  try {
    const me = await gitlabRequest(exec, host, "user");
    if (!positiveID(me?.id) || !string(me.username)) throw new Error("Не удалось определить пользователя GitLab.");
    if (!current()) return;
    // Не оставляем результаты другого аккаунта, если glab перелогинился на том же хосте.
    if (previous.username && !sameUser(previous.username, me.username)) {
      next.authored = []; next.review = [];
    }
    next.username = me.username;
    const base = `groups/${encodeURIComponent(group)}/merge_requests?scope=all&state=opened&per_page=50`;
    await Promise.all(SECTIONS.map(async section => {
      const filter = section === "authored" ? `author_id=${me.id}` : `reviewer_username=${encodeURIComponent(me.username)}`;
      try {
        const rows = await gitlabRequest(exec, host, `${base}&${filter}`, ["--paginate"]);
        if (!Array.isArray(rows)) throw new Error("GitLab не вернул список merge requests.");
        const old = new Map(next[section].map(row => [row.id, row]));
        next[section] = rows.map(raw => {
          const row = normalize(raw, host);
          const cached = old.get(row.id);
          return cached && Number.isFinite(row.updated) && cached.updated === row.updated
            ? { ...row, approvals: cached.approvals, checks: cached.checks } : row;
        });
      } catch (error) { next.errors[section] = error.message; }
    }));
  } catch (error) {
    next.errors.account = error.message;
  }
  if (!current()) return;
  publish({ ...next });
  if (next.errors.account) return;

  const authored = next.errors.authored ? [] : next.authored;
  const review = next.errors.review ? [] : next.review;
  const all = [...new Map([...authored, ...review].map(row => [row.id, row])).values()];
  const enrich = async (rows, size, fields, label) => {
    const nodes = new Map();
    for (let start = 0; start < rows.length && current(); start += size) {
      try {
        for (const [id, node] of await graphBatch(exec, host, rows.slice(start, start + size), fields)) nodes.set(id, node);
      } catch { /* Данные списка не пропадают, если GraphQL недоступен. */ }
    }
    return [label, nodes];
  };
  const additions = await Promise.all([enrich(all, 8, APPROVALS, "approvals"), enrich(authored, 12, CHECKS, "checks")]);
  if (!current()) return;
  for (const section of SECTIONS) {
    next[section] = next[section].map(row => {
      const merged = { ...row };
      for (const [name, nodes] of additions) {
        const node = nodes.get(row.id);
        if (name === "approvals" ? typeof node?.approved === "boolean"
          : node && ("headPipeline" in node || "discussions" in node || "mergeabilityChecks" in node)) merged[name] = node;
      }
      return merged;
    });
  }
  publish({ ...next });
}

export function reviewState(mr, section, username) {
  if (mr.draft) return ["Draft", "muted", "square-pen"];
  const approvals = mr.approvals;
  const reviewers = approvals?.reviewers?.nodes ?? [];
  const mine = section === "review" && reviewers.find(reviewer => sameUser(reviewer.username, username));
  if (mine) {
    switch (mine.mergeRequestInteraction?.reviewState) {
      case "REQUESTED_CHANGES": return ["Правки", "danger", "x"];
      case "REVIEW_STARTED": case "REVIEWED": return ["Ревью идёт", "working", "clock"];
      case "APPROVED": return ["Одобрено", "success", "circle-check"];
      case "UNREVIEWED": case "UNAPPROVED": return ["Ждёт ревью", "muted", "clock"];
      default: return approvals.approved ? ["Одобрено", "success", "circle-check"] : ["Ждёт ревью", "muted", "clock"];
    }
  }
  const own = reviewers;
  const states = own.map(reviewer => reviewer.mergeRequestInteraction?.reviewState).filter(Boolean);
  if (states.includes("REQUESTED_CHANGES")) return ["Правки", "danger", "x"];
  if (states.includes("UNREVIEWED") || states.includes("UNAPPROVED") || (own.length && !states.length)) return ["Ждёт ревью", "muted", "clock"];
  if (states.includes("REVIEW_STARTED")) return ["Ревью идёт", "working", "clock"];
  if (states.length && states.every(state => state === "APPROVED")) return ["Одобрено", "success", "circle-check"];
  if (own.length) return ["Ждёт ревью", "muted", "clock"];
  return null;
}

export function mergeReadiness(mr) {
  const checks = mr.checks;
  const failed = new Set((checks?.mergeabilityChecks ?? []).filter(item => item.status === "FAILED").map(item => item.identifier));
  const problems = [];
  if (mr.conflicts || mr.status === "conflict" || failed.has("CONFLICT")) problems.push("Конфликты");
  if (mr.status === "need_rebase" || failed.has("NEED_REBASE")) problems.push("Нужен rebase");
  if (mr.draft || mr.status === "draft_status" || failed.has("DRAFT_STATUS")) problems.push("Draft");
  if (mr.status === "requested_changes" || reviewState({ ...mr, draft: false }, "authored")?.[0] === "Правки") problems.push("Запрошены правки");
  if (mr.status === "discussions_not_resolved" || failed.has("DISCUSSIONS_NOT_RESOLVED")
    || checks?.discussions?.nodes?.some(discussion => discussion.resolvable === true && discussion.resolved === false)) problems.push("Есть обсуждения");
  const pipeline = checks?.headPipeline?.status;
  if (pipeline && !["SUCCESS", "SKIPPED"].includes(pipeline)) {
    problems.push(({ FAILED: "CI упал", RUNNING: "CI выполняется", MANUAL: "CI ждёт запуска" })[pipeline] ?? "Проверьте CI");
  } else if (["ci_must_pass", "ci_still_running"].includes(mr.status) || failed.has("CI_MUST_PASS")) problems.push("CI не пройден");
  for (const check of failed) {
    if (!["CONFLICT", "NEED_REBASE", "DRAFT_STATUS", "CI_MUST_PASS", "DISCUSSIONS_NOT_RESOLVED", "NOT_APPROVED"].includes(check)) problems.push(`Проверка GitLab: ${check}`);
  }
  const pending = ["checking", "unchecked", "approvals_syncing"].includes(mr.status);
  if (mr.status && !pending && !["mergeable", "not_approved", "conflict", "need_rebase", "draft_status",
    "requested_changes", "ci_must_pass", "ci_still_running", "discussions_not_resolved"].includes(mr.status)) {
    problems.push(`Мерж заблокирован: ${mr.status}`);
  }
  if (problems.length) return { label: problems.length > 1 ? `Есть проблемы ${problems.length}` : problems[0], tone: "danger", problems };
  if (pending || !checks || typeof mr.approvals?.approved !== "boolean") {
    return { label: pending ? "Проверяется…" : "Нет данных", tone: "muted", problems };
  }
  return {
    label: mr.approvals.approved && mr.status !== "not_approved" && !failed.has("NOT_APPROVED") ? "Ready for Merge" : "Всё ок",
    tone: "success", problems,
  };
}
