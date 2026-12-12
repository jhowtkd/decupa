import { execFileSync, execSync } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

async function fixture(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const realRoot = await realpath(root);
  const create = async (path: string, content = "") => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  return { root, realRoot, create };
}

it("não altera motor existente incompatível", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup space "));
  const engine = join(root, "work/video-agent-kit-plugin");
  await mkdir(engine, { recursive: true });
  execFileSync("git", ["init", engine]);
  await writeFile(join(engine, "user.txt"), "preservar");
  const { installEngine, installEngineOrKeep } = await import("./setup.mjs");
  await expect(installEngine(root)).rejects.toThrow(/motor existente/);
  await expect(installEngineOrKeep(root)).rejects.toThrow(/não é clone válido/);
  expect(await readFile(join(engine, "user.txt"), "utf8")).toBe("preservar");
});

it("instala uma vez, repete e preserva alteração posterior", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-repeat-"));
  const remote = join(root, "remote");
  await mkdir(remote);
  const git = (args: string[]) => execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" });
  git(["init"]); git(["config", "user.email", "test@example.test"]); git(["config", "user.name", "Test"]);
  await writeFile(join(remote, "lexicon.txt"), "before\n");
  git(["add", "lexicon.txt"]); git(["commit", "-m", "fixture"]);
  const pin = git(["rev-parse", "HEAD"]).trim();
  await writeFile(join(remote, "lexicon.txt"), "after\n");
  const patch = git(["diff"]);
  git(["restore", "lexicon.txt"]);
  await mkdir(join(root, "scripts/engine"), { recursive: true });
  await writeFile(join(root, "scripts/engine/local-engine.patch"), patch);
  const { installEngine } = await import("./setup.mjs");
  await installEngine(root, { pin, remote });
  await installEngine(root, { pin, remote });
  const file = join(root, "work/video-agent-kit-plugin/lexicon.txt");
  expect((await readFile(file, "utf8")).replace(/\r\n/g, "\n")).toBe("after\n");
  await writeFile(file, "my edit\n");
  await expect(installEngine(root, { pin, remote })).rejects.toThrow(/modificado/);
  expect(await readFile(file, "utf8")).toBe("my edit\n");
  const { installEngineOrKeep } = await import("./setup.mjs");
  await expect(installEngineOrKeep(root, { pin, remote })).resolves.toBe("kept");
  expect(await readFile(file, "utf8")).toBe("my edit\n");
});

it("atualiza o bundle real sem remoto, repete e preserva WIP", async () => {
  const root = await mkdtemp(join(tmpdir(), "Decupa Bundle "));
  await cp(join(process.cwd(), "scripts/engine"), join(root, "scripts/engine"), { recursive: true });
  const { installEngine } = await import("./setup.mjs");
  const audioPatch = join(root, "scripts/engine/first-audio.patch");
  const audio = await readFile(audioPatch);
  await unlink(audioPatch);
  await installEngine(root);
  await writeFile(audioPatch, audio);
  await installEngine(root);
  await installEngine(root);
  const engine = join(root, "work/video-agent-kit-plugin");
  const diff = execFileSync("git", ["-C", engine, "diff", "--binary", "HEAD", "--", ".", ":(exclude)mcp/ve_tools/subtitle.py"]);
  expect(diff).toEqual(await readFile(join(root, "scripts/engine/local-engine.patch")));
  expect(await readFile(join(engine, "mcp/ve_tools/subtitle.py"), "utf8")).toContain("DECUPA_CONDENSE_FIRST_AUDIO");
  expect(await readFile(join(engine, "LICENSE"), "utf8")).toContain("MIT License");
  const file = join(engine, "mcp/ve_tools/render.py");
  await writeFile(file, "# alteração do usuário\n");
  await expect(installEngine(root)).rejects.toThrow(/modificado/);
  expect(await readFile(file, "utf8")).toBe("# alteração do usuário\n");
});

