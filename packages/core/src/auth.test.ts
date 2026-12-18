import type { MaybeDynamic, SentCode, TelegramClient, User } from "@mtcute/node";
import { describe, expect, it } from "vitest";
import { startTelegramClient } from "./auth.js";

type StartOptions = NonNullable<Parameters<TelegramClient["start"]>[0]>;

async function resolveInput(value: MaybeDynamic<string> | undefined): Promise<string> {
  if (typeof value === "function") return value();
  return value ?? "";
}

describe("startTelegramClient", () => {
  it("requests phone, retries an invalid code, requests 2FA, and reports code delivery", async () => {
    const inputValues = ["+15551234567", "wrong-code", "valid-code", "two-factor"];
    const prompts: string[] = [];
    const deliveryUpdates: Array<{ type: string; timeout: number; length: number }> = [];
    const invalidCodes: string[] = [];
    const fakeClient = {
      async start(options: StartOptions) {
        const phone = await resolveInput(options.phone);
        await options.codeSentCallback?.({
          type: "sms",
          timeout: 30,
          length: 5,
        } as SentCode);
        await resolveInput(options.code);
        await options.invalidCodeCallback?.("code");
        const code = await resolveInput(options.code);
        const password = await resolveInput(options.password);
        return { id: 42, phone, code, password } as User;
      },
    } as unknown as Pick<TelegramClient, "start">;

    const user = await startTelegramClient(fakeClient as TelegramClient, {
      prompt: async (kind) => {
        prompts.push(kind);
        const input = inputValues.shift();
        if (!input) throw new Error("No test input available");
        return input;
      },
      onCodeSent: (delivery) => deliveryUpdates.push(delivery),
      onInvalidCode: (kind) => invalidCodes.push(kind),
    });

    expect(user).toMatchObject({
      id: 42,
      phone: "+15551234567",
      code: "valid-code",
      password: "two-factor",
    });
    expect(prompts).toEqual(["phone", "code", "code", "password"]);
    expect(deliveryUpdates).toEqual([
      { type: "sms", timeout: 30, length: 5 },
    ]);
    expect(invalidCodes).toEqual(["code"]);
  });
});
