import assert from "node:assert/strict";
import test from "node:test";
import satori from "satori";
import { loadOgCjkFonts } from "../src/utils/loadOgCjkFonts.ts";

test("English titles skip the Chinese fonts", async () => {
  assert.deepEqual(await loadOgCjkFonts("Mr.X's Blog"), []);
});

test("share images can render Chinese glyphs offline in both weights", async t => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("Unexpected network request");
  });
  const fonts = await loadOgCjkFonts("年终总结");
  const render = (children, fontWeight) =>
    satori(
      { key: null, type: "div", props: { style: { fontWeight }, children } },
      { width: 200, height: 80, fonts }
    );
  const regular = await render("年", 400);
  assert.match(regular, /<path /);
  // Different glyph outlines rule out a repeated missing-character box.
  assert.notEqual(regular, await render("月", 400));
  assert.notEqual(regular, await render("年", 700));
});