it("o bundle real traz drop_filler_spans e o aviso aparece só em motor antigo preservado", async () => {
  const root = await mkdtemp(join(tmpdir(), "Decupa Spans "));
  await cp(join(process.cwd(), "scripts/engine"), join(root, "scripts/engine"), { recursive: true });
  const { installEngine, installEngineOrKeep, engineHasFillerSpans } = await import("./setup.mjs");
  expect(await engineHasFillerSpans(root)).toBe(false);
  await installEngine(root);
  expect(await engineHasFillerSpans(root)).toBe(true);
  const condense = join(root, "work/video-agent-kit-plugin/mcp/ve_tools/condense.py");
  const logs: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { logs.push(args.join(" ")); };
  try {
    await expect(installEngineOrKeep(root)).resolves.toBe("installed");
    expect(logs.join("\n")).not.toMatch(/drop_filler_spans/);
    const original = await readFile(condense, "utf8");
    await writeFile(condense, original.replaceAll("drop_filler_spans", "drop_filler_removed"));
    await expect(installEngineOrKeep(root)).resolves.toBe("kept");
    expect(logs.join("\n")).toMatch(/não tem drop_filler_spans.*--drop-fillers hard/);
    expect(await readFile(condense, "utf8")).not.toContain("drop_filler_spans");
  } finally {
    console.log = log;
  }
});

it("propaga falha do subprocesso", async () => {
  const { run } = await import("./setup.mjs");
  await expect(run(process.execPath, ["-e", "process.exit(7)"], process.cwd())).rejects.toThrow(/7/);
});

it("findNpmCli: layout Homebrew Cellar (bin + libexec/lib)", async () => {
  const { root, realRoot, create } = await fixture("npm-cellar-");
  const nodeExe = join(root, "bin/node");
  await create(nodeExe);
  const cli = join(realRoot, "libexec/lib/node_modules/npm/bin/npm-cli.js");
  await create(cli);
  const { findNpmCli } = await import("./setup.mjs");
  expect(await findNpmCli(nodeExe)).toBe(cli);
});

it("findNpmCli: layout Unix clássico (bin + lib)", async () => {
  const { root, realRoot, create } = await fixture("npm-unix-");
  const nodeExe = join(root, "bin/node");
  await create(nodeExe);
  const cli = join(realRoot, "lib/node_modules/npm/bin/npm-cli.js");
  await create(cli);
  const { findNpmCli } = await import("./setup.mjs");
  expect(await findNpmCli(nodeExe)).toBe(cli);
});

it("findNpmCli: symlink npm irmão resolvendo para npm-cli.js em outro lugar", async () => {
  const { root, realRoot, create } = await fixture("npm-sibling-");
  const nodeExe = join(root, "bin/node");
  await create(nodeExe);
  await create(join(root, "share/npm-pkg/bin/npm-cli.js"));
  await symlink(join(root, "share/npm-pkg/bin/npm-cli.js"), join(root, "bin/npm"));
  const { findNpmCli } = await import("./setup.mjs");
  expect(await findNpmCli(nodeExe)).toBe(join(realRoot, "share/npm-pkg/bin/npm-cli.js"));
});

it("findNpmCli: rejeita npm irmão que não aponta para npm-cli.js", async () => {
  const { root, create } = await fixture("npm-shell-");
  const nodeExe = join(root, "bin/node");
  await create(nodeExe);
  await create(join(root, "bin/npm"), "#!/bin/sh\nexec node npm-cli.js \"$@\"\n");
  const { findNpmCli } = await import("./setup.mjs");
  expect(await findNpmCli(nodeExe)).toBeNull();
});

it("findNpmCli: usa também o diretório do execPath sem realpath", async () => {
  const { root, create } = await fixture("npm-linkdir-");
  const realNode = join(root, "Cellar/node/bin/node");
  await create(realNode);
  await mkdir(join(root, "bin"), { recursive: true });
  const nodeExe = join(root, "bin/node");
  await symlink(realNode, nodeExe);
  const cli = join(root, "lib/node_modules/npm/bin/npm-cli.js");
  await create(cli);
  const { findNpmCli } = await import("./setup.mjs");
  expect(await findNpmCli(nodeExe)).toBe(cli);
});

