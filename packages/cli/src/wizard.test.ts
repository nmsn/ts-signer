import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  confirm,
  intro,
  outro,
  select,
  text,
} from "@clack/prompts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runInitWizard } from "./wizard.js";

vi.mock("@clack/prompts", () => ({
  cancel: vi.fn(),
  confirm: vi.fn(),
  intro: vi.fn(),
  isCancel: vi.fn(() => false),
  outro: vi.fn(),
  select: vi.fn(),
  text: vi.fn(),
}));

const workdirs: string[] = [];

function makeWorkdir(): string {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-wizard-"));
  workdirs.push(workdir);
  return workdir;
}

afterEach(() => {
  vi.clearAllMocks();
  for (const workdir of workdirs.splice(0)) {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

describe("runInitWizard", () => {
  it("writes a config whose first action is send_text", async () => {
    const workdir = makeWorkdir();
    vi.mocked(text)
      .mockResolvedValueOnce("@daily_bot")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("/checkin")
      .mockResolvedValueOnce("签到")
      .mockResolvedValueOnce("06:00:00")
      .mockResolvedValueOnce("30");
    vi.mocked(confirm)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false);
    vi.mocked(select)
      .mockResolvedValueOnce("manual")
      .mockResolvedValueOnce("click_keyboard_by_text")
      .mockResolvedValueOnce(null);

    await runInitWizard(workdir);

    const config = JSON.parse(
      fs.readFileSync(path.join(workdir, "config.json"), "utf8"),
    );
    expect(config).toEqual({
      version: 2,
      sign_at: "0 6 * * *",
      random_seconds: 30,
      sign_interval: 1,
      reply_timeout_seconds: 60,
      chats: [
        {
          chat_id: "@daily_bot",
          enabled: true,
          delete_after: null,
          action_interval: 1,
          actions: [
            { type: "send_text", text: "/checkin" },
            { type: "click_keyboard_by_text", text: "签到" },
          ],
        },
      ],
    });
    expect(intro).toHaveBeenCalledOnce();
    expect(outro).toHaveBeenCalledOnce();
  });

  it("leaves an existing config unchanged when overwrite is declined", async () => {
    const workdir = makeWorkdir();
    const configPath = path.join(workdir, "config.json");
    fs.writeFileSync(configPath, '{"existing":true}\n', "utf8");
    vi.mocked(confirm).mockResolvedValueOnce(false);

    await runInitWizard(workdir);

    expect(fs.readFileSync(configPath, "utf8")).toBe('{"existing":true}\n');
    expect(text).not.toHaveBeenCalled();
  });

  it("keeps an existing reply timeout when rewriting the config", async () => {
    const workdir = makeWorkdir();
    fs.writeFileSync(
      path.join(workdir, "config.json"),
      JSON.stringify({
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 60,
        sign_interval: 1,
        reply_timeout_seconds: 120,
        chats: [],
      }),
    );
    vi.mocked(text)
      .mockResolvedValueOnce("@daily_bot")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("/checkin")
      .mockResolvedValueOnce("签到")
      .mockResolvedValueOnce("06:00:00")
      .mockResolvedValueOnce("30");
    vi.mocked(confirm)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    vi.mocked(select)
      .mockResolvedValueOnce("manual")
      .mockResolvedValueOnce("click_keyboard_by_text")
      .mockResolvedValueOnce(null);

    await runInitWizard(workdir);

    expect(
      JSON.parse(fs.readFileSync(path.join(workdir, "config.json"), "utf8")),
    ).toMatchObject({ reply_timeout_seconds: 120 });
  });
});
