// UI language follows Obsidian: zh / zh-TW show Chinese, everything else English.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "ripple-i18n-"));

async function load(language) {
  const stub = path.join(outDir, `obsidian-${language}.mjs`);
  writeFileSync(stub, `export const getLanguage = () => ${JSON.stringify(language)};\nexport const requestUrl = undefined;\n`);
  const bundle = async (name) => {
    const outfile = path.join(outDir, `${name}-${language}.mjs`);
    await esbuild.build({
      entryPoints: [path.join(root, `src/${name}.ts`)],
      bundle: true,
      format: "esm",
      platform: "node",
      outfile,
      logLevel: "error",
      alias: { obsidian: stub },
    });
    return import(pathToFileURL(outfile).href);
  };
  return { i18n: await bundle("i18n"), license: await bundle("license") };
}

test("English Obsidian shows English text", async () => {
  const { i18n, license } = await load("en");
  assert.equal(i18n.t("背景", "Background"), "Background");
  assert.equal((await license.verifyLicenseCode("", "crisp-ripple")).reason, "License key is empty");
});

test("zh and zh-TW keep Chinese", async () => {
  for (const language of ["zh", "zh-TW"]) {
    const { i18n, license } = await load(language);
    assert.equal(i18n.t("背景", "Background"), "背景");
    assert.equal((await license.verifyLicenseCode("", "crisp-ripple")).reason, "授权码为空");
  }
});

test("other languages such as ja fall back to English", async () => {
  const { i18n } = await load("ja");
  assert.equal(i18n.t("背景", "Background"), "Background");
});
