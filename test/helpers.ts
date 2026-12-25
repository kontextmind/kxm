import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { HubClient } from "../plugins/kxmd/src/client.ts";
import { createMeshHub, type MeshHub, type MeshHubOptions } from "../plugins/kxmd/src/hub.ts";

export interface TestMesh {
  hub: MeshHub;
  address: { host: string; port: number; url: string };
  token: string;
  clients: HubClient[];
  makeClient(name: string, options?: {
    project?: string;
    token?: string;
    purpose?: string;
    requestTimeoutMs?: number;
  }): HubClient;
}

export async function createTestMesh(context: TestContext, options: MeshHubOptions = {}): Promise<TestMesh> {
  const token = options.authToken ?? "test-token";
  const hub = createMeshHub({
    port: 0,
    rateLimit: false,
    shutdownGraceMs: 50,
    ...options,
    ...(token ? { authToken: token } : {}),
  });
  const address = await hub.start();
  const clients: HubClient[] = [];
  context.after(async () => {
    await Promise.allSettled(clients.map((client) => client.stop()));
    await hub.close();
  });
  const mesh: TestMesh = {
    hub,
    address,
    token,
    clients,
    makeClient(name, clientOptions = {}) {
      const client = new HubClient({
        serverUrl: address.url,
        authToken: clientOptions.token ?? token,
        name,
        purpose: clientOptions.purpose ?? `${name} purpose`,
        project: clientOptions.project ?? "test-project",
        heartbeatMs: 100,
        reconnectMs: 20,
        requestTimeoutMs: clientOptions.requestTimeoutMs ?? 1_000,
      });
      clients.push(client);
      return client;
    },
  };
  return mesh;
}

export async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`condition was not met within ${timeoutMs}ms`);
}

export async function responseJson(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

/** Node's `rmSync` waits `retryDelay * attempt` between tries (linear backoff).
 * Twenty attempts at 250ms is about 52 seconds, and the directory was still
 * left behind. Twelve of those waits made the Windows light lane take 13
 * minutes; one remaining wait was 58 seconds in the offline-chrome extension
 * test. A few seconds catches a lock that clears immediately. */
export const REMOVE_TEMP_DIR_MAX_RETRIES = 5;
export const REMOVE_TEMP_DIR_RETRY_DELAY_MS = 200;

/** Upper bound of that linear backoff, in milliseconds. */
export function removeTempDirRetryBudgetMs(
  maxRetries = REMOVE_TEMP_DIR_MAX_RETRIES,
  retryDelayMs = REMOVE_TEMP_DIR_RETRY_DELAY_MS,
): number {
  return retryDelayMs * (maxRetries * (maxRetries + 1)) / 2;
}

/** Remove a test temp directory. On Windows a SIGKILLed or SIGTERMed child
 * (or its own child) can hold the directory open for a while, so retry for a
 * few seconds and then tolerate a lingering lock: leaking an OS temp dir is
 * not a test failure. Any other error still throws. */
export function removeTempDir(...paths: string[]): void {
  for (const path of paths) {
    try {
      rmSync(path, {
        recursive: true,
        force: true,
        maxRetries: REMOVE_TEMP_DIR_MAX_RETRIES,
        retryDelay: REMOVE_TEMP_DIR_RETRY_DELAY_MS,
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") throw error;
      process.stderr.write(`removeTempDir: leaving ${path} behind after ${code}\n`);
    }
  }
}

/** Create a fixture symlink, or skip the test when this process is not allowed to. */
export function symlinkOrSkip(t: TestContext, target: string, path: string, type?: "dir" | "file" | "junction"): boolean {
  try {
    symlinkSync(target, path, type);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("this process cannot create symlinks");
      return false;
    }
    throw error;
  }
}

/** Concatenate every log under <workdir>/.kxmd/logs for failure messages. */
export function workerLogs(workdir: string): string {
  const dir = join(workdir, ".kxmd", "logs");
  if (!existsSync(dir)) return "(no logs)";
  return readdirSync(dir)
    .map((name) => `--- ${name} ---\n${readFileSync(join(dir, name), "utf8")}`)
    .join("\n");
}
