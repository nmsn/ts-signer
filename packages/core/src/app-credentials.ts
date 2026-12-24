import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const credentialsSchema = z.object({
  apiId: z.number().int().positive(),
  apiHash: z.string().regex(/^[0-9a-f]{32}$/i, "API hash must be 32 hexadecimal characters."),
});

export type AppCredentials = z.infer<typeof credentialsSchema> & {
  source: "env" | "file";
};

export type MaskedAppCredentials = {
  apiId: string;
  apiHash: string;
  source: AppCredentials["source"];
};

export function loadAppCredentials(options: {
  userDataPath: string;
  env?: NodeJS.ProcessEnv;
}): AppCredentials | null {
  const env = options.env ?? process.env;
  const apiId = env.TG_API_ID ?? env.API_ID;
  const apiHash = env.TG_API_HASH ?? env.API_HASH;
  if (apiId !== undefined || apiHash !== undefined) {
    const parsed = credentialsSchema.safeParse({ apiId: Number(apiId), apiHash });
    if (!parsed.success) {
      throw new Error(
        `TG_API_ID/TG_API_HASH are set but invalid: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      );
    }
    return { ...parsed.data, source: "env" };
  }

  const file = path.join(options.userDataPath, "credentials.json");
  if (!fs.existsSync(file)) return null;
  const parsed = credentialsSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")) as unknown);
  return { ...parsed, source: "file" };
}

export function saveAppCredentials(
  userDataPath: string,
  credentials: { apiId: number; apiHash: string },
): AppCredentials {
  const parsed = credentialsSchema.parse(credentials);
  fs.mkdirSync(userDataPath, { recursive: true, mode: 0o700 });
  const file = path.join(userDataPath, "credentials.json");
  fs.writeFileSync(file, `${JSON.stringify(parsed, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") fs.chmodSync(file, 0o600);
  return { ...parsed, source: "file" };
}

export function maskAppCredentials(credentials: AppCredentials): MaskedAppCredentials {
  return {
    apiId: String(credentials.apiId),
    apiHash: `${credentials.apiHash.slice(0, 8)}…${credentials.apiHash.slice(-4)}`,
    source: credentials.source,
  };
}