it("findNpmCli: lib vence libexec no mesmo diretório", async () => {
  const { root, realRoot, create } = await fixture("npm-order-");
  const nodeExe = join(root, "bin/node");
  await create(nodeExe);
  const lib = join(realRoot, "lib/node_modules/npm/bin/npm-cli.js");
  await create(lib);
  await create(join(realRoot, "libexec/lib/node_modules/npm/bin/npm-cli.js"));
  const { findNpmCli } = await import("./setup.mjs");
  expect(await findNpmCli(nodeExe)).toBe(lib);
});

it("findNpmCli: nada encontrável retorna null sem lançar", async () => {
  const { root, create } = await fixture("npm-none-");
  const nodeExe = join(root, "bin/node");
  await create(nodeExe);
  const { findNpmCli } = await import("./setup.mjs");
  expect(await findNpmCli(nodeExe)).toBeNull();
});

it("prepara fala e visão nos ambientes reais, e propaga falha de download", async () => {
  const { prepareModels } = await import("./setup.mjs");
  const calls: { command: string; args: string[]; cwd: string }[] = [];
  const root = join(tmpdir(), "Decupa Modelos");
  await prepareModels(root, async (command: string, args: string[], cwd: string) => { calls.push({ command, args, cwd }); });
  expect(calls).toEqual([
    { command: "uv", args: ["run", "--no-sync", "python", "transcribe.py", "--prepare-models"], cwd: join(root, "services/speech") },
    { command: "uv", args: ["run", "--no-sync", "python", "visual_index.py", "--prepare-models"], cwd: join(root, "services/vision") },
  ]);
  let attempts = 0;
  await expect(prepareModels(root, async () => { attempts++; throw new Error("download interrompido"); })).rejects.toThrow("download interrompido");
  expect(attempts).toBe(1);
});

it("preparo dos modelos é testado sem downloads nos sidecars", () => {
  const python = process.platform === "win32" ? "python" : "python3";
  for (const sidecar of ["speech", "vision"]) {
    execFileSync(python, ["-m", "unittest", "discover", "-s", `services/${sidecar}`, "-p", "test_*.py"], { cwd: process.cwd(), stdio: "pipe" });
  }
});

it("provision-provider resolve o módulo de credencial fora do workspace CLI", async () => {
  const home = await mkdtemp(join(tmpdir(), "decupa-provision-home-"));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  for (const key of [
    "DECUPA_COMPANY_OPENAI_API_KEY", "OPENAI_API_KEY", "TYPESAFE_API_KEY", "DECUPA_COMPANY_TYPESAFE_API_KEY",
  ]) env[key] = "";
  const stdout = execFileSync(process.execPath, [
    "--experimental-strip-types", join(process.cwd(), "scripts/provision-provider.ts"),
  ], { cwd: process.cwd(), env, encoding: "utf8" });
  expect(stdout).toMatch(/Nenhuma chave de empresa/);
});

it("nodeMissing exige Node 22.12", async () => {
  const { nodeMissing } = await import("./setup.mjs");
  expect(nodeMissing).toEqual(expect.any(Function));
  expect(nodeMissing("22.11.0")).toMatch(/22\.12/);
  expect(nodeMissing("22.12.0")).toBeNull();
  expect(nodeMissing("23.0.0")).toBeNull();
});

