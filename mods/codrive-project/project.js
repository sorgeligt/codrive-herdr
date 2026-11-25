export const AGENT_CHOICES = [
  { key: "codex", name: "Codex CLI" },
  { key: "claude", name: "Claude Code" },
  { key: "opencode", name: "OpenCode" },
];

export function activeProject(spaces, panes) {
  const space = spaces.find(s => s.active);
  if (!space) return null;

  const tabs = new Set(space.tabs.map(tab => tab.id));
  const terminals = panes.filter(p => tabs.has(p.tab) && p.terminal && p.cwd);
  const activeTab = space.tabs.find(tab => tab.active)?.id;
  const current = terminals.filter(p => p.tab === activeTab);
  const folder = (current.find(p => p.focused) ?? current[0] ?? terminals[0])?.cwd || space.folder;
  return { id: space.id, name: space.name, machine: space.machine, folder };
}

export async function launchAgent(choice, { project, knownAgents, exec, run }) {
  const target = project();
  if (!target?.folder) throw new Error("Open a project folder or select a space with a terminal first.");

  const where = target.machine ?? "this computer";
  let agents;
  try {
    agents = await knownAgents({ on: target.machine });
  } catch (error) {
    throw new Error(`Could not check CLI availability on ${where}: ${error?.message ?? error}`);
  }
  const agent = agents.find(a => a.key === choice.key);
  if (!agent) throw new Error(`Herdr has no launch command for ${choice.name}. Check programs.json.`);
  if (!agent.installed) {
    throw new Error(`Could not find ${agent.run[0]} on ${where}. Install ${choice.name} or check the PATH used by Herdr terminals.`);
  }

  // Use this checkout's root, not Git's common directory shared by its worktrees.
  let git;
  try {
    git = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: target.folder, on: target.machine, timeout: 5000 });
  } catch (error) {
    throw new Error(`Could not inspect ${target.folder} with Git on ${where}: ${error?.message ?? error}`);
  }
  const folder = (git.code === 0 && git.stdout.replace(/\r?\n$/, "")) || target.folder;
  const current = project();
  if (current?.id !== target.id || current.machine !== target.machine || current.folder !== target.folder) {
    throw new Error("The active project or folder changed. Click again to launch in the current project.");
  }
  run("tab.new", { name: choice.name, space: target.id, folder, argv: agent.run });
}
