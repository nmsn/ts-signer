import type { SentCode, TelegramClient, User } from "@mtcute/node";

export type AuthPromptKind = "phone" | "code" | "password";

export type AuthCodeDelivery = {
  type: string;
  timeout: number;
  length: number;
  beginning?: string;
};

export type AuthCallbacks = {
  prompt(kind: AuthPromptKind): Promise<string>;
  onCodeSent?(delivery: AuthCodeDelivery): void | Promise<void>;
  onInvalidCode?(kind: "code" | "password"): void | Promise<void>;
  onQrCode?(url: string, expiresAt: Date): void | Promise<void>;
  signal?: AbortSignal;
};

export async function startTelegramClient(
  client: Pick<TelegramClient, "start">,
  callbacks: AuthCallbacks,
): Promise<User> {
  return client.start({
    phone: () => callbacks.prompt("phone"),
    code: () => callbacks.prompt("code"),
    password: () => callbacks.prompt("password"),
    codeSentCallback: (sentCode: SentCode) =>
      callbacks.onCodeSent?.({
        type: sentCode.type,
        timeout: sentCode.timeout,
        length: sentCode.length,
        ...(sentCode.beginning ? { beginning: sentCode.beginning } : {}),
      }),
    invalidCodeCallback: (kind) => callbacks.onInvalidCode?.(kind),
    ...(callbacks.onQrCode ? { qrCodeHandler: callbacks.onQrCode } : {}),
    ...(callbacks.signal ? { abortSignal: callbacks.signal } : {}),
  });
}
