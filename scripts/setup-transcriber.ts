import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../src/server/config.js";

// One-time setup for local introduction-video transcription. Everything is
// installed inside the project: a .venv for Python packages and models/ for
// model files. The global Python installation is never modified.
const LABEL = "setup-transcriber";
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const requirements = join(repoRoot, "src", "server", "transcriber", "requirements.txt");
const downloader = join(repoRoot, "src", "server", "transcriber", "download_model.py");
const venvDir = join(repoRoot, ".venv");
const MODEL_NAME = /^[a-z0-9][a-z0-9.-]{0,40}$/;

class SetupError extends Error {}

function run(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return new Promise<void>((resolveRun, rejectRun) => {
    const child = spawn(command, args, { shell: false, stdio: "inherit", windowsHide: true, env, cwd: repoRoot });
    child.on("error", (error: Error) => rejectRun(new SetupError(`${command} could not start: ${error.message}`)));
    child.on("close", (code: number | null) => {
      if (code === 0) resolveRun();
      else rejectRun(new SetupError(`${command} exited with code ${String(code)}`));
    });
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
}

function requestedModels(argv: string[]): string[] {
  const models: string[] = [];
  argv.forEach((value, index) => {
    if (value === "--model" && argv[index + 1]) models.push(argv[index + 1]);
  });
  const chosen = models.length ? models : [config.transcriberModel];
  const invalid = chosen.find((model) => !MODEL_NAME.test(model));
  if (invalid) throw new SetupError(`"${invalid}" is not a valid model name`);
  return chosen;
}

async function ensureVenv(): Promise<void> {
  if (await exists(config.transcriberPython)) {
    console.info(LABEL, "Using existing venv", venvDir);
    return;
  }
  console.info(LABEL, "Creating venv", venvDir);
  if (process.platform === "win32") await run("py", ["-3.12", "-m", "venv", venvDir]);
  else await run("python3", ["-m", "venv", venvDir]);
}

async function installPackages(): Promise<void> {
  console.info(LABEL, "Installing pinned packages into the venv");
  await run(config.transcriberPython,
    ["-m", "pip", "install", "--require-virtualenv", "--no-input", "-r", requirements],
    { ...process.env, PIP_REQUIRE_VIRTUALENV: "1" });
}

async function downloadModels(models: string[]): Promise<void> {
  for (const model of models) {
    const target = join(config.transcriberModelDir, model);
    if (await exists(join(target, "model.bin"))) {
      console.info(LABEL, "Model already downloaded", model);
      continue;
    }
    console.info(LABEL, "Downloading model", model, "into", resolve(target));
    await run(config.transcriberPython, [downloader, "--model", model, "--output-dir", target],
      { ...process.env, HF_HUB_DISABLE_TELEMETRY: "1" });
  }
}

async function selfTest(model: string): Promise<void> {
  console.info(LABEL, "Self-test", model);
  await run(config.transcriberPython, [
    config.transcriberScript, "--model-dir", join(config.transcriberModelDir, model), "--self-test"
  ], { ...process.env, HF_HUB_OFFLINE: "1", PYTHONDONTWRITEBYTECODE: "1" });
}

async function main(): Promise<void> {
  const models = requestedModels(process.argv.slice(2));
  await ensureVenv();
  await installPackages();
  await downloadModels(models);
  for (const model of models) await selfTest(model);
  console.info(LABEL, "Done. Speech-to-text runs offline from now on.");
}

try {
  await main();
} catch (error) {
  console.error(LABEL, error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
