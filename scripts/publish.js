import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { applyPlan, MANIFEST, planSync } from "./sync.js";

const root = path.resolve(import.meta.dirname, "..");
const run = promisify(execFile);
const print = text => process.stdout.write(text + "\n");

async function git(...args) {
  const { stdout } = await run("git", ["--literal-pathspecs", ...args], {
    cwd: root,
  });
  return stdout.trimEnd();
}

async function checkBranch() {
  const dir = await git("rev-parse", "--absolute-git-dir");
  const operations = [
    "rebase-merge",
    "rebase-apply",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "sequencer",
  ];
  if (operations.some(file => existsSync(path.join(dir, file)))) {
    throw new Error("Git 操作尚未结束，请先查看 git status。");
  }
  if ((await git("branch", "--show-current")) !== "main") {
    throw new Error("请切换到 main 分支再发布。");
  }
  return git("rev-parse", "HEAD");
}

async function preflight() {
  const head = await checkBranch();
  if (await git("status", "--porcelain", "--untracked-files=all")) {
    throw new Error("工作区有未提交的改动，请先运行 git status 检查。");
  }
  const origin = await git("remote", "get-url", "origin");
  if (
    (await git("remote", "get-url", "--push", "--all", "origin")) !== origin
  ) {
    throw new Error(
      "origin 的推送地址与拉取地址不同，请先核对 git remote -v。"
    );
  }
  const remote = await git("ls-remote", "origin", "refs/heads/main");
  if (remote.split("\t")[0] !== head) {
    throw new Error(
      "本地 main 与 origin/main 不一致，请先执行 git fetch origin 和 git status 检查。"
    );
  }
  return head;
}

function preview(plan) {
  const files = new Map();
  const labels = { added: "新增", changed: "修改", deleted: "删除" };
  for (const [dir, changes, contents] of [
    [plan.postsDir, plan.postChanges, plan.posts],
    [plan.imagesDir, plan.imageChanges, plan.images],
  ]) {
    for (const [action, names] of Object.entries(changes)) {
      for (const name of names) {
        const file = path.relative(root, path.join(dir, name));
        files.set(file, contents.get(name));
        print(labels[action] + " " + JSON.stringify(file));
      }
    }
  }
  if (!plan.currentPosts.get(MANIFEST)?.equals(plan.nextManifest)) {
    const file = path.relative(root, path.join(plan.postsDir, MANIFEST));
    files.set(file, plan.nextManifest);
    print("更新同步清单 " + file);
  }
  return files;
}

async function confirm(deleting) {
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    process.stdout.write(
      deleting
        ? "含删除操作，输入 DELETE 确认同步并发布到 origin/main，回车取消："
        : "同步并发布到 origin/main？[y/N] "
    );
    for await (const line of input) {
      return deleting ? line.trim() === "DELETE" : /^y$/i.test(line.trim());
    }
    return false;
  } finally {
    input.close();
  }
}

async function build() {
  const child = spawn("npm", ["run", "build"], {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (code !== 0) {
    throw new Error(
      "构建失败，改动保留在本地，未提交。修复后运行 npm run blog:prepare，再按 README 手动发布。"
    );
  }
}

async function commit(head, files) {
  const changed = new Error(
    "构建期间文件或分支发生变化，已停止发布，请检查 git status。"
  );
  if ((await checkBranch()) !== head) throw changed;
  // Only publish the exact files and contents shown before the build.
  const status = await git(
    "status",
    "--porcelain",
    "-z",
    "--no-renames",
    "--untracked-files=all"
  );
  const entries = status.split("\0").filter(Boolean);
  if (entries.length !== files.size) throw changed;
  for (const entry of entries) {
    const file = entry.slice(3);
    if (!files.has(file)) throw changed;
    const expected = files.get(file);
    if (!expected) {
      if (!entry.startsWith(" D ")) throw changed;
    } else if (
      !["??", " M"].includes(entry.slice(0, 2)) ||
      !(await lstat(path.join(root, file))).isFile() ||
      !expected.equals(await readFile(path.join(root, file)))
    )
      throw changed;
  }
  const paths = [...files.keys()];
  await git("add", "-A", "--", ...paths);
  const tree = await git("write-tree");
  await git("commit", "--only", "-m", "docs: 更新博客文章", "--", ...paths);
  const sha = await checkBranch();
  if (
    (await git("rev-parse", sha + "^", sha + "^{tree}")) !==
    head + "\n" + tree
  )
    throw changed;
  return sha;
}

async function publish() {
  if (process.argv.length > 2)
    throw new Error("请直接运行 npm run blog:publish，无需参数。");
  const head = await preflight();
  print("正在检查 Obsidian 中所有标记为公开的笔记…");
  const plan = await planSync();
  const files = preview(plan);
  if (!files.size) return print("没有需要发布的改动。");
  if (
    !(await confirm(
      plan.postChanges.deleted.length || plan.imageChanges.deleted.length
    ))
  )
    return print("已取消，未写入文件。");
  if ((await checkBranch()) !== head || (await git("status", "--porcelain")))
    throw new Error("工作区已变化，请检查 git status 后重试。");
  await applyPlan(plan);
  await build();
  print("构建通过，正在提交并推送到 origin/main…");
  const sha = await commit(head, files);
  try {
    await git("push", "origin", sha + ":refs/heads/main");
  } catch {
    throw new Error(
      "推送失败，已保留本地提交 " +
        sha.slice(0, 7) +
        "。请核对 git status，解决网络或权限问题后用 git push origin main 重试。"
    );
  }
  print(
    "已推送 " +
      sha.slice(0, 7) +
      " 到 origin/main。Cloudflare Pages 部署完成后，请访问 https://www.mrxyx.cn/"
  );
}

publish().catch(error => {
  const message = error.cmd
    ? "Git 命令执行失败，请检查 git status 与 origin 连接。"
    : error.message.split("\n")[0];
  process.stderr.write("发布停止：" + message + "\n");
  if (["EPERM", "EACCES"].includes(error.cause?.code ?? error.code))
    process.stderr.write("请检查终端能否访问上面的文件或目录。\n");
  process.exitCode = 1;
});
