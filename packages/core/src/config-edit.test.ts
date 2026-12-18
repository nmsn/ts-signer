import { describe, expect, it } from "vitest";
import { parseChatTargets, mergeChatSelection, createDefaultChat } from "./config-edit.js";
import type { SignChat } from "./config.js";

describe("chat configuration editing", () => {
  it("parses and deduplicates chat ids and usernames", () => {
    expect(parseChatTargets("123, @Daily_Bot; -1001234567890 @daily_bot")).toEqual([
      { id: 123 },
      { id: "@Daily_Bot" },
      { id: -1001234567890 },
    ]);
  });

  it("rejects chat ids outside the safe integer range", () => {
    expect(() => parseChatTargets("9007199254740992")).toThrow(/safe integer/);
  });

  it("keeps existing chat settings and applies defaults only to newly selected chats", () => {
    const existing: SignChat = {
      chat_id: -1001234567890,
      name: "Existing",
      enabled: false,
      delete_after: 30,
      action_interval: 4,
      actions: [{ type: "send_text", text: "/custom" }],
    };

    const merged = mergeChatSelection({
      existing: [existing],
      selected: [
        { id: "@new_bot", name: "New bot" },
        { id: -1001234567890, name: "Changed label" },
      ],
      createChat: (target) =>
        createDefaultChat(target, {
          actions: [{ type: "send_text", text: "签到" }],
          deleteAfter: 10,
        }),
    });

    expect(merged).toEqual([
      {
        chat_id: "@new_bot",
        name: "New bot",
        enabled: true,
        delete_after: 10,
        action_interval: 1,
        actions: [{ type: "send_text", text: "签到" }],
      },
      existing,
    ]);
  });
});
