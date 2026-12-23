import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, parseSignAt, saveConfig, signerConfigSchema } from "./config.js";

const workdirs: string[] = [];

afterEach(() => {
  for (const workdir of workdirs.splice(0)) {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

describe("parseSignAt", () => {
  it("converts HH:mm:ss to cron", () => {
    expect(parseSignAt("06:00:00")).toBe("0 6 * * *");
  });

  it("accepts crontab passthrough", () => {
    expect(parseSignAt("30 7 * * *")).toBe("30 7 * * *");
  });

  it("rejects invalid", () => {
    expect(() => parseSignAt("not-a-time")).toThrow();
  });
});

describe("signerConfigSchema", () => {
  it("accepts minimal valid config", () => {
    const cfg = signerConfigSchema.parse({
      version: 1,
      sign_at: "0 6 * * *",
      random_seconds: 0,
      sign_interval: 1,
      chats: [
        {
          chat_id: 1,
          actions: [{ type: "send_text", text: "/checkin" }],
        },
      ],
    });
    expect(cfg.chats).toHaveLength(1);
  });

  it("rejects empty chats", () => {
    expect(() =>
      signerConfigSchema.parse({
        version: 1,
        sign_at: "0 6 * * *",
        chats: [],
      }),
    ).toThrow();
  });

  it("allows an empty v2 config and validates its IANA timezone", () => {
    expect(
      signerConfigSchema.parse({
        version: 2,
        sign_at: "0 8 * * *",
        timezone: "Asia/Shanghai",
        chats: [],
      }),
    ).toMatchObject({
      version: 2,
      timezone: "Asia/Shanghai",
      chats: [],
    });
    expect(() =>
      signerConfigSchema.parse({
        version: 2,
        sign_at: "0 8 * * *",
        timezone: "Mars/Olympus",
        chats: [],
      }),
    ).toThrow();
  });

  it.each([
    { type: "send_text", text: "" },
    { type: "click_keyboard_by_text", text: "" },
  ])("rejects actions with empty text", (action) => {
    expect(() =>
      signerConfigSchema.parse({
        version: 1,
        sign_at: "0 6 * * *",
        chats: [{ chat_id: 1, actions: [action] }],
      }),
    ).toThrow();
  });

  it.each(["random_seconds", "sign_interval"] as const)(
    "rejects negative %s",
    (field) => {
      expect(() =>
        signerConfigSchema.parse({
          version: 1,
          sign_at: "0 6 * * *",
          chats: [
            {
              chat_id: 1,
              actions: [{ type: "send_text", text: "/checkin" }],
            },
          ],
          [field]: -1,
        }),
      ).toThrow();
    },
  );

  it("rejects negative action_interval", () => {
    expect(() =>
      signerConfigSchema.parse({
        version: 1,
        sign_at: "0 6 * * *",
        chats: [
          {
            chat_id: 1,
            action_interval: -1,
            actions: [{ type: "send_text", text: "/checkin" }],
          },
        ],
      }),
    ).toThrow();
  });
});

describe("version one configuration migration", () => {
  it("loads legacy config without rewriting and backs it up before saving version two", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-config-v1-"));
    workdirs.push(workdir);
    const configPath = path.join(workdir, "config.json");
    const backupPath = path.join(workdir, "config.json.v1.bak");
    const legacyConfig = {
      version: 1,
      sign_at: "0 8 * * *",
      random_seconds: 10,
      sign_interval: 1,
      chats: [
        {
          chat_id: -1001234567890,
          actions: [{ type: "send_text", text: "签到" }],
        },
      ],
    };
    const originalContents = `${JSON.stringify(legacyConfig, null, 2)}\n`;
    fs.writeFileSync(configPath, originalContents, "utf8");

    const config = loadConfig(workdir);

    expect(config.version).toBe(2);
    expect(config.chats[0].enabled).toBe(true);
    expect(fs.readFileSync(configPath, "utf8")).toBe(originalContents);

    saveConfig(workdir, config);

    expect(JSON.parse(fs.readFileSync(configPath, "utf8")).version).toBe(2);
    expect(fs.readFileSync(backupPath, "utf8")).toBe(originalContents);
  });
});

describe("reply timeout", () => {
  it("defaults to 60 seconds for v1 and v2 configs", () => {
    const v1 = signerConfigSchema.parse({ version: 1, sign_at: "0 6 * * *", chats: [{ chat_id: 1, actions: [{ type: "send_text", text: "/checkin" }] }] });
    const v2 = signerConfigSchema.parse({ version: 2, sign_at: "0 6 * * *", chats: [] });
    expect(v1.reply_timeout_seconds).toBe(60);
    expect(v2.reply_timeout_seconds).toBe(60);
  });

  it("keeps an explicit reply timeout within 5 to 300 seconds", () => {
    expect(signerConfigSchema.parse({ version: 2, sign_at: "0 6 * * *", reply_timeout_seconds: 90, chats: [] }).reply_timeout_seconds).toBe(90);
    expect(() => signerConfigSchema.parse({ version: 2, sign_at: "0 6 * * *", reply_timeout_seconds: 4, chats: [] })).toThrow();
    expect(() => signerConfigSchema.parse({ version: 2, sign_at: "0 6 * * *", reply_timeout_seconds: 301, chats: [] })).toThrow();
  });
});
