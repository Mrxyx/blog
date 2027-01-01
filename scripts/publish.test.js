import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import fs from "fs-extra";

const post = "src/content/posts/日记 [1].md";
const image = "src/assets/images/photo 1.png";
const manifest = "src/content/posts/.obsidian-sync.json";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "blog-publish-"));
  t.after(() => fs.remove(root));
  const cwd = path.join(root, "blog");
  const vault = path.join(root, "vault");
  for (const dir of ["Notes", "Daily", "Inbox", "Assets"]) {
    await fs.ensureDir(path.join(vault, dir));
  }
  const note = path.join(vault, "Daily", path.basename(post));
  await fs.writeFile(
    note,
    "---\nisPublished: true\ndate: 2026-01-01\n---\n![[photo 1.png]]"
  );
  await fs.writeFile(path.join(vault, "Notes/private.md"), "private");
  await fs.writeFile(path.join(vault, "Assets/photo 1.png"), "picture");

  await fs.ensureDir(path.join(cwd, "scripts"));
  for (const file of ["sync.js", "publish.js"]) {
    await fs.copyFile(
      path.join(import.meta.dirname, file),
      path.join(cwd, "scripts", file)
    );
  }
  await fs.symlink(
    path.resolve(import.meta.dirname, "../node_modules"),
    path.join(root, "node_modules"),
    "dir"
  );
  await fs.writeJson(path.join(cwd, "package.json"), {
    type: "module",
    scripts: { build: "node ../build.cjs" },
  });
  const build = path.join(root, "build.cjs");
  const built = path.join(root, "built");
  await fs.writeFile(
    build,
    "require('node:fs').appendFileSync('../built', 'x')"
  );

  // Keep all Git configuration, commits and transport inside the fixture.
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    OBSIDIAN_ROOT: vault,
    npm_config_offline: "true",
  };
  const options = { cwd, env, encoding: "utf8", stdio: "pipe" };
  const git = (...args) => execFileSync("git", args, options).trim();
  const remote = () => git("--git-dir=../origin.git", "rev-parse", "main");
  git("init", "-q", "-b", "main");
  git("init", "-q", "--bare", "-b", "main", "../origin.git");
  git("config", "user.email", "test@example.org");
  git("config", "user.name", "Test");
  git("add", ".");
  git("commit", "-qm", "Initial blog");
  git("remote", "add", "origin", "../origin.git");
  git("push", "-qu", "origin", "main");
  const initial = remote();
  function publish(input, expected = 0) {
    const result = spawnSync(process.execPath, ["scripts/publish.js"], {
      ...options,
      input,
      timeout: 20000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stdout + result.stderr);
  }
  return { cwd, git, remote, initial, publish, note, build, built };
}

test("publishes only confirmed files, skips unchanged content and protects deletions", async t => {
  const { git, remote, initial, publish, note, built } = await fixture(t);
  publish("\n");
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(remote(), initial);
  assert.equal(await fs.pathExists(built), false);

  publish("y\n");
  const published = remote();
  assert.notEqual(published, initial);
  assert.equal(git("rev-parse", "HEAD"), published);
  assert.deepEqual(
    git("diff", "--name-only", "-z", initial, published).split("\0"),
    [image, manifest, post, ""]
  );
  assert.equal(git("show", published + ":" + image), "picture");
  publish("y\n");
  assert.equal(remote(), published);
  assert.equal(await fs.readFile(built, "utf8"), "x");

  await fs.remove(note);
  publish("y\n");
  assert.equal(remote(), published);
  assert.equal(git("status", "--porcelain"), "");
  publish("DELETE\n");
  assert.equal(git("ls-tree", "-r", "--name-only", remote(), "src"), manifest);
});

test("does not publish from another branch, a dirty index or a main ahead of origin", async t => {
  const { git, cwd, publish, remote, initial, built } = await fixture(t);
  git("switch", "-qc", "topic");
  publish("y\n", 1);
  git("switch", "-q", "main");
  await fs.writeFile(path.join(cwd, "personal.txt"), "unrelated change");
  git("add", "personal.txt");
  publish("y\n", 1);
  assert.equal(git("diff", "--cached", "--name-only"), "personal.txt");
  git("commit", "-qm", "Local only");
  publish("y\n", 1);
  assert.equal(remote(), initial);
  assert.equal(await fs.pathExists(built), false);
  assert.equal(git("status", "--porcelain"), "");
});

for (const [failure, script] of [
  ["a failed build", "process.exit(1)"],
  [
    "an edit during the build",
    `require('node:fs').appendFileSync('${post}', 'unreviewed')`,
  ],
]) {
  test(`${failure} leaves the index and commits intact`, async t => {
    const { git, publish, remote, initial, build } = await fixture(t);
    await fs.writeFile(build, script);
    publish("y\n", 1);
    assert.equal(git("diff", "--cached", "--name-only"), "");
    assert.equal(git("rev-parse", "HEAD"), initial);
    assert.equal(remote(), initial);
  });
}

test("a rejected push leaves a single local commit ready to retry", async t => {
  const { git, publish, remote, initial } = await fixture(t);
  git(
    "--git-dir=../origin.git",
    "config",
    "receive.hideRefs",
    "refs/heads/main"
  );
  publish("y\n", 1);
  assert.equal(remote(), initial);
  assert.equal(git("rev-parse", "HEAD^"), initial);
  assert.equal(git("status", "--porcelain"), "");
});
