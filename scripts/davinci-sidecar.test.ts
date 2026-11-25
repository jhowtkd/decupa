import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";

describe.skipIf(process.platform === "win32")("davinci-sidecar", () => {
  it("planeja os cortes, escapa o Lua e entrega só revisões aprovadas", () => {
    const r = spawnSync("python3", ["scripts/davinci-sidecar-check.py"], { encoding: "utf8" });
    expect(r.stderr + r.stdout).toContain("OK");
    expect(r.status).toBe(0);
  });
});
