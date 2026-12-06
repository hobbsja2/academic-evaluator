import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { WATCH_DEBOUNCE_MS, WATCH_RETRY_MS } from "./supervisor-config.js";
import { errorCodeOf, type SupervisorLog } from "./supervisor-log.js";

const IGNORED_SEGMENTS: ReadonlySet<string> = new Set(["__pycache__", "node_modules"]);

export interface SourceWatcherOptions {
  repoRoot: string;
  /** Folders to watch recursively, relative to repoRoot. */
  dirs: readonly string[];
  /** Lowercase extensions (with the dot) that count as source. */
  extensions: readonly string[];
  log: SupervisorLog;
  /** Called once per debounced burst of changes, with the last changed repo-relative path. */
  onChange: (file: string) => void;
}

export interface SourceWatcher {
  close(): void;
}

/** True for editor temp files, backups, caches and non-source extensions. */
function isIgnored(filename: string, extensions: readonly string[]): boolean {
  const segments = filename.split(/[\\/]/);
  if (segments.some((segment: string) => IGNORED_SEGMENTS.has(segment))) return true;
  const base = segments[segments.length - 1] ?? "";
  if (base.startsWith(".") || base.startsWith("~") || base.endsWith("~")) return true;
  if (base.includes("___jb_") || base.includes(".backup-")) return true;
  return !extensions.includes(extname(base).toLowerCase());
}

/**
 * fs.watch on Windows also fires "change" when only a file's last-access time changes, which happens
 * when a process merely reads it (the API's own startup does). The returned check counts only a
 * create, delete or rename ("rename") or a modification time newer than any seen before as an edit.
 */
function createEditFilter(): (eventType: string, absolutePath: string) => Promise<boolean> {
  const watchStartedAt = Date.now();
  const lastWritten = new Map<string, number>();
  return async (eventType: string, absolutePath: string): Promise<boolean> => {
    if (eventType === "rename") return true;
    let mtimeMs: number;
    try {
      ({ mtimeMs } = await stat(absolutePath));
    } catch {
      return true; // Gone between the event and the stat: a delete.
    }
    const previous = lastWritten.get(absolutePath) ?? watchStartedAt;
    lastWritten.set(absolutePath, Math.max(mtimeMs, previous));
    return mtimeMs > previous;
  };
}

/** Watches the source folders and reports debounced changes. */
export function startSourceWatcher(options: SourceWatcherOptions): SourceWatcher {
  const watchers = new Map<string, FSWatcher>();
  const contentChanged = createEditFilter();
  let debounceTimer: NodeJS.Timeout | null = null;
  let closed = false;

  const report = (file: string): void => {
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      options.log.write("info", "dev_source_changed", { file });
      options.onChange(file);
    }, WATCH_DEBOUNCE_MS);
  };

  const retryLater = (dir: string, error: unknown): void => {
    options.log.write("error", "dev_watcher_error", { dir, errorCode: errorCodeOf(error) });
    watchers.get(dir)?.close();
    watchers.delete(dir);
    setTimeout(() => watchDir(dir), WATCH_RETRY_MS);
  };

  function watchDir(dir: string): void {
    if (closed) return;
    const absoluteDir = join(options.repoRoot, dir);
    try {
      const watcher = watch(absoluteDir, { recursive: true }, (eventType: string, filename: string | null) => {
        if (filename === null || isIgnored(filename, options.extensions)) return;
        const absolutePath = join(absoluteDir, filename);
        void contentChanged(eventType, absolutePath).then((changed: boolean) => {
          if (changed && !closed) report(relative(options.repoRoot, absolutePath).replaceAll("\\", "/"));
        });
      });
      watcher.on("error", (error: Error) => retryLater(dir, error));
      watchers.set(dir, watcher);
    } catch (error) {
      retryLater(dir, error);
    }
  }

  for (const dir of options.dirs) watchDir(dir);
  return {
    close(): void {
      closed = true;
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    }
  };
}
