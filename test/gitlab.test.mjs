import assert from "node:assert/strict";
import test from "node:test";
import { attentionReasons, loadAttention } from "../mods/codrive-project/attention.js";
import { displayRepository, emptySnapshot, externalURL, gitlabConfig, groupByRepository, loadGitlab, mergeReadiness, projectRequests, reviewState } from "../mods/codrive-project/gitlab.js";

const config = { host: "gitlab.example.test", group: "org/team" };
const mr = (id, attributes = {}) => ({
  id, iid: id + 90, title: `Code ${id}`, references: { full: `org/team/repo!${id + 90}` },
  web_url: `https://${config.host}/org/team/repo/-/merge_requests/${id + 90}`,
  updated_at: "2026-11-25T12:00:00Z", author: { username: "alice", name: "Alice" },
  source_branch: "feature/APP-123-test", user_notes_count: id, ...attributes,
});
const json = value => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const runGraph = node => json({ data: { item0: { mergeRequest: node } } });
const reviewer = (username, reviewState) => ({ username, mergeRequestInteraction: { reviewState } });

test("GitLab target and outgoing links reject protocols, credentials and a different GitLab host", () => {
  assert.deepEqual(gitlabConfig(" GitLab.Example.Test ", "/org/team/"), config);
  for (const [host, group] of [["https://gitlab.example.test", "org"], [config.host, "org/../elsewhere"]]) {
    assert.throws(() => gitlabConfig(host, group));
  }
  for (const url of ["x-apple.systempreferences:test", "https://gitlab.example.test@other.test", "https://gitlab.example.test\\@other.test", "https://evil.test/a"]) {
    assert.equal(externalURL(url, config.host), null);
  }
  assert.equal(externalURL(mr(1).web_url, config.host), mr(1).web_url);
});

test("MR loader uses paginated GitLab reads, deduplicates both buckets and does not send scope to other hosts", async () => {
  const calls = [];
  const states = [];
  await loadGitlab(config, async (command, argv, options) => {
    assert.equal(command, "glab");
    assert.deepEqual(argv.slice(0, 3), ["api", "--hostname", config.host]);
    assert.equal(options.on, null);
    const endpoint = argv[3];
    calls.push(argv);
    if (endpoint === "user") return json({ id: 123, username: "Alice" });
    if (endpoint === "graphql") return runGraph(argv[5].includes("mergeabilityChecks")
      ? { headPipeline: { status: "SUCCESS" }, mergeabilityChecks: [] }
      : { approved: true, reviewers: { nodes: [reviewer("bob", "APPROVED")] } });
    assert.ok(endpoint.startsWith("groups/org%2Fteam/merge_requests?scope=all&state=opened&per_page=50"));
    assert.ok(argv.includes("--paginate"));
    return endpoint.includes("author_id=123") ? json([mr(1)]) : json([
      mr(1), mr(2, { author: { username: "other", name: "Другой" }, title: "Ёлка" }), mr(3),
    ]);
  }, emptySnapshot(), state => states.push(state));
  assert.equal(states.length, 2);
  const [initial, finished] = states;
  assert.equal(initial.authored[0].approvals, undefined);
  assert.equal(finished.authored[0].approvals.approved, true);
  assert.equal(finished.authored[0].checks.headPipeline.status, "SUCCESS");
  assert.ok(calls.some(argv => argv[3].includes("reviewer_username=Alice")));
  const projection = projectRequests(finished, { search: "елка" });
  assert.deepEqual(projection.counts, { all: 2, authored: 1, review: 1 });
  assert.deepEqual(projection.groups.map(group => group.rows.map(row => row.id)), [[], [2]]);
  assert.equal(projectRequests(finished, { scope: "authored", search: " app-123 " }).groups[0].rows[0].id, 1);
});

test("failed section retains its previous results; sorting keeps missing dates last in either direction", async () => {
  const previous = { authored: [], review: [{ id: 8, title: "old", username: "eve", path: "org/team/repo", updated: NaN }], username: "alice" };
  let state;
  await loadGitlab(config, async (_, argv) => {
    if (argv[3] === "user") return json({ id: 123, username: "alice" });
    if (argv[3] === "graphql") return { code: 1, stderr: "" };
    if (argv[3].includes("reviewer_username")) return { code: 1, stderr: "API error: HTTP 403" };
    return json([mr(1), mr(2, { updated_at: "" }), mr(3, { updated_at: "2026-11-23T12:00:00Z" })]);
  }, previous, result => { state = result; });
  assert.deepEqual(state.review.map(row => row.id), [8]);
  assert.match(state.errors.review, /Нет доступа/);
  assert.deepEqual(projectRequests(state).groups[0].rows.map(row => row.id), [1, 3, 2]);
  assert.deepEqual(projectRequests(state, { sort: "oldest" }).groups[0].rows.map(row => row.id), [3, 1, 2]);
  assert.deepEqual(projectRequests(state, { sort: "comments", repository: "org/team/repo" }).groups[0].rows.map(row => row.id), [3, 2, 1]);
  assert.equal(state.authored[0].checks, undefined);
});

