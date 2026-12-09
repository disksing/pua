import { expect, it } from "vitest";
import type { ConversationBlock } from "../../src/components/models";
import { timelineSections } from "../../src/components/shared-chat-timeline";

it("keeps Turns with their Generation when markers coincide or Turn times overlap", () => {
  const time = (seconds: number) => new Date(seconds * 1000).toISOString();
  const blocks: ConversationBlock[] = [33, 32, 31].map(number => {
    const id = `gen-${number}`;
    const generation = { generation: number, generationId: id, title: id, status: "idle",
      createdAt: time(number === 31 ? 1 : 2), updatedAt: time(5) };
    return { key: `${id}:turn`, kind: "turn", generation, turn: {
      turnId: "turn", reference: `${id}-ref`, generation, startedAt: time(4), closed: true,
      status: "completed", durationMs: 0, eventCount: 1, toolEventCount: 0, startEventId: 1, lastEventId: 1,
    } };
  });
  const messages = [0, 1, 2].map(second => ({ id: String(second), role: "user", text: "message", createdAt: time(second) }));
  const sections = timelineSections(messages, blocks);
  expect(sections.map(section => [section.key, section.rows.map(row => row.key)])).toEqual([
    ["before-generations", ["message:0"]],
    ["generation:gen-31", ["message:1", "gen-31:turn"]],
    ["generation:gen-32", ["gen-32:turn"]],
    ["generation:gen-33", ["message:2", "gen-33:turn"]],
  ]);
});
