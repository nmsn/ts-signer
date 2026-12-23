import fs from "node:fs";
import { Cron } from "croner";
import { z } from "zod";
import { workdirPaths } from "./paths.js";

const timePattern = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/;

export function parseSignAt(input: string): string {
  const trimmed = input.replace(/：/g, ":").trim();
  const timeMatch = timePattern.exec(trimmed);
  if (timeMatch) {
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    const second = timeMatch[3] !== undefined ? Number(timeMatch[3]) : 0;
    if (
      hour > 23 ||
      minute > 59 ||
      second > 59 ||
      Number.isNaN(hour) ||
      Number.isNaN(minute) ||
      Number.isNaN(second)
    ) {
      throw new Error(`Invalid time: ${input}`);
    }
    if (second !== 0) {
      return `${second} ${minute} ${hour} * * *`;
    }
    return `${minute} ${hour} * * *`;
  }

  try {
    new Cron(trimmed, { paused: true });
  } catch {
    throw new Error(`Invalid sign_at: ${input}`);
  }
  return trimmed;
}

const signActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("send_text"),
    text: z.string().min(1),
  }),
  z.object({
    type: z.literal("click_keyboard_by_text"),
    text: z.string().min(1),
  }),
]);

const signChatSchema = z.object({
  chat_id: z.union([z.number(), z.string()]),
  name: z.string().optional(),
  enabled: z.boolean().optional(),
  delete_after: z.number().nullable().default(null),
  action_interval: z.number().nonnegative().default(1),
  actions: z.array(signActionSchema).min(1),
});

const signAtSchema = z.string().transform((value) => parseSignAt(value));
const randomSecondsSchema = z.number().nonnegative().default(0);
const signIntervalSchema = z.number().nonnegative().default(1);
const replyTimeoutSchema = z.number().int().min(5).max(300).default(60);

const signerConfigV1Schema = z.object({
  version: z.literal(1),
  sign_at: signAtSchema,
  random_seconds: randomSecondsSchema,
  sign_interval: signIntervalSchema,
  reply_timeout_seconds: replyTimeoutSchema,
  chats: z.array(signChatSchema).min(1),
});

const timezoneSchema = z.string().refine(
  (timezone) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
      return true;
    } catch {
      return false;
    }
  },
  { message: "Expected an IANA timezone such as Asia/Shanghai" },
);

const signerConfigV2Schema = z.object({
  version: z.literal(2),
  sign_at: signAtSchema,
  random_seconds: randomSecondsSchema,
  sign_interval: signIntervalSchema,
  timezone: timezoneSchema.optional(),
  reply_timeout_seconds: replyTimeoutSchema,
  chats: z.array(signChatSchema),
});

export const signerConfigSchema = z
  .union([signerConfigV1Schema, signerConfigV2Schema])
  .transform((config) => {
    if (config.version === 2) return config;
    return {
      ...config,
      version: 2 as const,
      chats: config.chats.map((chat) => ({
        ...chat,
        enabled: chat.enabled ?? true,
      })),
    };
  });

export type SignAction = z.infer<typeof signActionSchema>;
export type SignChat = z.infer<typeof signChatSchema>;
export type SignerConfig = z.infer<typeof signerConfigSchema>;

export function loadConfig(workdir: string): SignerConfig {
  const { config } = workdirPaths(workdir);
  const raw = JSON.parse(fs.readFileSync(config, "utf8")) as unknown;
  return signerConfigSchema.parse(raw);
}

export function saveConfig(workdir: string, config: SignerConfig): void {
  const parsed = signerConfigSchema.parse(config);
  const { config: configPath, root } = workdirPaths(workdir);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });

  if (isVersionOneConfig(configPath)) {
    const backupPath = `${configPath}.v1.bak`;
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(configPath, backupPath, fs.constants.COPYFILE_EXCL);
    }
  }

  const temporaryPath = `${configPath}.${process.pid}.tmp`;
  const file = fs.openSync(temporaryPath, "w", 0o600);
  try {
    fs.writeFileSync(file, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    fs.fsyncSync(file);
  } finally {
    fs.closeSync(file);
  }
  fs.renameSync(temporaryPath, configPath);
  if (process.platform !== "win32") {
    fs.chmodSync(configPath, 0o600);
  }
}

function isVersionOneConfig(configPath: string): boolean {
  if (!fs.existsSync(configPath)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as { version?: unknown };
    return raw.version === 1;
  } catch {
    return false;
  }
}
