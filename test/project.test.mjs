import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { activeProject, AGENT_CHOICES, launchAgent } from "../mods/codrive-project/project.js";

const [codex, claude, opencode] = AGENT_CHOICES;
const target = { id: "box/project", name: "Project", machine: "box", folder: "/work/мой проект/[test]/src" };
const activeSpace = { ...target, active: true, folder: "/fallback", tabs: [{ id: "active", active: true }, { id: "background" }] };
const pane = (tab, cwd, focused = false) => ({ tab, terminal: "terminal", cwd, focused });

function mockHerdr(overrides = {}) {
  const calls = [];
  const api = {
    project: () => target,
    knownAgents: async options => {
      calls.push(["knownAgents", options]);
      return [
        { key: "codex", run: ["codex", "--no-daemon"], installed: true },
        { key: "claude", run: ["claude"], installed: false },
        { key: "opencode", run: ["opencode"], installed: true },
      ];
    },
    exec: async (command, args, options) => {
      calls.push(["exec", command, args, options]);
      return { code: 0, stdout: "/work/мой проект/[test]\n" };
    },
    run: (...args) => calls.push(args),
    ...overrides,
  };
  return { api, calls };
}

const tabCalls = calls => calls.filter(([command]) => command === "tab.new");

test("activeProject selects the focused terminal in the active tab of the active space", () => {
  const spaces = [{ active: false, tabs: [{ id: "elsewhere" }] }, activeSpace];
  const panes = [pane("elsewhere", "/wrong-space", true), pane("background", "/wrong-tab", true),
    pane("active", "/unfocused"), pane("active", target.folder, true)];
  assert.deepEqual(activeProject(spaces, panes), target);
});

test("activeProject falls back within the active space when the focused pane has no cwd", () => {
  const modPane = { tab: "active", terminal: null, focused: true };
  const otherSpace = pane("elsewhere", "/wrong-space", true);
  const background = pane("background", "/other-tab-in-this-space");
  const active = pane("active", target.folder);
  assert.deepEqual(activeProject([activeSpace], [modPane, background, active]), target);
  assert.equal(activeProject([activeSpace], [modPane, otherSpace, background]).folder, background.cwd);
  assert.equal(activeProject([activeSpace], [otherSpace, modPane]).folder, activeSpace.folder);
  assert.equal(activeProject([], [otherSpace]), null);
});

test("launchAgent sends a named tab, worktree folder and Codex argv to the active space", async () => {
  const { api, calls } = mockHerdr();
  await launchAgent(codex, api);
  assert.deepEqual(calls, [
    ["knownAgents", { on: "box" }],
    ["exec", "git", ["rev-parse", "--show-toplevel"], { cwd: target.folder, on: "box", timeout: 5000 }],
    ["tab.new", { name: "Codex CLI", space: target.id, folder: "/work/мой проект/[test]", argv: ["codex", "--no-daemon"] }],
  ]);
});

test("launchAgent preserves the project path and separate OpenCode arguments outside Git", async () => {
  const path = "/work/Not a repo & friends ";
  const argv = ["/opt/Some Bin/opencode", "--standalone"];
  const { api, calls } = mockHerdr({
    project: () => ({ ...target, machine: null, folder: path }),
    knownAgents: async () => [{ key: "opencode", installed: true, run: argv }],
    exec: async () => ({ code: 128, stdout: "", stderr: "not a git repository" }),
  });
  await launchAgent(opencode, api);
  assert.deepEqual(tabCalls(calls), [["tab.new", { name: "OpenCode", space: target.id, folder: path, argv }]]);
});

test("launchAgent only opens a Claude Code tab when the CLI is installed", async () => {
  const missing = mockHerdr();
  await assert.rejects(launchAgent(claude, missing.api), /Could not find claude on box.*PATH/);
  assert.deepEqual(missing.calls, [["knownAgents", { on: "box" }]]);

  const installed = mockHerdr({ knownAgents: async () => [{ key: "claude", installed: true, run: ["claude"] }] });
  await launchAgent(claude, installed.api);
  assert.deepEqual(tabCalls(installed.calls), [["tab.new", { name: "Claude Code", space: target.id, folder: "/work/мой проект/[test]", argv: ["claude"] }]]);
});

test("launchAgent reports missing projects, unavailable checks and missing launch configuration", async () => {
  for (const project of [() => null, () => ({ ...target, folder: "" })]) {
    const { api, calls } = mockHerdr({ project });
    await assert.rejects(launchAgent(codex, api), /Open a project folder/);
    assert.deepEqual(calls, []);
  }
  const unconfigured = mockHerdr({ knownAgents: async () => [] });
  await assert.rejects(launchAgent(codex, unconfigured.api), /no launch command.*programs\.json/);
  assert.deepEqual(unconfigured.calls, []);

  const offline = mockHerdr({ knownAgents: async () => { throw new Error("unreachable"); } });
  await assert.rejects(launchAgent(codex, offline.api), /Could not check CLI availability on box: unreachable/);
  assert.deepEqual(offline.calls, []);
});

test("launchAgent does not start a tab if the project directory cannot be inspected", async () => {
  const { api, calls } = mockHerdr({ exec: async () => { throw new Error("folder no longer exists"); } });
  await assert.rejects(launchAgent(codex, api), /Could not inspect.*Git on box: folder no longer exists/);
  assert.deepEqual(tabCalls(calls), []);
});

test("launchAgent stops when the active space or live folder changed during preflight", async () => {
  for (const current of [null, { ...target, id: "box/other" }, { ...target, folder: "/elsewhere" }]) {
    let project = target;
    const { api, calls } = mockHerdr({
      project: () => project,
      exec: async () => {
        project = current;
        return { code: 0, stdout: `${target.folder}\n` };
      },
    });
    await assert.rejects(launchAgent(codex, api), /active project or folder changed/);
    assert.deepEqual(tabCalls(calls), []);
  }
});

test("launchAgent resolves a real linked worktree, not its main checkout", async t => {
  const tmp = mkdtempSync(join(tmpdir(), "codrive-git-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const root = realpathSync(tmp);
  const main = join(root, "main checkout");
  const worktree = join(root, "ветка & worktree");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(root, "empty.gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  const git = (args, cwd) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  git(["init", "-q", main], root);
  git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "initial"], main);
  git(["worktree", "add", "-qb", "topic", worktree], main);
  const cwd = join(worktree, "subdirectory");
  mkdirSync(cwd);

  const { api, calls } = mockHerdr({
    project: () => ({ ...target, folder: cwd, machine: null }),
    exec: async (command, args, options) => {
      assert.equal(command, "git");
      return { code: 0, stdout: git(args, options.cwd) };
    },
  });
  await launchAgent(codex, api);
  assert.equal(tabCalls(calls)[0][1].folder, worktree);
});
