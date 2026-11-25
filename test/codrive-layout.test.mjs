import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];

test("codrive layout mounts its sidebar and switches between work, tasks and merge requests", () => {
  const layout = json("../layouts/codrive.json");
  const nodes = flatten(layout);
  assert.equal(new Set(nodes.map(node => node.id)).size, nodes.length, "layout IDs must be unique");
  const sidebar = nodes.find(node => node.id === "sidebar");
  assert.deepEqual(sidebar.content, { mod: "codrive-project", props: { view: "sidebar" } });
  const page = nodes.find(node => node.id === "codrive-page");
  assert.equal(page.type, "stack");
  assert.equal(page.active, "work");
  for (const id of ["tasks", "gitlab"]) {
    assert.deepEqual(page.children.find(node => node.id === id).content, { mod: "codrive-project", props: { view: id } });
  }
  assert.equal(json("../mods/codrive-project/mod.json").place, "none", "the mod must not dock into other layouts");
});

test("codrive layout preserves the IDs Herdr tabs use to show the Files and Changes panels", () => {
  const nodes = flatten(json("../layouts/codrive.json"));
  assert.equal(nodes.find(node => node.id === "tabs").content.mod, "tabs");
  assert.equal(nodes.find(node => node.id === "main").content.tab, "active");
  const panel = nodes.find(node => node.id === "panel");
  assert.equal(panel.hidden, true);
  const stack = panel.children.find(node => node.id === "panel-body");
  assert.equal(stack.type, "stack");
  assert.ok(stack.children.some(node => node.id === stack.active));
  for (const id of ["files", "changes"]) assert.equal(stack.children.find(node => node.id === id).content.mod, id);
});
