import { IpcError } from "../shared/ipc.js";
import type { RunFilter, SignExecutionStatus, SignRunTrigger } from "@ts-signer/core";

export type ParsedDateFilter = Omit<RunFilter, "from" | "to"> & { from?: Date; to?: Date; timezone?: string };

const executionStatuses = new Set<SignExecutionStatus>(["running", "success", "partial", "failed"]);
const triggers = new Set<SignRunTrigger>(["scheduled", "manual"]);

export function parseDateFilter(input: unknown): ParsedDateFilter {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) throw new IpcError("INVALID_ARGUMENT", "History filter must be an object.");
  const filter = input as Record<string, unknown>;
  const result: ParsedDateFilter = {};
  for (const key of ["from", "to"] as const) {
    const value = filter[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || Number.isNaN(new Date(value).getTime())) throw new IpcError("INVALID_ARGUMENT", `History ${key} date is invalid.`);
    result[key] = new Date(value);
  }
  if (filter.limit !== undefined) {
    if (!Number.isInteger(filter.limit) || Number(filter.limit) < 1 || Number(filter.limit) > 500) throw new IpcError("INVALID_ARGUMENT", "History limit must be an integer from 1 to 500.");
    result.limit = Number(filter.limit);
  }
  if (filter.cursor !== undefined) {
    if (!filter.cursor || typeof filter.cursor !== "object" || Array.isArray(filter.cursor)) throw new IpcError("INVALID_ARGUMENT", "History cursor is invalid.");
    const cursor = filter.cursor as Record<string, unknown>;
    if (typeof cursor.startedAt !== "string" || Number.isNaN(new Date(cursor.startedAt).getTime()) || !Number.isInteger(cursor.id) || Number(cursor.id) < 1) {
      throw new IpcError("INVALID_ARGUMENT", "History cursor is invalid.");
    }
    result.cursor = { startedAt: cursor.startedAt, id: Number(cursor.id) };
  }
  if (filter.chatId !== undefined) {
    if (typeof filter.chatId !== "string") throw new IpcError("INVALID_ARGUMENT", "Chat ID must be text.");
    result.chatId = filter.chatId;
  }
  if (filter.status !== undefined) {
    if (typeof filter.status !== "string" || !executionStatuses.has(filter.status as SignExecutionStatus)) throw new IpcError("INVALID_ARGUMENT", "History status is invalid.");
    result.status = filter.status as SignExecutionStatus;
  }
  if (filter.trigger !== undefined) {
    if (typeof filter.trigger !== "string" || !triggers.has(filter.trigger as SignRunTrigger)) throw new IpcError("INVALID_ARGUMENT", "History trigger is invalid.");
    result.trigger = filter.trigger as SignRunTrigger;
  }
  if (filter.timezone !== undefined) {
    if (typeof filter.timezone !== "string") throw new IpcError("INVALID_ARGUMENT", "Timezone must be text.");
    result.timezone = filter.timezone;
  }
  return result;
}