test("a canceled or superseded load does not publish results", async () => {
  let published = false;
  await loadGitlab(config, async () => json({ id: 123, username: "alice" }), emptySnapshot(), () => { published = true; }, () => false);
  assert.equal(published, false);
});

test("each MR section groups by repository after filtering and keeps the selected order", () => {
  const android = "rw/mobile/autoru-android", bazel = "rw/bazel-monorepo";
  const row = (id, path, updated, title = "Fix") => ({
    id, path, updated, title, username: "alice", author: "Alice", branch: "", reference: `!${id}`, comments: 0,
  });
  const snapshot = {
    authored: [row(1, android, 1), row(2, bazel, 5), row(3, android, 4)],
    review: [row(4, android, 3), row(5, bazel, 2)], username: "me",
  };
  const ids = result => result.groups.map(group => groupByRepository(group.rows)
    .map(repo => [displayRepository(repo.path, "rw"), repo.rows.map(row => row.id)]));
  assert.deepEqual(ids(projectRequests(snapshot)), [
    [["bazel-monorepo", [2]], ["mobile/autoru-android", [3, 1]]],
    [["mobile/autoru-android", [4]], ["bazel-monorepo", [5]]],
  ]);
  assert.deepEqual(ids(projectRequests(snapshot, { search: "fix", scope: "authored", repository: android, sort: "oldest" })), [
    [["mobile/autoru-android", [1, 3]]],
  ]);
});

test("review status is per reviewer in the review section; merge readiness deduplicates checks", () => {
  const approvals = { approved: true, reviewers: { nodes: [reviewer("myself", "REVIEWED"), reviewer("other", "REQUESTED_CHANGES")] } };
  const row = {
    approvals, conflicts: true, status: "conflict",
    checks: {
      headPipeline: { status: "FAILED" },
      mergeabilityChecks: [{ identifier: "CONFLICT", status: "FAILED" }, { identifier: "CI_MUST_PASS", status: "FAILED" }],
      discussions: { nodes: [{ resolvable: true, resolved: false }] },
    },
  };
  assert.equal(reviewState(row, "authored")[0], "Правки");
  assert.equal(reviewState(row, "review", "MySelf")[0], "Ревью идёт");
  assert.equal(reviewState({ ...row, draft: true }, "review", "myself")[0], "Draft");
  assert.deepEqual(mergeReadiness(row), {
    label: "Есть проблемы 4", tone: "danger", problems: ["Конфликты", "Запрошены правки", "Есть обсуждения", "CI упал"],
  });
  assert.equal(mergeReadiness({}).label, "Нет данных");
});

const note = (id, user, changes = {}) => ({
  id: `gid://gitlab/Note/${id}`, author: { username: user, bot: false },
  createdAt: "2026-11-25T12:00:00Z", body: "", ...changes,
});

test("attention reflects unresolved human discussions and ignores approvals, reactions, bots and resolved threads as in Codrive", () => {
  const discussion = { id: "thread", resolvable: true, resolved: false };
  const author = note(10, "me", { discussion });
  const reply = note(12, "reviewer", { discussion, body: "hey @Me," });
  const bot = note(13, "bot", { discussion, author: { username: "bot", bot: true } });
  const review = (notes, approvedByMe = false) => attentionReasons({ notes, authored: false, approvedByMe }, "me");
  assert.deepEqual(review([]), ["Ждёт вашего ревью"]);
  assert.deepEqual(review([], true), []);
  assert.deepEqual(review([reply, author, bot]), ["Вас упомянули", "Ответ в обсуждении"]);
  assert.deepEqual(review([author, { ...reply, reactedByMe: true }]), []);
  assert.deepEqual(review([author, { ...reply, discussion: { ...discussion, resolved: true } }]), []);
  assert.deepEqual(review([author, { ...reply, body: "u/@me and @me.suffix" }]), ["Ответ в обсуждении"]);
  assert.deepEqual(attentionReasons({ notes: [reply], authored: true, approvedByMe: false }, "me"),
    ["Вас упомянули", "Нерешённое обсуждение"]);
});

test("attention traverses note pages and uses the last human note's paginated reactions", async () => {
  const row = { id: 1, iid: 2, path: "org/team/repo", title: "Fixture", author: "Alice", username: "me" };
  const snapshot = { ...emptySnapshot(), authored: [row], username: "me" };
  const discussion = { id: "thread", resolvable: true, resolved: false };
  let reactionChecked = false;
  const actual = await loadAttention(config, snapshot, async (_, argv) => {
    if (argv[3] === "graphql") {
      const second = argv.includes("afterNotes=second");
      return json({ data: { project: { mergeRequest: {
        notes: {
          nodes: [second ? note(3, "other", { discussion }) : note(2, "me", { discussion })],
          pageInfo: { hasNextPage: !second, endCursor: second ? null : "second" },
        },
        approvedBy: { nodes: [], pageInfo: { hasNextPage: false } },
      } } } });
    }
    assert.equal(argv[3], "projects/org%2Fteam%2Frepo/merge_requests/2/notes/3/award_emoji?per_page=100");
    assert.ok(argv.includes("--paginate"));
    reactionChecked = true;
    return json([{ user: { username: "ME" } }]);
  });
  assert.equal(reactionChecked, true);
  assert.deepEqual(actual, []);
});
