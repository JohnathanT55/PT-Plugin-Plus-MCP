import { build } from "esbuild";
import { parse, compileScript } from "@vue/compiler-sfc";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
process.chdir(root);
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const out = join(root, "dist", "windows-x64");
if (process.platform !== "win32" || process.arch !== "x64") throw Error("Use Windows x64 and an official Node.js x64 distribution.");
// Windows may allow deletion of earlier assets before rm reaches a locked
// executable. Probe all packaged executables first, without truncating them.
for (const file of ["PTPP-MCP.exe", "runtime/node.exe", "app/protect.exe"]) {
  try {
    closeSync(openSync(join(out, file), "r+"));
  } catch (error) {
    if (error.code !== "ENOENT")
      throw new Error("Desktop output in use or read-only (" + file +
        "). Exit the tray and its stdio clients before rebuilding. Output was not removed.");
  }
}
const win = { stdio: "inherit", windowsHide: true };
const vswhere = join(process.env["ProgramFiles(x86)"], "Microsoft Visual Studio/Installer/vswhere.exe");
const vc = execFileSync(vswhere, ["-products", "*", "-latest", "-requires",
  "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath", "-utf8"],
  { windowsHide: true, encoding: "utf8" }).trim();
if (!vc) throw Error("Install Visual Studio C++ x64 build tools and the Windows SDK.");
// Output is recreated from a fixed allowlist. Never include local settings or logs.
rmSync(out, { recursive: true, force: true });
for (const name of ["runtime", "app", "web"]) mkdirSync(join(out, name), { recursive: true });
copyFileSync(process.execPath, join(out, "runtime/node.exe"));
copyFileSync(join(dirname(process.execPath), "LICENSE"), join(out, "runtime/LICENSE.txt"));
copyFileSync("LICENSE", join(out, "LICENSE.txt"));
copyFileSync("README.md", join(out, "README.md"));
copyFileSync("desktop/windows/Tray.ico", join(out, "web/favicon.ico"));
writeFileSync(join(out, "app/package.json"), JSON.stringify({ type: "module", version: pkg.version }));
execFileSync(process.env.ComSpec, ["/d", "/c", "desktop\\windows\\build.cmd"], {
  ...win, env: { ...process.env, PTPP_VCVARS: join(vc, "VC/Auxiliary/Build/vcvars64.bat") },
});

const server = await build({
  entryPoints: ["src/desktop.ts", "src/connect.ts", "src/main.ts"], outdir: join(out, "app"),
  bundle: true, platform: "node", target: "node22", format: "esm", splitting: true, metafile: true,
  define: { "process.env.PTPP_DESKTOP_VERSION": JSON.stringify(pkg.version) },
  banner: { js: 'import {createRequire as __makeRequire} from "node:module";const require=__makeRequire(import.meta.url);' },
});
const web = await build({
  entryPoints: ["ui/app.js"], outdir: join(out, "web"), bundle: true,
  platform: "browser", target: "chrome110", format: "esm", minify: true, metafile: true,
  define: {
    "process.env.NODE_ENV": '"production"', __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false", __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
  plugins: [{
    name: "vue",
    setup(ctx) {
      ctx.onLoad({ filter: /\.vue$/ }, ({ path }) => {
        const { descriptor, errors } = parse(readFileSync(path, "utf8"), { filename: basename(path) });
        if (errors.length) throw errors[0];
        const compiled = compileScript(descriptor, { id: basename(path), inlineTemplate: true });
        return { contents: compiled.content, loader: "js" };
      });
    },
  }],
});
copyFileSync("ui/index.html", join(out, "web/index.html"));

// Include notices for actual bundled libraries, not the build toolchain.
const notices = new Map();
for (const input of [...Object.keys(server.metafile.inputs), ...Object.keys(web.metafile.inputs)]) {
  if (!input.includes("node_modules/")) continue;
  let dir = dirname(resolve(input));
  while (dir !== dirname(dir) && dir !== root) {
    if (existsSync(join(dir, "package.json"))) {
      const meta = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      if (meta.name && meta.version) {
        const files = readdirSync(dir).filter(file => /^(license|licence|notice)(\.\w+)?$/i.test(file));
        const id = meta.name + "@" + meta.version;
        notices.set(id, [id, meta.license, ...files.map(file => readFileSync(join(dir, file), "utf8"))].join("\n"));
        break;
      }
    }
    dir = dirname(dir);
  }
}
writeFileSync(join(out, "THIRD-PARTY.txt"), [...notices.values()].join("\n\n"));
console.log("Windows x64 build", pkg.version, "Node", process.version, "in", out);
if (process.argv.includes("--zip")) {
  const name = "PT-Plugin-Plus-MCP-v" + pkg.version + "-windows-x64.zip";
  const zip = resolve("dist", name);
  rmSync(zip, { force: true });
  execFileSync(join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"), [
    "-NoProfile", "-NonInteractive", "-Command",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem\n[IO.Compression.ZipFile]::CreateFromDirectory($env:PTPP_OUT, $env:PTPP_ZIP)",
  ], { ...win, env: { ...process.env, PTPP_OUT: out, PTPP_ZIP: zip } });
  const sum = createHash("sha256").update(readFileSync(zip)).digest("hex");
  writeFileSync(zip + ".sha256", sum + "  " + name + "\n");
  console.log(name, sum);
}
