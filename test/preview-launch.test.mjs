import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLaunchIntent, previewDirectories } from "../desktop/preview-launch.mjs";

test("saved-data previews keep one private lock even on the first launch of a fresh profile", t => {
  const base = mkdtempSync(join(tmpdir(), "coc-preview-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const options = { appData: join(base, "roaming"), localAppData: join(base, "local"), useSavedProfile: true };
  const first = previewDirectories(options);
  assert.equal(first.localProfile, first.savedProfile);
  assert.notEqual(first.lockDirectory, first.savedProfile);
  assert.equal(first.dataDirectory, first.savedProfile);
  mkdirSync(first.savedProfile, { recursive: true });
  writeFileSync(join(first.savedProfile, "Local State"), "{}");
  const next = previewDirectories(options);
  assert.equal(next.lockDirectory, first.lockDirectory);
  assert.equal(next.localProfile, first.lockDirectory);
  assert.equal(next.dataDirectory, first.savedProfile);
  const installed = previewDirectories({ ...options, useSavedProfile: false });
  assert.equal(installed.lockDirectory, first.savedProfile);
  const isolated = join(base, "test-profile");
  const testLaunch = previewDirectories({ ...options, useSavedProfile: false, userDataOverride: isolated });
  assert.equal(testLaunch.dataDirectory, isolated);
  assert.equal(testLaunch.lockDirectory, isolated);
});

test("reopening the history launcher restores and navigates the loaded window, preserving early requests", () => {
  const url = "coc-app://local/";
  const intent = createLaunchIntent(false, url);
  const events = [];
  const frame = { url };
  const win = { isMinimized: () => true, restore: () => events.push("restore"), focus: () => events.push("focus"),
    webContents: { isDestroyed: () => false, mainFrame: frame, send: name => events.push(name) } };
  intent.activate(win, {});
  assert.deepEqual(events.splice(0), ["restore", "focus"]);
  assert.equal(intent.wantsHistory(), false);
  intent.activate(null, { openLegendHistory: true });
  assert.equal(intent.wantsHistory(), true);
  intent.activate(win, { openLegendHistory: true });
  assert.deepEqual(events.splice(0), ["coc:open-legend-history", "restore", "focus"]);
  frame.url = "about:blank";
  intent.activate(win, { openLegendHistory: true });
  assert.deepEqual(events.splice(0), ["restore", "focus"]);
});
