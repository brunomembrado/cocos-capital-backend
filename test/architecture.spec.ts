import { readFileSync, readdirSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { preProcessFile } from "typescript";

test.each(["domain", "application"])(
  "%s has no transport, framework or database dependency",
  (layer) => {
    const root = resolve("src");
    const directory = join(root, layer);
    for (const name of readdirSync(directory, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!name.endsWith(".ts")) continue;
      const file = join(directory, name);
      const { importedFiles } = preProcessFile(readFileSync(file, "utf8"));
      for (const { fileName } of importedFiles) {
        const target = fileName.startsWith(".")
          ? relative(root, resolve(file, "..", fileName)).split("/")[0]
          : fileName;
        const allowed =
          layer === "domain"
            ? ["domain", "zod", "decimal.js"]
            : [
                "domain",
                "application",
                "zod",
                "node:async_hooks",
                "node:crypto",
                "node:util",
              ];
        expect(allowed).toContain(target);
      }
    }
  },
);