it("instala o Python do motor com o lock e scenedetect sem dependências", async () => {
  const { installEnginePython } = await import("./setup.mjs");
  expect(installEnginePython).toEqual(expect.any(Function));
  const calls: string[][] = [];
  const root = "/tmp/decupa-setup-root";
  await installEnginePython(root, "/tmp/py", async (command: string, args: string[]) => {
    calls.push([command, ...args]);
  });
  const lock = join(root, "scripts/engine/requirements.lock.txt");
  expect(calls[0]).toEqual([
    "uv", "pip", "install", "--python", "/tmp/py",
    "-r", join(root, "work/video-agent-kit-plugin/requirements.txt"), "-c", lock,
  ]);
  expect(calls[1]).toEqual([
    "uv", "pip", "install", "--python", "/tmp/py", "--no-deps", "scenedetect>=0.6", "-c", lock,
  ]);
});

it("o lock do motor é nome==versão, com headless e sem opencv de GUI", async () => {
  const text = await readFile(join(dirname(fileURLToPath(import.meta.url)), "engine", "requirements.lock.txt"), "utf8");
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0 && !line.startsWith("#"));
  for (const line of lines) expect(line, line).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*==[A-Za-z0-9][A-Za-z0-9._-]*$/);
  for (const name of [
    "mcp", "requests", "pillow", "opencv-python-headless", "numpy", "jieba",
    "fonttools", "click", "platformdirs", "tqdm", "scenedetect",
  ]) {
    expect(lines.some((line) => line.startsWith(`${name}==`)), name).toBe(true);
  }
  expect(lines.some((line) => line.startsWith("opencv-python=="))).toBe(false);
});

it("executa os dois checks do guia partindo do prompt, sem pnpm no PATH", async () => {
  const prompt = await readFile("docs/setup/PROMPT-AGENTE.md", "utf8");
  const guiaPath = "docs/setup/GUIA.md";
  expect(prompt.match(/```text\n([\s\S]*?)```/)?.[1]).toContain(`${guiaPath}#pnpm-local`);
  const guia = await readFile(guiaPath, "utf8");
  const secao = guia.split(/^#{1,6} pnpm local\s*$/im)[1]?.split(/\n#/)[0];
  const bloco = secao?.match(/```bash\n([\s\S]*?)```/);
  expect(bloco, "comandos locais de verificação").toBeTruthy();
  const root = await mkdtemp(join(tmpdir(), "decupa pnpm local "));
  try {
    const { packageManager } = JSON.parse(await readFile("package.json", "utf8"));
    await writeFile(join(root, "package.json"), JSON.stringify({ packageManager, scripts: {
      localizar: "node -p process.env.npm_execpath", typecheck: "echo ok > typecheck.ok",
      test: "pnpm run interno", interno: "echo ok > test.ok",
    } }));
    const bin = process.env.npm_execpath ?? execSync("pnpm --silent run localizar", { cwd: root, encoding: "utf8" }).trim();
    const { findNpmCli } = await import("./setup.mjs");
    execFileSync(process.execPath, [(await findNpmCli())!, "install", "--offline", "--ignore-scripts",
      "--no-audit", "--no-fund", "--no-package-lock", "--prefix", "work/setup-tools", dirname(dirname(await realpath(bin)))], { cwd: root });
    const windows = process.platform === "win32";
    if (windows) await copyFile(process.execPath, join(root, "node.exe"));
    else await symlink(process.execPath, join(root, "node"));
    const shell = windows ? join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe") : "/bin/sh";
    const comandos = bloco![1]!.trim();
    const ps = secao?.match(/`(\$env:Path = [^`]+)`/)?.[1];
    if (windows) expect(ps).toBeTruthy();
    const args = windows ? ["-NoProfile", "-NonInteractive", "-Command", comandos.replace(/^export .+$/m, () => ps!)] : ["-ec", comandos];
    execFileSync(shell, args, { cwd: root, env: { PATH: root, HOME: root, SystemRoot: process.env.SystemRoot,
      ComSpec: process.env.ComSpec, npm_config_script_shell: windows ? process.env.ComSpec : "/bin/sh" } });
    for (const nome of ["typecheck", "test"]) expect((await readFile(join(root, `${nome}.ok`), "utf8")).trim()).toBe("ok");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
