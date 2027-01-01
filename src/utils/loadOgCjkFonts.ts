import { readFile } from "node:fs/promises";
import type { Font } from "satori";

let fonts: Promise<Font[]> | undefined;

// Only the build reads these fonts. Keep both common and less frequent Han
// characters available without sending article titles to a font service.
export function loadOgCjkFonts(text: string): Promise<Font[]> {
  if (!/[\p{Script=Han}，。！？、：；「」《》]/u.test(text))
    return Promise.resolve([]);
  fonts ??= Promise.all(
    ["chinese-simplified", "extra"].flatMap(subset =>
      ([400, 700] as const).map(async weight => ({
        name: subset === "extra" ? "Noto Sans SC Extra" : "Noto Sans SC",
        data: await readFile(
          new URL(
            import.meta.resolve(
              `@fontsource/noto-sans-sc/files/noto-sans-sc-${subset}-${weight}-normal.woff2`
            )
          )
        ),
        weight,
        style: "normal" as const,
      }))
    )
  );
  return fonts;
}
