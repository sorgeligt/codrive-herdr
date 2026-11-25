import { gitlabRequest, projectRequests } from "./gitlab.js";

const date = value => Date.parse(value) || 0;
const uid = note => Number(note.id.split("/").pop());
const isOwn = (note, username) => note.author?.username?.toLowerCase() === username;
const resolved = note => note.discussion?.resolvable && note.discussion?.resolved;

function humanThreads(notes) {
  const groups = new Map();
  for (const note of notes) {
    if (note.system || !note.author?.username || note.author.bot) continue;
    const id = note.discussion?.id ?? note.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(note);
  }
  return [...groups.values()].map(group => group.sort((a, b) => date(a.createdAt) - date(b.createdAt) || uid(a) - uid(b)));
}

export function attentionReasons({ authored, approvedByMe, notes }, username) {
  const me = username.toLowerCase();
  if (!me) return [];
  const threads = humanThreads(notes);
  const escaped = me.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mention = new RegExp(`(?:^|[^a-z0-9_@./-])@${escaped}(?![a-z0-9_.-])`, "i");
  const reasons = new Set();
  if (!authored && !approvedByMe && !threads.some(thread => thread.some(note => isOwn(note, me)))) reasons.add("Ждёт вашего ревью");
  for (const thread of threads) {
    const last = thread[thread.length - 1];
    if (isOwn(last, me) || last.reactedByMe || resolved(last)) continue;
    if (thread.some(note => mention.test(note.body))) reasons.add("Вас упомянули");
    if (authored) {
      reasons.add(last.discussion?.resolvable ? "Нерешённое обсуждение" : `Комментарий: ${last.author.username}`);
    } else if (thread.some(note => isOwn(note, me))) reasons.add("Ответ в обсуждении");
  }
  return [...reasons];
}

const DETAIL = `query CodriveAttention($project: ID!, $iid: String!, $afterNotes: String, $afterApprovers: String) {
  project(fullPath: $project) { mergeRequest(iid: $iid) {
    notes(first: 100, after: $afterNotes) {
      nodes { id createdAt system body author { username bot } discussion { id resolvable resolved } }
      pageInfo { hasNextPage endCursor }
    }
    approvedBy(first: 100, after: $afterApprovers) { nodes { username } pageInfo { hasNextPage endCursor } }
  } }
}`;

function nextPage(page, seen) {
  if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean") throw new Error("Неполный ответ GitLab");
  if (!page.pageInfo.hasNextPage) return null;
  const cursor = page.pageInfo.endCursor;
  if (!cursor || seen.has(cursor)) throw new Error("Повтор страницы GitLab");
  seen.add(cursor);
  return cursor;
}

async function details(mr, username, request, current) {
  const notes = [];
  let approvedByMe = false;
  let notesAfter, approvalsAfter;
  const notesPages = new Set(), approvalPages = new Set();
  do {
    if (!current()) return;
    const args = ["-f", `query=${DETAIL}`, "-f", `project=${mr.path}`, "-f", `iid=${mr.iid}`];
    if (notesAfter) args.push("-f", `afterNotes=${notesAfter}`);
    if (approvalsAfter) args.push("-f", `afterApprovers=${approvalsAfter}`);
    const payload = await request("graphql", args);
    const data = payload?.data?.project?.mergeRequest;
    if (!data || payload.errors?.length) throw new Error("Не удалось прочитать обсуждения MR");
    if (notesAfter !== null) {
      notesAfter = nextPage(data.notes, notesPages);
      notes.push(...data.notes.nodes);
    }
    if (approvalsAfter !== null) {
      approvalsAfter = nextPage(data.approvedBy, approvalPages);
      approvedByMe ||= data.approvedBy.nodes.some(author => author.username?.toLowerCase() === username);
    }
  } while (notesAfter || approvalsAfter);
  for (const thread of humanThreads(notes)) {
    const last = thread[thread.length - 1];
    if (!current()) return;
    if (isOwn(last, username) || resolved(last)) continue;
    const id = uid(last);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Некорректный ID комментария");
    const endpoint = `projects/${encodeURIComponent(mr.path)}/merge_requests/${mr.iid}/notes/${id}/award_emoji?per_page=100`;
    const awards = await request(endpoint, ["--paginate"]);
    if (!Array.isArray(awards)) throw new Error("Не удалось прочитать реакции MR");
    last.reactedByMe = awards.some(award => award.user?.username?.toLowerCase() === username);
  }
  return { notes, approvedByMe };
}

export async function loadAttention(config, snapshot, exec, current = () => true) {
  if (!snapshot.username || Object.keys(snapshot.errors).length) throw new Error("Список MR обновился не полностью");
  const username = snapshot.username.toLowerCase();
  const groups = projectRequests(snapshot).groups;
  const work = groups.flatMap(group => group.rows.map(mr => ({ mr, authored: group.id === "authored" })));
  const results = [];
  let index = 0, failed = false;
  const request = (endpoint, args) => gitlabRequest(exec, config.host, endpoint, args);
  await Promise.all(Array.from({ length: Math.min(3, work.length) }, async () => {
    while (!failed && current() && index < work.length) {
      const position = index++;
      const { mr, authored } = work[position];
      try {
        const snapshot = await details(mr, username, request, () => !failed && current());
        if (!snapshot) return;
        const reasons = attentionReasons({ ...snapshot, authored }, username);
        if (reasons.length) results[position] = { mr, reasons };
      } catch (error) { failed = true; throw error; }
    }
  }));
  return results.filter(Boolean);
}
