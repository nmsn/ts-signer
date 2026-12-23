import { describe, expect, it } from "vitest";
import { parseDateFilter } from "./history-filter.js";

describe("parseDateFilter", () => {
  it("accepts date, chat, status, trigger, and cursor filters", () => {
    expect(parseDateFilter({
      from: "2026-12-17T00:00:00.000Z",
      to: "2026-12-19T00:00:00.000Z",
      limit: 20,
      chatId: "-1001",
      status: "partial",
      trigger: "manual",
      timezone: "Asia/Shanghai",
      cursor: { startedAt: "2026-12-18T00:00:00.000Z", id: 7 },
    })).toEqual({
      from: new Date("2026-12-17T00:00:00.000Z"),
      to: new Date("2026-12-19T00:00:00.000Z"),
      limit: 20,
      chatId: "-1001",
      status: "partial",
      trigger: "manual",
      timezone: "Asia/Shanghai",
      cursor: { startedAt: "2026-12-18T00:00:00.000Z", id: 7 },
    });
  });

  it.each([
    [{ limit: 0 }, "limit"],
    [{ limit: 501 }, "limit"],
    [{ limit: 1.5 }, "limit"],
    [{ status: "unknown" }, "status"],
    [{ trigger: "timer" }, "trigger"],
    [{ chatId: 100 }, "chatId"],
    [{ cursor: { startedAt: "not-a-date", id: 1 } }, "cursor"],
    [{ cursor: { startedAt: "2026-12-18T00:00:00.000Z", id: 0 } }, "cursor"],
  ])("rejects invalid %o", (input, field) => {
    const error = (() => { try { parseDateFilter(input); } catch (caught) { return caught as Error & { code: string }; } })();
    expect(error?.code).toBe("INVALID_ARGUMENT");
    expect(error?.message.toLocaleLowerCase().replaceAll(" ", "")).toContain(field.toLocaleLowerCase());
  });
});
