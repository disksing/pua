import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

const now = "2026-08-10T12:00:00Z";

interface Harness {
  inputBodies: Array<Record<string, unknown>>;
  taskBodies: Array<Record<string, unknown>>;
  settingsBodies: Array<Record<string, unknown>>;
  uploadNames: string[];
  streamRequests: string[];
  treeRequests: number;
  agentsBodies: Array<Record<string, unknown>>;
  uiStateBodies: Array<Record<string, unknown>>;
  steeredMessageIds: string[];
  schedulerBodies: Array<{ method: string; path: string; body?: Record<string, unknown> }>;
  bindingBodies: Array<Record<string, unknown>>;
  resourceStateBodies: Array<{ method: string; path: string; body?: Record<string, unknown> }>;
  markdownBodies: Array<{ path: string; content: string; expectedContentHash: string }>;
  finishTurn: () => void;
}


const longDetailBody = Array.from({ length: 60 }, (_, index) => `Stable detail paragraph ${index + 1}.`).join("\n\n");

const project = {
  id: "project1",
  type: "project",
  title: "Migration project",
  path: "project1-migration",
  archived: false,
  children: [
    {
      id: "project1.task1",
      type: "task",
      title: "Infrastructure task",
      path: "project1-migration/task1-infrastructure",
      archived: false,
      state: "not_started",
    },
    {
      id: "project1.task2",
      type: "task",
      title: "Follow-up task",
      path: "project1-migration/task2-follow-up",
      archived: false,
      state: "not_started",
    },
  ],
};

type MockProject = typeof project;
type MockTask = MockProject["children"][number];
type MockResource = MockProject | MockTask;
const schedulerResource = {
  id: "scheduler",
  type: "scheduler",
  title: "Scheduler",
  path: "scheduler",
  archived: false,
  agentBinding: { kind: "profile", name: "fast" },
};

function resourceDetail(resource: MockResource) {
  const resourceReference = resource.id === "project1.task1" ? "\n\nRelated: [[project1.task2]]." : "";
  return {
    ...resource,
    files: [
      { name: "spec.md", path: `${resource.path}/spec.md`, content: `# ${resource.title}\n\nBaseline content with a stable selection target.${resourceReference}\n\n${longDetailBody}`, contentHash: `${resource.id}-brief-v1` },
    ],
    artifacts: [{ name: "notes.md", path: `${resource.path}/artifacts/notes.md`, type: "file", size: 24 }],
    repos: resource.type === "task" ? [{ name: "pua", worktreePath: `${resource.path}/worktree/pua`, branch: "topic", targetBranch: "master" }] : [],
  };
}

function detail(id: string) {
  const resource = id === project.id ? project : project.children.find((item) => item.id === id);
  if (!resource) throw new Error(`unknown resource ${id}`);
  return resourceDetail(resource);
}

function historyEvents(generationId: string) {
  return Array.from({ length: 32 }, (_, index) => ({
    id: index + 33,
    time: `2026-08-10T12:${String(index).padStart(2, "0")}:00Z`,
    type: index % 2 === 0 ? "message.input" : "message.assistant.delta",
    sessionId: "agenthub-session-1",
    turnId: `turn-${index}`,
    data: {
      text: `${generationId} baseline message ${index + 1}`,
      ...(index % 2 === 0 ? { role: "user", sender: { name: "Test User" } } : {}),
    },
  }));
}

function historyTurns(generationId: string) {
  return historyEvents(generationId).map((event) => ({
    id: event.turnId, turnId: event.turnId, status: "completed", closed: true,
    startEventId: event.id, endEventId: event.id, firstEventId: event.id, lastEventId: event.id,
    items: [{
      type: "message", role: event.type === "message.input" ? "user" : "assistant",
      sender: event.data.sender, text: event.data.text, startEventId: event.id, endEventId: event.id,
      startedAt: event.time, endedAt: event.time, durationMs: 0, count: 1,
    }],
  }));
}

type ConversationFixture = "default" | "narrow-layout";

const resourceGeneration = {
  generation: 1, generationId: "gen-1", title: "Infrastructure task", status: "idle",
  agentName: "test-agent", createdAt: now, updatedAt: now,
};

function narrowLayoutTurn() {
  const startedAt = "2026-08-10T12:00:00Z";
  const longToken = "narrow-layout-token-".repeat(18);
  const codeLine = "0123456789abcdef".repeat(24);
  const items = [
    { type: "message", role: "user", sender: { name: "Test User" }, text: "An ordinary message must stay inside the narrow chat column.", startEventId: 1, endEventId: 1, startedAt, endedAt: startedAt },
    { type: "message", role: "assistant", text: "## Rich text\n\nThis message has **bold text**, a list, and a safe [link](https://example.com).", startEventId: 2, endEventId: 2, startedAt, endedAt: startedAt },
    { type: "message", role: "assistant", text: `Long token: ${longToken}`, startEventId: 3, endEventId: 3, startedAt, endedAt: startedAt },
    { type: "message", role: "assistant", text: `| Field | Value |\n| --- | --- |\n| token | ${longToken} |`, startEventId: 4, endEventId: 4, startedAt, endedAt: startedAt },
    { type: "message", role: "assistant", text: ["Code block keeps its own local horizontal scroll:", "", "```text", codeLine, "```"].join("\n"), startEventId: 5, endEventId: 5, startedAt, endedAt: startedAt },
    { type: "thinking", count: 1, startEventId: 6, endEventId: 6, startedAt, endedAt: startedAt },
    { type: "tool", count: 2, startEventId: 7, endEventId: 7, startedAt, endedAt: startedAt },
  ];
  return {
    id: "turn-narrow-layout", turnId: "turn-narrow-layout", status: "completed", closed: true,
    startEventId: 1, endEventId: 7, firstEventId: 1, lastEventId: 7, items,
  };
}

function conversationTurns(fixture: ConversationFixture) {
  return fixture === "narrow-layout" ? [narrowLayoutTurn()] : historyTurns("gen-1");
}

function resourceTurnSummaries(fixture: ConversationFixture = "default") {
  return conversationTurns(fixture).map((turn) => ({
    reference: `ref-${turn.turnId}`, turnId: turn.turnId, status: turn.status, closed: turn.closed,
    startedAt: turn.items[0].startedAt, durationMs: 0, triggerPreview: turn.items[0].text,
    eventCount: turn.items.length, toolEventCount: turn.items.filter((item) => item.type === "tool").length, startEventId: turn.startEventId, lastEventId: turn.lastEventId,
    endEventId: turn.endEventId, generation: resourceGeneration,
  }));
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function openProjectTaskWizard(page: Page) {
  const row = page.locator("#projectTree > .resource-row").first();
  await row.getByRole("button", { name: /^Actions for / }).click();
  await row.getByRole("button", { name: "New Task", exact: true }).click();
}

function mockSystemInfo(workspaces: Array<{ name: string; path: string }>) {
  return {
    pua: {
      address: "127.0.0.1", port: "4936", configPath: "/tmp/pua/serve.json", workspaces,
      buildBranch: "master", buildCommit: "pua-commit",
    },
    agentHub: {
      mode: "embedded", address: "127.0.0.1", port: "4936", endpoint: "http://127.0.0.1:4936/agenthub",
      connected: true, compatible: true, version: "hub-commit", error: "",
      paths: { config: "/tmp/agenthub/config.json", sessions: "/tmp/agenthub/sessions", archive: "/tmp/agenthub/sessions/Archive", logs: "/tmp/agenthub/logs" },
    },
  };
}

async function installMockApi(page: Page, lastResourceId = "project1.task1", withWaitingMessage = false, initialTurnRunning = false, startWithoutRuntime = false, extraAgents: string[] = [], initialIdleStatus: "idle" | "idle-suspended" = "idle", settingsRefreshDelayMs = 0, conversationFixture: ConversationFixture = "default"): Promise<Harness> {
  const harness: Harness = { inputBodies: [], taskBodies: [], settingsBodies: [], uploadNames: [], streamRequests: [], treeRequests: 0, agentsBodies: [], uiStateBodies: [], steeredMessageIds: [], schedulerBodies: [], bindingBodies: [], resourceStateBodies: [], markdownBodies: [], finishTurn: () => undefined };
  let waitingMessages = withWaitingMessage ? [{ messageId: "msg-waiting", resourceId: "project1.task1", text: "Review the mailbox change now", status: "waiting", acceptedAt: now, requestedMode: "enqueue", actualMode: "enqueue" }] : [];
  const resourceStates: Record<string, { readTurnNumber?: number }> = {};
  let runtimeExists = !startWithoutRuntime;
  let turnRunning = initialTurnRunning;
  let turnNumber = initialTurnRunning ? 1 : 0;
  let completedTurnNumber = 0;
  harness.finishTurn = () => {
    if (!turnRunning) return;
    turnRunning = false;
    completedTurnNumber = turnNumber;
  };
  let createdProject: MockProject | null = null;
  let createdTask: MockTask | null = null;
  let scheduleSequence = 0;
  let savedTaskBrief: { content: string; contentHash: string } | null = null;
  let users = [{ version: 1, name: "User", preference: "" }];
  let schedulerConfig = {
    schemaVersion: 1,
    agentBinding: { kind: "profile" as const, name: "fast" },
    wakeIntervalMinutes: 30,
    conditionMaxChars: 128,
    descriptionMaxChars: 32,
    schedules: [] as Array<{
      id: string;
      description: string;
      condition: string;
      target: string;
      createdAt: string;
      updatedAt: string;
    }>,
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (path === "/api/workspaces" && method === "GET") {
      return json(route, {
        version: 3,
        activeId: "ws-test",
        workspaces: [{ id: "ws-test", name: "Isolated E2E", path: "/tmp/pua-e2e" }],
        agentProfiles: [{ key: "default", agentName: "test-agent" }, { key: "fast", agentName: "test-agent" }, { key: "review", agentName: "other-agent" }],
      });
    }
    if (path === "/api/settings/system" && method === "GET") {
      return json(route, mockSystemInfo([{ name: "Isolated E2E", path: "/tmp/pua-e2e" }]));
    }
    if (path === "/api/doctor") {
      if (method === "POST") return route.fulfill({ status: 202 });
      return json(route, { checkedAt: now, checking: false, complete: true, summary: { errors: 0, warnings: 0 }, workspaces: [] });
    }
    if (path === "/api/settings/agenthub") {
      if (method === "PUT") {
        harness.settingsBodies.push(request.postDataJSON());
        return json(route, {});
      }
      if (settingsRefreshDelayMs) await new Promise((resolve) => setTimeout(resolve, settingsRefreshDelayMs));
      return json(route, {
        mode: "embedded",
        configuredEndpoint: "http://127.0.0.1:4936/agenthub",
        config: { agentProfiles: [{ key: "default", agentName: "test-agent" }, { key: "fast", agentName: "test-agent" }, { key: "review", agentName: "other-agent" }] },
        connected: true,
        compatible: true,
        catalog: {
          providers: [{ id: "test", name: "Test Provider" }],
          agents: ["test-agent", "other-agent", ...extraAgents].map((name) => ({ name, providerId: "test", available: true })),
          probes: [],
        },
      });
    }
    if (path === "/api/settings" && method === "GET") {
      return json(route, {
        version: 3,
        activeId: "ws-test",
        workspaces: [{ id: "ws-test", name: "Isolated E2E", path: "/tmp/pua-e2e" }],
      });
    }
    if (path === "/api/workspaces/ws-test/cards" && method === "GET") return json(route, []);
    if (path === "/api/workspaces/ws-test/users") {
      if (method === "POST") {
        const name = String((request.postDataJSON() as { name?: string }).name || "");
        if (!users.some((user) => user.name === name)) users = [...users, { version: 1, name, preference: "" }];
        return json(route, users.find((user) => user.name === name));
      }
      if (method === "GET") return json(route, { users });
    }
    const userMatch = path.match(/^\/api\/workspaces\/ws-test\/users\/([A-Za-z0-9_-]+)$/);
    if (userMatch && method === "PUT") {
      const name = userMatch[1];
      const preference = String((request.postDataJSON() as { preference?: string }).preference || "");
      users = users.map((user) => user.name === name ? { ...user, preference } : user);
      return json(route, users.find((user) => user.name === name));
    }
    if (userMatch && method === "DELETE") {
      users = users.filter((user) => user.name !== userMatch[1]);
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/workspaces/ws-test/ui-state") {
      if (method === "PUT") {
        harness.uiStateBodies.push(request.postDataJSON());
        return json(route, {});
      }
      return json(route, {
        version: 1,
        expandedProjects: ["project1"],
        lastResourceId,
        projectOrder: [],
        taskOrder: {},
      });
    }
    if (path === "/api/workspaces/ws-test/tree") {
      harness.treeRequests += 1;
      const tasks = [...project.children, ...(createdTask ? [createdTask] : [])];
      const projectSnapshot = {
        ...project,
        userState: resourceStates[project.id],
        children: tasks.map((resource) => resource.id === "project1.task1" ? {
          ...resource,
          state: turnRunning ? "in_progress" : resource.state,
          userState: resourceStates[resource.id],
          latestTurnNumber: completedTurnNumber,
          unreadCount: Math.max(0, completedTurnNumber - Number(resourceStates[resource.id]?.readTurnNumber || 0)),
          ...(runtimeExists ? { runtime: { generation: 1, generationId: "gen-1", status: turnRunning ? "running" : initialIdleStatus, agentName: "test-agent", updatedAt: now, resumable: initialIdleStatus === "idle-suspended", turnNumber, activeTurn: turnRunning } } : {}),
        } : { ...resource, userState: resourceStates[resource.id], latestTurnNumber: 0, unreadCount: 0 }),
      };
      return json(route, {
        root: "/tmp/pua-e2e",
        workspace: { id: "workspace", type: "workspace", title: "Isolated E2E", path: ".", archived: false, latestTurnNumber: 0, unreadCount: 0 },
        scheduler: { ...schedulerResource, scheduler: schedulerConfig },
        projects: [projectSnapshot, ...(createdProject ? [{ ...createdProject, userState: resourceStates[createdProject.id] }] : [])],
        wiki: { exists: true, entries: [
          { name: "index.md", path: "wiki/index.md", type: "file", size: 28 },
          { name: "link-preview.md", path: "wiki/link-preview.md", type: "file", size: 28 },
        ] },
      });
    }
    const readMatch = path.match(/^\/api\/workspaces\/ws-test\/resources\/(.+)\/read$/);
    if (readMatch && method === "PUT") {
      const resourceId = decodeURIComponent(readMatch[1]);
      const body = request.postDataJSON() as { throughTurnNumber?: number };
      const current = resourceStates[resourceId] || {};
      resourceStates[resourceId] = { ...current, readTurnNumber: Math.max(Number(current.readTurnNumber || 0), Number(body.throughTurnNumber || 0)) };
      harness.resourceStateBodies.push({ method, path, body });
      return json(route, resourceStates[resourceId]);
    }
    if (path === "/api/workspaces/ws-test/scheduler" && method === "GET") {
      return json(route, schedulerConfig);
    }
    if (path === "/api/workspaces/ws-test/scheduler" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      harness.schedulerBodies.push({ method, path, body });
      scheduleSequence += 1;
      const schedule = {
        id: `schedule-${String(scheduleSequence).padStart(24, "0")}`,
        description: String(body.description || ""),
        condition: String(body.condition || ""),
        target: String(body.target || ""),
        createdAt: now,
        updatedAt: now,
      };
      schedulerConfig = { ...schedulerConfig, schedules: [...schedulerConfig.schedules, schedule] };
      return json(route, schedule, 201);
    }
    if (path === "/api/workspaces/ws-test/scheduler/settings" && method === "PUT") {
      const body = request.postDataJSON() as Record<string, unknown>;
      harness.schedulerBodies.push({ method, path, body });
      schedulerConfig = {
        ...schedulerConfig,
        agentBinding: body.agentBinding as typeof schedulerConfig.agentBinding,
        wakeIntervalMinutes: Number(body.wakeIntervalMinutes),
        conditionMaxChars: Number(body.conditionMaxChars ?? schedulerConfig.conditionMaxChars),
        descriptionMaxChars: Number(body.descriptionMaxChars ?? schedulerConfig.descriptionMaxChars),
      };
      return json(route, schedulerConfig);
    }
    const scheduleMutation = path.match(/^\/api\/workspaces\/ws-test\/scheduler\/(schedule-[0-9]+)$/);
    if (scheduleMutation && method === "PUT") {
      const body = request.postDataJSON() as Record<string, unknown>;
      harness.schedulerBodies.push({ method, path, body });
      const index = schedulerConfig.schedules.findIndex((schedule) => schedule.id === scheduleMutation[1]);
      schedulerConfig = {
        ...schedulerConfig,
        schedules: schedulerConfig.schedules.map((schedule, scheduleIndex) => scheduleIndex === index ? {
          ...schedule,
          description: body.description === undefined ? schedule.description : String(body.description),
          condition: body.condition === undefined ? schedule.condition : String(body.condition),
          target: body.target === undefined ? schedule.target : String(body.target),
          updatedAt: now,
        } : schedule),
      };
      return json(route, schedulerConfig.schedules[index]);
    }
    if (scheduleMutation && method === "DELETE") {
      harness.schedulerBodies.push({ method, path });
      const removed = schedulerConfig.schedules.find((schedule) => schedule.id === scheduleMutation[1]);
      schedulerConfig = { ...schedulerConfig, schedules: schedulerConfig.schedules.filter((schedule) => schedule.id !== scheduleMutation[1]) };
      return json(route, removed);
    }
    const statusMatch = path.match(/^\/api\/workspaces\/ws-test\/resources\/(.+)\/status$/);
    if (statusMatch && method === "GET") {
      const resourceId = decodeURIComponent(statusMatch[1]);
      const visible = waitingMessages.filter((message) => message.resourceId === resourceId);
      return json(route, {
        resourceId, sessionState: "working", exists: true, archived: false, acceptsMessages: true,
        canSteerWaiting: true, waitingMessages: visible, messages: { waiting: visible.length },
        ...(resourceId === "project1.task1" ? {
          generation: { generation: 1, generationId: "gen-1", status: turnRunning ? "running" : "idle" },
          session: { id: "session-1", state: turnRunning ? "running" : "idle", ...(turnRunning ? { currentTurnId: "turn-stream" } : {}) },
        } : {}),
      });
    }
    const steerMatch = path.match(/^\/api\/workspaces\/ws-test\/messages\/(.+)\/steer$/);
    if (steerMatch && method === "POST") {
      const messageId = decodeURIComponent(steerMatch[1]);
      harness.steeredMessageIds.push(messageId);
      waitingMessages = waitingMessages.filter((message) => message.messageId !== messageId);
      return json(route, { messageId, status: "delivered", actualMode: "steer" });
    }
    const historyTurnDetailMatch = path.match(/^\/api\/workspaces\/ws-test\/resources\/project1\.task1\/history\/turns\/(.+)$/);
    if (historyTurnDetailMatch && method === "GET") {
      const reference = decodeURIComponent(historyTurnDetailMatch[1]);
      const summaries = resourceTurnSummaries(conversationFixture);
      const summary = summaries.find((turn) => turn.reference === reference);
      if (!summary) return json(route, { error: "turn not found" }, 404);
      const source = conversationTurns(conversationFixture).find((turn) => turn.turnId === summary.turnId)!;
      return json(route, { turn: summary, items: source.items, latestEventId: 64 });
    }
    if (path === "/api/workspaces/ws-test/resources/project1.task1/history/turns" && method === "GET") {
      if (url.searchParams.has("cursor")) {
        const summary = {
          reference: "ref-turn-older", turnId: "turn-older", status: "completed", closed: true,
          startedAt: now, durationMs: 0, triggerPreview: "gen-1 older history", eventCount: 2, toolEventCount: 0,
          startEventId: 1, lastEventId: 32, endEventId: 32, generation: resourceGeneration,
        };
        return json(route, { resourceId: "project1.task1", segments: [{ generation: resourceGeneration, turns: [summary] }], page: { limit: 20, hasMore: false } });
      }
      return json(route, { resourceId: "project1.task1", segments: [{ generation: resourceGeneration, turns: resourceTurnSummaries(conversationFixture) }], page: { limit: 20, nextCursor: "older", hasMore: true } });
    }
    if (path === "/api/workspaces/ws-test/resources/project1.task1/stream" && method === "GET") {
      harness.streamRequests.push("project1.task1");
      const frame = {
        schema: "agenthub.semantic-events.v1", cursor: 100, mode: "replace",
        source: { eventId: 100, time: now, type: "message.assistant.delta", sessionId: "session-1", turnId: "turn-stream" },
        events: [{ id: "sem_100_0", sourceEventId: 100, index: 0, time: now, type: "message.assistant.delta", sessionId: "session-1", turnId: "turn-stream", data: { text: "SSE update for project1.task1" } }],
      };
      return route.fulfill({ status: 200, contentType: "text/event-stream", headers: { "cache-control": "no-cache" }, body: `id: 100\ndata: ${JSON.stringify(frame)}\n\n` });
    }
    if (path === "/api/workspaces/ws-test/resources/project1.task1/messages" && method === "POST") {
      harness.inputBodies.push(request.postDataJSON());
      runtimeExists = true;
      if (!turnRunning) turnNumber += 1;
      turnRunning = true;
      return json(route, { status: "delivered", messageId: "msg-e2e" });
    }
    const resourceMessagesMatch = path.match(/^\/api\/workspaces\/ws-test\/resources\/(.+)\/messages$/);
    if (resourceMessagesMatch && method === "POST") {
      harness.inputBodies.push({ resourceId: decodeURIComponent(resourceMessagesMatch[1]), ...request.postDataJSON() });
      return json(route, { status: "delivered", messageId: "msg-e2e" });
    }
    if (path === "/api/workspaces/ws-test/resources/project1.task1/uploads" && method === "POST") {
      const multipart = request.postData() || "";
      const name = multipart.match(/filename="([^"]+)"/)?.[1] || "upload.txt";
      harness.uploadNames.push(name);
      return json(route, { name, path: `artifacts/upload/${name}` }, 201);
    }
    const emptyHistoryMatch = path.match(/^\/api\/workspaces\/ws-test\/resources\/(.+)\/history\/turns$/);
    if (emptyHistoryMatch && method === "GET") return json(route, { resourceId: decodeURIComponent(emptyHistoryMatch[1]), segments: [], page: { limit: 20, hasMore: false } });
    const bindingMatch = path.match(/^\/api\/workspaces\/ws-test\/resources\/(.+)\/agent-binding$/);
    if (bindingMatch && method === "PUT") {
      harness.bindingBodies.push(request.postDataJSON());
      return json(route, { agentBinding: request.postDataJSON() });
    }
    const markdownSaveMatch = path.match(/^\/api\/workspaces\/ws-test\/resources\/(.+)\/spec$/);
    if (markdownSaveMatch && method === "PUT") {
      const resourceId = decodeURIComponent(markdownSaveMatch[1]);
      const body = request.postDataJSON() as { content: string; expectedContentHash: string };
      const filePath = url.searchParams.get("path") || "";
      harness.markdownBodies.push({ path: filePath, content: body.content, expectedContentHash: body.expectedContentHash });
      if (resourceId !== "project1.task1" || body.expectedContentHash !== (savedTaskBrief?.contentHash || "project1.task1-brief-v1")) return json(route, { error: "Markdown file changed on disk" }, 409);
      savedTaskBrief = { content: body.content, contentHash: `task-brief-saved-${harness.markdownBodies.length}` };
      return json(route, { path: filePath, name: "spec.md", content: savedTaskBrief.content, contentHash: savedTaskBrief.contentHash, size: savedTaskBrief.content.length });
    }
    const resourceMatch = path.match(/^\/api\/workspaces\/ws-test\/resources\/(.+)$/);
    if (resourceMatch) {
      if (decodeURIComponent(resourceMatch[1]) === "scheduler") {
        return json(route, {
          ...schedulerResource,
          scheduler: schedulerConfig,
          files: [
            { name: "scheduler.md", path: "scheduler/scheduler.md", content: "# Scheduler context\n", contentHash: "scheduler-context-v1" },
            { name: "AGENTS.md", path: "scheduler/AGENTS.md", content: "# Scheduler guidance\n", contentHash: "scheduler-agents-v1" },
          ],
          artifacts: [],
          repos: [],
        });
      }
      const resourceId = decodeURIComponent(resourceMatch[1]);
      // Chat and runtime subpaths are not resource documents. Returning 404
      // avoids failing the route handler while the details UI still loads.
      if (resourceId.includes("/")) return json(route, { error: "not found" }, 404);
      const value = createdProject?.id === resourceId
        ? resourceDetail(createdProject)
        : createdTask?.id === resourceId
          ? resourceDetail(createdTask)
          : detail(resourceId);
      if (resourceId === "project1.task1" && savedTaskBrief) {
        value.files[0] = { ...value.files[0], content: savedTaskBrief.content, contentHash: savedTaskBrief.contentHash };
      }
      return json(route, value);
    }
    if (path === "/api/workspaces/ws-test/files") {
      const filePath = url.searchParams.get("path") || "";
      if (method === "PUT") {
        const body = request.postDataJSON();
        harness.agentsBodies.push(body);
        return json(route, { path: "AGENTS.md", name: "AGENTS.md", content: String(body.content || ""), contentHash: "agents-saved" });
      }
      if (filePath === "AGENTS.md") return json(route, { path: "AGENTS.md", name: "AGENTS.md", content: "Workspace guidance", contentHash: "agents-v1" });
      if (filePath.startsWith("wiki/")) return json(route, { path: filePath, name: filePath.split("/").pop(), content: "# Workspace Wiki\n\nStable wiki content.", contentHash: "wiki-v1" });
      const documentCandidates: MockResource[] = [project, ...project.children];
      if (createdProject) documentCandidates.push(createdProject);
      if (createdTask) documentCandidates.push(createdTask);
      const documentFile = documentCandidates
        .map((resource) => ({ resource, file: resourceDetail(resource).files[0] }))
        .find(({ file }) => file.path === filePath)?.file;
      if (documentFile) {
        const file = documentFile.path === "project1-migration/task1-infrastructure/spec.md" && savedTaskBrief
          ? { ...documentFile, content: savedTaskBrief.content, contentHash: savedTaskBrief.contentHash }
          : documentFile;
        return json(route, file);
      }
      return json(route, { path: filePath, name: filePath.split("/").pop(), content: `# Preview\n\nContent for ${filePath}\n\n${longDetailBody}`, contentHash: `hash-${filePath}` });
    }
    if (path === "/api/workspaces/ws-test/diff") return json(route, { path: url.searchParams.get("path"), branch: "topic", base: "master", diff: "diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+detail diff\n", hasChanges: true });
    if (path === "/api/workspaces/ws-test/projects" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      createdProject = {
        id: "project2",
        type: "project",
        title: String(body.description || "Created project"),
        path: "project2-created-project",
        archived: false,
        children: [],
      };
      return json(route, createdProject, 201);
    }
    if (path === "/api/workspaces/ws-test/tasks" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      harness.taskBodies.push(body);
      createdTask = {
        id: "project1.task3",
        type: "task",
        title: String(body.title || "Created task"),
        path: "project1-migration/task3-created-from-baseline",
        archived: false,
        state: "not_started",
      };
      return json(route, createdTask, 201);
    }
    return json(route, { error: `Unhandled mock request: ${method} ${path}` }, 500);
  });
  return harness;
}

interface ShellHarness {
  uiStateBodies: Array<{ workspaceId: string; body: Record<string, unknown> }>;
  failNextUIStateSave(): void;
}

async function installShellMockApi(page: Page): Promise<ShellHarness> {
  let failNextSave = false;
  const uiStateBodies: ShellHarness["uiStateBodies"] = [];
  const uiStates: Record<string, Record<string, unknown>> = {
    "ws-a": { version: 1, expandedProjects: ["project1"], lastResourceId: "project1.task1", projectOrder: [], taskOrder: {} },
    "ws-b": { version: 1, expandedProjects: ["project2"], lastResourceId: "project2.task1", projectOrder: [], taskOrder: {} },
  };
  const trees = {
    "ws-a": { root: "/tmp/ws-a", projects: [project], wiki: { exists: false, entries: [] } },
    "ws-b": {
      root: "/tmp/ws-b",
      projects: [{ id: "project2", type: "project", title: "Second workspace project", path: "project2", archived: false, children: [{ id: "project2.task1", type: "task", title: "Second workspace task", path: "project2/task1", archived: false }] }],
      wiki: {
        exists: true,
        entries: [
          { name: "index.md", path: "wiki/index.md", type: "file", size: 147 },
          { name: "link-preview.md", path: "wiki/link-preview.md", type: "file", size: 102 },
        ],
      },
    },
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (path === "/api/workspaces") {
      return json(route, { version: 3, activeId: "ws-a", workspaces: [{ id: "ws-a", name: "Workspace A", path: "/tmp/ws-a" }, { id: "ws-b", name: "Workspace B", path: "/tmp/ws-b" }], agentProfiles: [] });
    }
    if (path === "/api/doctor") {
      if (method === "POST") return route.fulfill({ status: 202 });
      return json(route, { checking: false, complete: true, summary: { errors: 0, warnings: 0 }, workspaces: [] });
    }
    if (path === "/api/settings/agenthub") {
      return json(route, { config: { agentProfiles: [] }, connected: false, compatible: false, catalog: { providers: [], agents: [], probes: [] } });
    }
    if (path === "/api/settings/system" && method === "GET") {
      return json(route, mockSystemInfo([{ name: "Workspace A", path: "/tmp/ws-a" }, { name: "Workspace B", path: "/tmp/ws-b" }]));
    }
    if (/^\/api\/workspaces\/ws-[ab]\/users$/.test(path)) {
      if (method === "POST") return json(route, { version: 1, name: "User", preference: "" });
      return json(route, { users: [{ version: 1, name: "User", preference: "" }] });
    }
    const uiStateMatch = path.match(/^\/api\/workspaces\/(ws-[ab])\/ui-state$/);
    if (uiStateMatch) {
      const workspaceId = uiStateMatch[1];
      if (method === "PUT") {
        const body = request.postDataJSON() as Record<string, unknown>;
        uiStateBodies.push({ workspaceId, body });
        if (failNextSave) {
          failNextSave = false;
          return json(route, { error: "ui state save failed" }, 500);
        }
        uiStates[workspaceId] = body;
        return json(route, body);
      }
      return json(route, uiStates[workspaceId]);
    }
    const treeMatch = path.match(/^\/api\/workspaces\/(ws-[ab])\/tree$/);
    if (treeMatch) return json(route, trees[treeMatch[1] as keyof typeof trees]);
    const statusMatch = path.match(/^\/api\/workspaces\/(ws-[ab])\/resources\/(.+)\/status$/);
    if (statusMatch) return json(route, { resourceId: decodeURIComponent(statusMatch[2]), sessionState: "idle", exists: true, archived: false, acceptsMessages: true, canSteerWaiting: false, waitingMessages: [], messages: { waiting: 0 } });
    const historyMatch = path.match(/^\/api\/workspaces\/(ws-[ab])\/resources\/(.+)\/history\/turns$/);
    if (historyMatch) return json(route, { resourceId: decodeURIComponent(historyMatch[2]), segments: [], page: { limit: 20, hasMore: false } });
    const detailMatch = path.match(/^\/api\/workspaces\/(ws-[ab])\/resources\/(.+)$/);
    if (detailMatch) {
      const id = decodeURIComponent(detailMatch[2]);
      const all = Object.values(trees).flatMap((tree) => tree.projects.flatMap((item) => [item, ...(item.children || [])]));
      const resource = all.find((item) => item.id === id);
      if (!resource) return json(route, { error: "not found" }, 404);
      return json(route, {
        ...resource,
        files: [{ name: "spec.md", path: `${resource.path}/spec.md`, content: `# ${resource.title}`, contentHash: `${id}-v1` }],
        artifacts: [], repos: [],
      });
    }
    if (/^\/api\/workspaces\/ws-[ab]\/files$/.test(path)) {
      const filePath = url.searchParams.get("path") || "";
      if (filePath.startsWith("wiki/")) {
        return json(route, { path: filePath, name: filePath.split("/").pop(), content: "# Workspace Wiki\n\nStable wiki content.", contentHash: "wiki-v1" });
      }
      return json(route, { path: "AGENTS.md", name: "AGENTS.md", content: "Workspace guidance", contentHash: "agents-v1" });
    }
    return json(route, { error: `Unhandled shell request: ${method} ${path}` }, 500);
  });
  return { uiStateBodies, failNextUIStateSave: () => { failNextSave = true; } };
}

test("navigates resources and creates a task through the canonical application flow", async ({ page }) => {
  const harness = await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");

  await expect(page.locator(".brand-copy span")).toHaveText("v0.1.0");
  await expect(page.getByRole("heading", { name: "Migration project", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Infrastructure task/ }).click();
  await expect(page).toHaveURL(/project1\.task1/);
  await expect(page.getByRole("heading", { name: /Infrastructure task/ }).first()).toBeVisible();
  const bindingSelector = page.getByRole("button", { name: "Binding target" });
  await bindingSelector.click();
  const bindingMenu = page.getByRole("listbox", { name: "Binding target" });
  await expect(bindingMenu.getByRole("group")).toHaveCount(2);
  await expect(bindingMenu.getByRole("option")).toHaveText([
    "default test-agent",
    "fast test-agent",
    "review other-agent",
    "test-agent default, fast",
    "other-agent review",
  ]);
  await bindingMenu.getByRole("option", { name: "other-agent review" }).click();
  await expect.poll(() => harness.bindingBodies).toEqual([{ kind: "agent", name: "other-agent" }]);
  await page.getByRole("button", { name: "Migration project", exact: true }).click();
  await openProjectTaskWizard(page);
  const createDialog = page.getByRole("dialog", { name: "Create task" });
  await createDialog.locator('input[name="title"]').fill("Created from baseline");
  await createDialog.getByRole("button", { name: "Next", exact: true }).click();
  await createDialog.locator('textarea[name="detail"]').fill("Playwright isolated task body");
  await createDialog.getByRole("button", { name: "Next", exact: true }).click();
  await createDialog.getByRole("button", { name: "Create task", exact: true }).click();

  await expect.poll(() => harness.taskBodies.length).toBe(1);
  expect(harness.taskBodies[0]).toMatchObject({
    project: "project1",
    title: "Created from baseline",
    detail: "Playwright isolated task body",
  });
  await expect(page).toHaveURL(/project1\.task3/);
  await expect(page.getByRole("heading", { name: "Created from baseline", exact: true }).first()).toBeVisible();
  await expect(page.locator("#toast")).toContainText("Task created");
});

test("opens the cached Doctor report from the brand reminder", async ({ page }) => {
  await installMockApi(page, "project1.task1");
  await page.setViewportSize({ width: 440, height: 844 });
  let refreshRequests = 0;
  await page.route("**/api/doctor", async (route) => {
    if (route.request().method() === "POST") {
      refreshRequests += 1;
      return route.fulfill({ status: 202 });
    }
    return json(route, {
      checkedAt: now,
      checking: false,
      complete: true,
      summary: { errors: 16, warnings: 0 },
      workspaces: [{
        id: "ws-test",
        name: "Isolated E2E",
        path: "/tmp/pua-e2e",
        report: {
          complete: true,
          summary: { errors: 12, warnings: 0 },
          issues: Array.from({ length: 12 }, (_, index) => ({
            severity: "error",
            code: index === 0 ? "agents_managed_section_modified" : `workspace_problem_${index}`,
            message: index === 0 ? "PUA managed AGENTS.md section has been modified" : `Workspace problem ${index}`,
            path: index === 0 ? "AGENTS.md" : `project${index}/task.md`,
            suggestion: index === 0 ? "Run pua migrate after reviewing local instructions." : "Review this workspace problem.",
          })),
        },
      }, {
        id: "ws-other",
        name: "Other Workspace",
        path: "/tmp/pua-other",
        report: {
          complete: true,
          summary: { errors: 4, warnings: 0 },
          issues: [{ severity: "error", code: "other_workspace_problem", message: "Other Workspace must stay hidden" }],
        },
      }],
    });
  });

  await page.goto("/w/ws-test/r/project1.task1");
  await expect(page.locator("#doctorButton")).toHaveAttribute("aria-label", "12 errors and 0 warnings");
  await page.locator("#mobileMenuButton").click();
  await page.locator("#mobileSidebar").evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished.catch(() => undefined))));

  const brandBand = page.locator("#mobileSidebar .brand-band");
  const brandBandBox = (await brandBand.boundingBox())!;
  expect(brandBandBox.height).toBe(56);
  const doctorButton = page.locator("#doctorButton");
  const settingsButton = page.locator("#systemSettingsButton");
  await expect(doctorButton).toHaveAttribute("title", "Workspace problems");
  await expect(doctorButton).toHaveAttribute("type", "button");
  await expect(settingsButton).toHaveAttribute("aria-label", "Settings");
  await expect(settingsButton).toHaveAttribute("title", "Settings");
  await expect(settingsButton).toHaveAttribute("type", "button");
  for (const button of [doctorButton, settingsButton]) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(brandBandBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(brandBandBox.x + brandBandBox.width + 1);
  }

  await page.locator("#doctorButton").click();
  const dialog = page.getByRole("dialog", { name: "Workspace problems" });
  await expect(dialog).toContainText("PUA managed AGENTS.md section has been modified");
  await expect(dialog).toContainText("agents_managed_section_modified");
  await expect(dialog).not.toContainText("Other Workspace must stay hidden");
  const close = dialog.getByRole("button", { name: "Close workspace problems" });
  const closeBox = (await close.boundingBox())!;
  expect(closeBox.width).toBe(44);
  expect(closeBox.height).toBe(44);
  const content = dialog.locator(".doctor-content");
  await expect.poll(() => content.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
  await content.evaluate((node) => node.scrollTo(0, node.scrollHeight));
  await expect.poll(() => content.evaluate((node) => node.scrollTop > 0)).toBe(true);
  await dialog.getByRole("button", { name: "Refresh workspace checks" }).click();
  await expect.poll(() => refreshRequests).toBe(1);

  await close.click();
  await page.locator("#mobileMenuButton").click();
  await settingsButton.click();
  await expect(page.getByRole("dialog", { name: "System Settings" })).toBeVisible();
  await expect(page.locator("body")).not.toHaveClass(/mobile-sidebar-open/);
});

test("edits Markdown source through the dialog and saves with a content hash", async ({ page }) => {
  const harness = await installMockApi(page, "project1.task1");
  await page.goto("/w/ws-test/r/project1.task1");
  const panel = page.locator("#detailsPanel");
  await panel.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "File preview" });
  const editor = dialog.locator('[data-component-owner="markdown-editor"]');
  await expect(editor.locator(".cm-editor")).toBeVisible();
  // Edit mode shows only Save; annotate controls and Done are absent.
  await expect(editor.getByRole("button", { name: "Add annotation" })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Done" })).toHaveCount(0);

  await editor.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nSaved from Playwright.\n");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => harness.markdownBodies.length).toBe(1);
  expect(harness.markdownBodies[0]).toMatchObject({
    path: "project1-migration/task1-infrastructure/spec.md",
    expectedContentHash: "project1.task1-brief-v1",
  });
  expect(harness.markdownBodies[0].content).toContain("Saved from Playwright.");
  await expect(panel.locator('[data-doc-file="spec.md"] .markdown-view')).toContainText("Saved from Playwright.");
  await dialog.getByRole("button", { name: "Close" }).click();
});

test("annotates read-only Markdown through the dialog and copies the review", async ({ page }) => {
  const harness = await installMockApi(page, "project1.task1");
  await page.goto("/w/ws-test/r/project1.task1");
  const panel = page.locator("#detailsPanel");
  await panel.getByRole("button", { name: "Annotate", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "File preview" });
  const editor = dialog.locator('[data-component-owner="markdown-editor"]');
  await expect(editor.locator(".cm-editor")).toBeVisible();
  // Annotate mode has no Save button; the document is read-only.
  await expect(editor.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);

  await editor.locator(".cm-line", { hasText: "stable selection target" }).click({ clickCount: 3 });
  const addAnnotation = editor.getByRole("button", { name: "Add annotation" });
  await expect(addAnnotation).toBeEnabled();
  await addAnnotation.click();
  await editor.getByPlaceholder("Add a comment…").fill("Clarify the expected outcome.");

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  await editor.getByRole("button", { name: "Copy annotations" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("文件：project1-migration/task1-infrastructure/spec.md");
  expect(copied).toContain("批注：Clarify the expected outcome.");
  expect(copied).not.toContain("请处理");
  expect(copied).not.toContain("以下批注");

  await editor.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("Should not be saved.");
  await expect(editor.locator(".cm-content")).not.toContainText("Should not be saved");
  await expect.poll(() => harness.markdownBodies.length).toBe(0);
  await dialog.getByRole("button", { name: "Close" }).click();
});

test("keeps workspace Markdown actions inside the mobile viewport without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockApi(page, "workspace");
  await page.goto("/w/ws-test");
  const details = page.locator("#detailsPanel");
  const editButton = details.getByRole("button", { name: "Edit", exact: true });
  const annotateButton = details.getByRole("button", { name: "Annotate", exact: true });
  await expect(editButton).toBeVisible();
  await expect(annotateButton).toBeVisible();

  // The details scroll container must not grow a horizontal scrollbar.
  const horizontalOverflow = await page.locator("#detailsContent").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(horizontalOverflow).toBeLessThanOrEqual(1);

  // Both actions stay fully inside the 390px viewport.
  for (const button of [editButton, annotateButton]) {
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  }
});

test("grows the agent binding menu to fit long agent lists", async ({ page }) => {
  const extraAgents = ["gpt-5.3-codex-spark", "gpt-5.6-sol", "kimi-k3", "grok-4.5", "gemini-3.1-pro", "gpt-5.6-luna", "pi-kimi", "deepseek-v4-pro"];
  await installMockApi(page, "project1.task1", false, false, false, extraAgents);
  await page.goto("/w/ws-test/r/project1.task1");

  const bindingSelector = page.getByRole("button", { name: "Binding target" });
  await bindingSelector.click();
  const bindingMenu = page.getByRole("listbox", { name: "Binding target" });
  await expect(bindingMenu.getByRole("option")).toHaveCount(13);

  // The menu opens upward from the bottom of the viewport and should size to
  // the space above the composer instead of a fixed 260px cap, keeping every
  // option visible without scrolling.
  const options = bindingMenu.getByRole("option");
  for (let index = 0; index < 13; index += 1) {
    await expect(options.nth(index)).toBeInViewport();
  }
  expect((await bindingMenu.boundingBox())!.height).toBeGreaterThan(260);
});

test("fits binding menu columns to the longest labels", async ({ page }) => {
  const extraAgents = ["gpt-5.3-codex-spark", "gpt-5.6-sol", "kimi-k3", "grok-4.5", "gemini-3.1-pro", "gpt-5.6-luna", "pi-kimi", "deepseek-v4-pro"];
  await installMockApi(page, "project1.task1", false, false, false, extraAgents);
  await page.goto("/w/ws-test/r/project1.task1");

  await page.getByRole("button", { name: "Binding target" }).click();
  const bindingMenu = page.getByRole("listbox", { name: "Binding target" });
  await expect(bindingMenu.getByRole("option")).toHaveCount(13);

  // Column widths are measured from the longest labels, so no label should be
  // truncated on a wide viewport. Compare the fractional text width (Range)
  // against the integer clientWidth to catch sub-pixel truncation that a
  // scrollWidth > clientWidth check would miss.
  const truncated = await bindingMenu.evaluate((menu) =>
    [...menu.querySelectorAll<HTMLElement>(".agent-binding-option-primary, .agent-binding-option-secondary")]
      .filter((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().width > el.clientWidth + 0.01;
      })
      .map((el) => el.textContent)
  );
  expect(truncated).toEqual([]);
});

test("shows the full binding menu from the settings panel", async ({ page }) => {
  const extraAgents = ["gpt-5.3-codex-spark", "gpt-5.6-sol", "kimi-k3", "grok-4.5", "gemini-3.1-pro", "gpt-5.6-luna", "pi-kimi", "deepseek-v4-pro"];
  const harness = await installMockApi(page, "project1.task1", false, false, false, extraAgents);
  await page.goto("/w/ws-test/r/project1.task1");

  await page.getByRole("tab", { name: "Settings" }).click();
  const bindingSelector = page.getByRole("button", { name: "Task Agent binding" });
  await bindingSelector.click();
  const bindingMenu = page.getByRole("listbox", { name: "Task Agent binding" });
  await expect(bindingMenu.getByRole("option")).toHaveCount(13);

  // The settings list card clips absolutely positioned content, so the menu
  // must escape it: every option stays fully visible and clickable instead of
  // only a slice showing below the row.
  const options = bindingMenu.getByRole("option");
  for (let index = 0; index < 13; index += 1) {
    await expect(options.nth(index)).toBeInViewport();
  }
  const menuBox = (await bindingMenu.boundingBox())!;
  const listBox = (await page.locator(".resource-settings-list").last().boundingBox())!;
  expect(menuBox.y + menuBox.height).toBeGreaterThan(listBox.y + listBox.height);

  await options.last().click();
  await expect.poll(() => harness.bindingBodies.length).toBe(1);
  expect(harness.bindingBodies[0]).toMatchObject({ kind: "agent", name: "deepseek-v4-pro" });
});

test("keeps the project binding menu from covering the next selector", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  const harness = await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");

  await page.getByRole("tab", { name: "Settings" }).click();
  const projectBinding = page.getByRole("button", { name: "Project Agent binding", exact: true });
  const taskBinding = page.getByRole("button", { name: "New Task default binding", exact: true });
  await expect(projectBinding).toBeVisible();
  await expect(taskBinding).toBeVisible();

  await projectBinding.click();
  const projectMenu = page.getByRole("listbox", { name: "Project Agent binding" });
  await expect(projectMenu).toBeVisible();

  const menuBox = (await projectMenu.boundingBox())!;
  const taskBox = (await taskBinding.boundingBox())!;
  const overlaps = menuBox.x < taskBox.x + taskBox.width
    && menuBox.x + menuBox.width > taskBox.x
    && menuBox.y < taskBox.y + taskBox.height
    && menuBox.y + menuBox.height > taskBox.y;
  expect(overlaps).toBe(false);

  // The next selector must receive the click and open its own menu. No
  // option from the Project Agent menu may be committed on this route.
  await taskBinding.click();
  await expect(projectMenu).toHaveCount(0);
  await expect(page.getByRole("listbox", { name: "New Task default binding" })).toBeVisible();
  expect(harness.bindingBodies).toHaveLength(0);
});

test("keeps Workspace Agent binding selectors at a mobile touch size without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installMockApi(page, "workspace");
  await page.goto("/w/ws-test");

  await page.getByRole("tab", { name: "Settings", exact: true }).click();
  const details = page.locator("#detailsPanel");
  const labels = ["Workspace Agent binding", "New Project default binding", "New Task default binding"];
  for (const label of labels) {
    const trigger = details.getByRole("button", { name: label, exact: true });
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    const box = await trigger.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(440);
  }

  const horizontalOverflow = await page.locator("#detailsContent").evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(horizontalOverflow).toBeLessThanOrEqual(1);
  const documentOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(documentOverflow).toBeLessThanOrEqual(1);
});

test("keeps Wiki file preview controls at a 44px touch size without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installMockApi(page, "workspace");
  await page.goto("/w/ws-test");

  const panel = page.locator("#detailsPanel");
  await panel.getByRole("tab", { name: "Wiki", exact: true }).click();
  const fileRow = panel.getByRole("button", { name: /link-preview\.md/ });
  await expect(fileRow).toBeVisible();
  await expect(fileRow).toHaveAttribute("type", "button");
  await fileRow.hover();

  const download = panel.getByRole("link", { name: "Download link-preview.md", exact: true });
  await expect(download).toBeVisible();
  await expect(download).toHaveAttribute("download", "link-preview.md");
  await expect(download).toHaveAttribute("title", "Download link-preview.md");
  await expect(download).toHaveAttribute("aria-label", "Download link-preview.md");
  await expect(download).toHaveAttribute("href", /download=1/);
  const downloadBox = (await download.boundingBox())!;
  expect(downloadBox.width).toBeGreaterThanOrEqual(44);
  expect(downloadBox.height).toBeGreaterThanOrEqual(44);
  expect(downloadBox.x).toBeGreaterThanOrEqual(0);
  expect(downloadBox.x + downloadBox.width).toBeLessThanOrEqual(440);
  const contentSize = await panel.locator("#detailsContent").evaluate((node) => ({
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth,
  }));
  expect(contentSize.scrollWidth).toBeLessThanOrEqual(contentSize.clientWidth);

  await fileRow.click();
  const dialog = page.getByRole("dialog", { name: "File preview" });
  await expect(dialog).toContainText("link-preview.md");
  const fullScreen = dialog.getByRole("button", { name: "Open file full screen" });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  for (const button of [fullScreen, close]) {
    await expect(button).toHaveAttribute("type", "button");
    await expect.poll(async () => (await button.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
    await expect.poll(async () => (await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(440);
  }
  await expect(fullScreen).toHaveAttribute("title", "Open file full screen");
  await expect(fullScreen).toHaveAttribute("aria-label", "Open file full screen");
  await expect(close).toHaveAttribute("title", "Close");
  await expect(close).toHaveAttribute("aria-label", "Close");

  const dialogGeometry = await dialog.evaluate((node) => ({
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth,
    clientHeight: node.clientHeight,
    scrollHeight: node.scrollHeight,
  }));
  expect(dialogGeometry.scrollWidth).toBeLessThanOrEqual(dialogGeometry.clientWidth);
  expect(dialogGeometry.scrollHeight).toBeLessThanOrEqual(dialogGeometry.clientHeight);

  const documentSize = await page.evaluate(() => ({
    body: document.body.getBoundingClientRect().width,
    html: document.documentElement.getBoundingClientRect().width,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(documentSize.body).toBe(440);
  expect(documentSize.html).toBe(440);
  expect(documentSize.scrollWidth).toBeLessThanOrEqual(documentSize.clientWidth);

  await close.click();
  await expect(dialog).toHaveCount(0);
});

test("navigates to a newly created project", async ({ page }) => {
  const harness = await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");

  await page.locator("#newProjectButton").click();
  await page.locator('#createDialogForm textarea[name="description"]').fill("Created from baseline project");
  await page.locator("#createDialogForm").getByRole("button", { name: "Create", exact: true }).click();

  await expect.poll(() => harness.treeRequests).toBeGreaterThan(1);
  await expect(page).toHaveURL(/\/w\/ws-test\/r\/project2$/);
  await expect(page.getByRole("heading", { name: "Created from baseline project", exact: true }).first()).toBeVisible();
  await expect(page.locator("#toast")).toContainText("Project created");
});

test("starts with All and keeps the current detail when Running has no results", async ({ page }) => {
  await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");

  const filter = page.getByRole("combobox", { name: "Filter projects and tasks" });
  await expect(filter).toHaveValue("all");
  await expect(page.locator("#activityResize, .attention-section")).toHaveCount(0);
  await filter.selectOption("running");
  await expect(page.locator("#projectTree")).toContainText("No running projects or tasks");
  await expect(page).toHaveURL(/\/r\/project1$/);
  await expect(page.locator("#detailsPanel")).toContainText(project.title);
  await page.locator("#treeEditButton").click();
  await expect(filter).toHaveValue("all");
  await expect(filter).toBeDisabled();
  await expect(page.locator("#projectTree")).toContainText(project.title);
  await page.locator("#treeEditButton").click();
  await expect(filter).toBeEnabled();
  await expect(filter).toHaveValue("all");
});

test("keeps workflow presentation when the Running filter matches an active Turn", async ({ page }) => {
  await installMockApi(page, "project1.task1", false, true);
  await page.goto("/w/ws-test/r/project1.task1");

  const taskRow = page.locator("#projectTree .task-item", { hasText: "Infrastructure task" });
  await expect(taskRow.locator('[data-lucide="loader-circle"]')).toHaveCount(1);
  await expect(taskRow.locator('[data-lucide="file-text"]')).toHaveCount(0);
  await expect(taskRow.locator('[data-lucide="message-square"]')).toHaveCount(0);

  await page.getByRole("combobox", { name: "Filter projects and tasks" }).selectOption("running");
  await expect(taskRow).toHaveClass(/\bactive\b/);
  await expect(taskRow.locator('[data-lucide="loader-circle"]')).toHaveCount(1);
  await expect(page.locator("#projectTree")).not.toContainText("Follow-up task");
});

test("keeps Task workflow state independent from a sleeping Session", async ({ page }) => {
  await installMockApi(page, "project1.task1", false, false, false, [], "idle-suspended");
  await page.goto("/w/ws-test/r/project1.task1");

  const taskRow = page.locator("#projectTree .task-item", { hasText: "Infrastructure task" });
  await expect(taskRow.locator('[data-lucide="circle"]')).toHaveCount(1);
  await expect(taskRow.locator('[data-lucide="file-text"]')).toHaveCount(0);
  await expect(taskRow.locator('[data-lucide="pause-circle"]')).toHaveCount(0);
  await page.getByRole("combobox", { name: "Filter projects and tasks" }).selectOption("running");
  await expect(taskRow).toHaveCount(0);
});

test("opens matched paths temporarily and retains Folder membership in Running", async ({ page }) => {
  await installMockApi(page, "project1", false, true);
  const folderId = "folder-test";
  const writes: unknown[] = [];
  await page.route("**/api/workspaces/ws-test/ui-state", async (route) => {
    if (route.request().method() === "PUT") {
      writes.push(route.request().postDataJSON());
      return route.fallback();
    }
    return json(route, { version: 1, lastResourceId: "project1", expandedProjects: [],
      taskOrder: { project1: [folderId, "project1.task2"] },
      folders: [{ id: folderId, projectId: "project1", name: "Work folder", expanded: false }],
      folderOrder: { [folderId]: ["project1.task1"] } });
  });
  await page.goto("/w/ws-test/r/project1");

  const tree = page.locator("#projectTree");
  const taskRow = tree.locator('[data-task-id="project1.task1"]');
  const folder = tree.locator(".folder-item", { hasText: "Work folder" });
  const filter = page.getByRole("combobox", { name: "Filter projects and tasks" });
  await expect(taskRow).toHaveCount(0);
  await filter.selectOption("running");
  await expect(folder).toBeVisible();
  await expect(tree.locator('.folder-task-group [data-task-id="project1.task1"]')).toBeVisible();
  await expect(taskRow).not.toHaveClass(/\bactive\b/);
  await folder.click();
  await expect(taskRow).toHaveCount(0);
  await expect(folder).toBeVisible();
  await filter.selectOption("all");
  await expect(folder).toHaveCount(0);
  expect(writes).toHaveLength(0);
});

test("updates Running as the shared tree snapshot changes", async ({ page }) => {
  await installMockApi(page, "project1.task1");
  let activeTurn = false;
  await page.route("**/api/workspaces/ws-test/tree", (route) => json(route, {
    projects: [{ ...project, children: project.children.map((task) => task.id === "project1.task1"
      ? { ...task, state: "in_progress", runtime: { activeTurn, status: activeTurn ? "waiting_approval" : "idle" } }
      : task) }],
    workspace: { id: "workspace", type: "workspace", title: "Isolated E2E" }
  }));
  await page.goto("/w/ws-test/r/project1.task1");

  const filter = page.getByRole("combobox", { name: "Filter projects and tasks" });
  const tree = page.locator("#projectTree");
  const taskRow = tree.locator('[data-task-id="project1.task1"]');
  await filter.selectOption("running");
  await expect(tree).toContainText("No running projects or tasks");
  activeTurn = true;
  await expect(taskRow).toHaveClass(/\bactive\b/, { timeout: 10_000 });
  activeTurn = false;
  await expect(taskRow).toHaveCount(0, { timeout: 10_000 });
  await expect(page).toHaveURL(/\/r\/project1\.task1$/);
  await expect(page.locator("#detailsPanel")).toContainText("Infrastructure task");
});

test.describe("Tree filters on touch layouts", () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const width of [320, 375]) {
    test(`keeps the filter and Reorder reachable at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      await installMockApi(page, "project1", false, true);
      await page.goto("/w/ws-test/r/project1");
      await page.locator("#mobileMenuButton").tap();

      const filter = page.getByRole("combobox", { name: "Filter projects and tasks" });
      const reorder = page.locator("#treeEditButton");
      for (const control of [filter, reorder]) {
        await expect(async () => {
          const box = await control.boundingBox({ timeout: 1000 });
          expect(box).not.toBeNull();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.width).toBeGreaterThanOrEqual(44);
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        }).toPass({ timeout: 5000 });
      }
      await filter.selectOption("running");
      await expect(page.locator('#projectTree [data-task-id="project1.task1"]')).toBeVisible();
      await reorder.tap();
      await expect(filter).toHaveValue("all");
      await expect(filter).toBeDisabled();
      await expect(page.locator("#mobileSidebar")).toBeVisible();
    });
  }
});

for (const viewport of [{ width: 1500, height: 800 }, { width: 440, height: 844 }]) {
  test(`pages public chat history and keeps controls visible at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installMockApi(page);
    const messages = Array.from({ length: 120 }, (_, index) => ({
      id: `m${index}`, role: "agent", text: `Paginated message ${index}: chat history`, createdAt: now,
    }));
    const requests: URL[] = [];
    let open = true;
    await page.route("**/api/workspaces/ws-test/resources/project1.task1/chat**", async route => {
      const req = route.request(), url = new URL(req.url());
      if (!["/chat", "/chat/open", "/chat/close", "/chat/read"].some(suffix => url.pathname.endsWith(suffix))) return route.fallback();
      requests.push(url);
      if (url.pathname.endsWith("/chat/close")) open = false;
      if (url.pathname.endsWith("/chat/open")) open = true;
      const limit = Number(url.searchParams.get("limit") || messages.length);
      const before = url.searchParams.get("before"), after = url.searchParams.get("after");
      let start = 0, end = messages.length;
      if (before) end = messages.findIndex(message => message.id === before);
      if (after) start = messages.findIndex(message => message.id === after) + 1;
      if (after) end = Math.min(end, start + limit);
      else start = Math.max(start, end - limit);
      return json(route, { id: "paged-chat", open, epoch: 1, unreadCount: 0, messages: messages.slice(start, end), hasOlder: start > 0, hasNewer: end < messages.length });
    });
    await page.goto("/w/ws-test/r/project1.task1");
    const scroller = page.locator("#chatTimeline");
    await expect(page.getByRole("tab").first()).toHaveText("Chat");
    await expect(page.locator("#detailsPanel #chatTimeline")).toBeVisible();
    await expect(page.locator("#agentPanel h2")).toHaveText("Workspace cards");
    if (viewport.width < 980) await expect(page.locator("#agentPanel")).toBeHidden();
    else await expect(page.locator("#agentPanel")).toBeVisible();
    const dock = page.locator(".public-chat-dock");
    const articles = scroller.locator(".public-messages article");
    await expect(articles).toHaveCount(40);
    await expect(articles.first()).toContainText("Paginated message 80:");
    expect(requests[0].searchParams.get("limit")).toBe("40");
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await expect(scroller.locator(".chat-heading")).toHaveCount(0);
    const dockBottom = () => dock.evaluate(element => element.getBoundingClientRect().bottom);
    const bottomDockY = await dockBottom();
    const beforeY = await scroller.evaluate(element => {
      element.scrollTop = 0;
      return [...element.querySelectorAll("article")].find(article => article.textContent?.includes("Paginated message 80:"))!.getBoundingClientRect().top;
    });
    await expect(articles).toHaveCount(80);
    const afterY = await articles.filter({ hasText: "Paginated message 80:" }).evaluate(element => element.getBoundingClientRect().top);
    expect(Math.abs(afterY - beforeY)).toBeLessThan(2);
    expect(Math.abs((await dockBottom()) - bottomDockY)).toBeLessThan(2);
    expect(requests.some(url => url.searchParams.get("before") === "m80")).toBe(true);
    await dock.getByRole("button", { name: "Chat options" }).click();
    await dock.getByRole("button", { name: "Close chat" }).click();
    await expect(dock.getByRole("button", { name: "Reopen chat" })).toBeVisible();
    await expect(articles).toHaveCount(80);
  });
}

for (const viewport of [{ width: 1500, height: 844 }, { width: 440, height: 820 }]) {
  test(`quotes shared Chat selections and whole Agent messages at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installMockApi(page);
    const messages = [
      { id: "chat-user-stable", role: "user", sender: "User", text: "Please quote this sentence.", createdAt: now },
      { id: "chat-agent-stable", role: "agent", sender: "Agent", text: "First line.\nSecond line extends farther right.", createdAt: now },
    ];
    const laterMessage = {
      id: "chat-later-stable", role: "agent", text: "Later message with more history.\n".repeat(40),
      createdAt: new Date(Date.parse(now) + 1000).toISOString(),
    };
    const sendRequests: string[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/chat/messages")) {
        sendRequests.push(request.url());
      }
    });
    await page.route("**/resources/project1.task1/chat?*", route => json(route, {
      id: "quote-chat", open: true, epoch: 1, unreadCount: 0,
      messages: new URL(route.request().url()).searchParams.has("after") ? [] : [...messages, laterMessage],
    }));
    await page.goto("/w/ws-test/r/project1.task1");
    const chat = page.getByRole("region", { name: "Resource chat" });
    const input = chat.getByRole("textbox", { name: "Chat message" });
    const quote = chat.locator(".selection-quote").getByRole("button", { name: "引用", exact: true });
    const paragraphs = messages.map(message => chat.locator(`[data-chat-message-body="${message.id}"] p`));
    const agentArticle = chat.locator(`article:has([data-chat-message-body="${messages[1].id}"])`);
    const agentQuote = agentArticle.locator(".message-quote");
    const laterQuote = chat.locator(`article:has([data-chat-message-body="${laterMessage.id}"]) .message-quote`);

    async function selectText(paragraph: Locator, text: string) {
      await paragraph.scrollIntoViewIfNeeded();
      const [start, end] = await paragraph.evaluate((element, text) => {
        window.getSelection()?.removeAllRanges();
        const lines = text.split("\n");
        const first = element.firstChild!;
        const last = lines.length > 1 ? element.lastChild! : first;
        const start = first.textContent!.indexOf(lines[0]);
        const end = last.textContent!.indexOf(lines.at(-1)!) + lines.at(-1)!.length;
        const range = document.createRange();
        return ([[first, start], [last, end]] as const).map(([node, position]) => {
          range.setStart(node, position);
          range.collapse(true);
          const rect = range.getBoundingClientRect();
          return { x: rect.left, y: rect.top + rect.height / 2 };
        });
      }, text);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 6 });
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text);
      await expect(quote).toHaveCount(0);
      await page.mouse.up();
      await expect(quote).toBeVisible();
    }

    async function measurePlacement() {
      return quote.evaluate(button => {
        const selection = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
        const bounds = button.getBoundingClientRect();
        const timeline = document.querySelector<HTMLElement>("#chatTimeline")!;
        const chat = timeline.getBoundingClientRect();
        return {
          horizontalGap: bounds.left - selection.right,
          aboveGap: selection.top - bounds.bottom,
          belowGap: bounds.top - selection.bottom,
          roomAbove: selection.top - chat.top - (parseFloat(timeline.style.scrollPaddingBlockStart) || 0),
          rightInset: chat.left + timeline.clientLeft + timeline.clientWidth - bounds.right,
          height: bounds.height,
        };
      });
    }

    await selectText(paragraphs[0], "quote this");
    await expect(quote).toHaveClass(/secondary-button/);
    const buttonLayout = await quote.evaluate(button => {
      const icon = button.querySelector('svg[data-lucide="quote"]')!;
      const label = button.querySelector("span")!.getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      return {
        width: bounds.width,
        height: bounds.height,
        gap: label.left - icon.getBoundingClientRect().right,
        iconDrawn: icon.childElementCount > 0,
      };
    });
    expect(buttonLayout.width).toBeLessThan(56);
    expect(buttonLayout.height).toBeLessThan(30);
    expect(buttonLayout.gap).toBeCloseTo(3, 0);
    expect(buttonLayout.iconDrawn).toBe(true);
    await page.evaluate(() => {
      const paragraphs = document.querySelectorAll("#chatTimeline article p");
      window.getSelection()!.setBaseAndExtent(paragraphs[0].firstChild!, 1, paragraphs[1].firstChild!, 4);
    });
    await expect(quote).toHaveCount(0);

    const firstQuote = `> this sentence.\n来源消息：${messages[0].id}\n\n`;
    for (const [draft, prefix] of [["", ""], ["Existing draft", "Existing draft\n\n"], ["Existing draft\n", "Existing draft\n\n"]]) {
      await input.fill(draft);
      await paragraphs[0].evaluate(paragraph => {
        const timeline = paragraph.closest<HTMLElement>("#chatTimeline")!;
        const visibleTop = timeline.getBoundingClientRect().top + (parseFloat(timeline.style.scrollPaddingBlockStart) || 0);
        timeline.scrollTop += paragraph.getBoundingClientRect().top - visibleTop - 24;
      });
      await selectText(paragraphs[0], "this sentence.");
      const placement = await measurePlacement();
      expect(placement.roomAbove).toBeLessThan(placement.height + 12);
      expect(placement.belowGap).toBeCloseTo(6, 0);
      expect(placement.rightInset).toBeGreaterThanOrEqual(5.5);
      await quote.click();
      await expect(input).toHaveValue(prefix + firstQuote);
      await expect(input).toBeFocused();
      await expect(quote).toHaveCount(0);
      await page.keyboard.insertText("接着输入");
      await expect(input).toHaveValue(`${prefix}${firstQuote}接着输入`);
      const reply = await page.evaluate(draft => {
        const html = window.marked!.parse(draft);
        return new DOMParser().parseFromString(html, "text/html").querySelector("body > blockquote + p")?.textContent;
      }, await input.inputValue());
      expect(reply).toBe("接着输入");
    }

    const userArticle = chat.locator(`article:has([data-chat-message-body="${messages[0].id}"])`);
    await paragraphs[0].hover();
    await expect(userArticle.locator(".message-quote")).toHaveCount(0);
    await expect(agentQuote).toHaveCSS("opacity", "0");

    await paragraphs[1].hover();
    await expect(agentQuote).toHaveCSS("opacity", "1");
    await expect(laterQuote).toHaveCSS("opacity", "0");
    await expect(quote).toHaveCount(0);
    const wholeButton = (await agentQuote.boundingBox())!;
    const articleBounds = (await agentArticle.boundingBox())!;
    const bodyBounds = (await paragraphs[1].boundingBox())!;
    expect(wholeButton.x).toBeGreaterThan(articleBounds.x);
    expect(wholeButton.x + wholeButton.width).toBeLessThan(articleBounds.x + articleBounds.width);
    expect(wholeButton.y + wholeButton.height).toBeLessThan(bodyBounds.y);
    expect(wholeButton.width).toBeCloseTo(buttonLayout.width, 0);
    expect(wholeButton.height).toBeCloseTo(buttonLayout.height, 0);

    const multiline = messages[1].text;
    await selectText(paragraphs[1], multiline);
    await expect(agentQuote).toBeHidden();
    const multilinePlacement = await measurePlacement();
    expect(multilinePlacement.horizontalGap).toBeCloseTo(6, 0);
    expect(multilinePlacement.aboveGap).toBeCloseTo(6, 0);
    await quote.click();
    const expected = `Existing draft\n\n${firstQuote}接着输入\n\n> First line.\n> Second line extends farther right.\n来源消息：${messages[1].id}\n\n`;
    await expect(input).toHaveValue(expected);
    await expect(input).toBeFocused();

    await paragraphs[1].hover();
    await expect(agentQuote).toHaveCSS("opacity", "1");
    await agentQuote.click();
    const wholeQuote = `> First line.\n> Second line extends farther right.\n来源消息：${messages[1].id}\n\n`;
    await expect(input).toHaveValue(expected + wholeQuote);
    await expect(input).toBeFocused();

    await selectText(paragraphs[0], "this sentence.");
    await quote.click();
    await input.selectText();
    await expect(quote).toHaveCount(0);
    await expect(input).toHaveValue(expected + wholeQuote + firstQuote);
    expect(sendRequests).toEqual([]);
  });
}

for (const viewport of [{ width: 1500, height: 844 }, { width: 440, height: 820 }]) {
  test(`keeps open Chat Turn controls clear of the dock at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installMockApi(page);
    const timeAt = (index: number) => new Date(Date.parse(now) + index * 1000).toISOString();
    const messages = Array.from({ length: 120 }, (_, index) => ({
      id: `m${index}`, role: "agent", text: `Shared message ${index}`, createdAt: timeAt(index),
    }));
    const turnAt = (index: number) => ({
      reference: `ref-${index}`, turnId: `turn-${index}`, generation: resourceGeneration,
      closed: true, status: "completed", startedAt: timeAt(index), startEventId: index, lastEventId: index,
      triggerRole: "agent", triggerSender: { id: "project1.task2" }, triggerPreview: "Inspect the chat layout",
    });
    const turn = turnAt(105), olderTurn = turnAt(35);
    await page.route("**/resources/project1.task1/chat?*", route => {
      const params = new URL(route.request().url()).searchParams;
      const before = params.get("before");
      const end = before ? messages.findIndex(message => message.id === before) : messages.length;
      const start = Math.max(0, end - Number(params.get("limit")));
      return json(route, {
        id: "scroll-padding-chat", open: true, epoch: 1, unreadCount: 0,
        messages: params.has("after") ? [] : messages.slice(start, end), hasOlder: start > 0,
      });
    });
    await page.route("**/resources/project1.task1/history/turns?*", route => {
      const older = new URL(route.request().url()).searchParams.has("cursor");
      return json(route, {
        segments: [{ generation: resourceGeneration, turns: [older ? olderTurn : turn] }],
        page: { hasMore: !older, nextCursor: older ? undefined : "earlier-turns" },
      });
    });
    await page.route(`**/resources/project1.task1/history/turns/${turn.reference}*`, route => json(route, {
      turn, latestEventId: turn.lastEventId,
      items: [{ type: "message", role: "assistant", text: longDetailBody, startEventId: turn.startEventId }],
    }));
    await page.goto("/w/ws-test/r/project1.task1");
    const scroller = page.locator("#chatTimeline");
    const articles = scroller.locator(".public-messages article");
    const dock = page.locator(".public-chat-dock");
    const composer = dock.getByRole("textbox", { name: "Chat message" });
    const chip = scroller.getByRole("button", { name: "Turn · Task Agent · project1.task2" });
    const jump = dock.getByRole("button", { name: "Jump to latest" });
    const dockHeight = () => dock.evaluate(element => element.getBoundingClientRect().height);
    const expectDockClearance = async () => {
      await expect(scroller).toHaveCSS("scroll-padding-block-end", "8px");
      const bounds = (await scroller.boundingBox())!;
      expect(bounds.y + bounds.height).toBeCloseTo((await dock.boundingBox())!.y, 0);
    };
    const nearestFromBelow = (target: Locator) => target.evaluate(element => {
      const scroll = element.closest<HTMLElement>("#chatTimeline")!;
      scroll.scrollTop += element.getBoundingClientRect().top - scroll.getBoundingClientRect().bottom - 150;
      const startedBelow = element.getBoundingClientRect().top > scroll.getBoundingClientRect().bottom;
      element.scrollIntoView({ block: "nearest" });
      const rect = element.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, startedBelow, hitTarget: element.contains(hit), clearOfDock: rect.bottom <= scroll.getBoundingClientRect().bottom };
    });

    await expect(articles).toHaveCount(40);
    await expect(composer).toBeVisible();
    await expect(jump).toHaveCount(0);
    await expect.poll(() => scroller.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop))
      .toBeLessThan(2);
    const initialDock = await dockHeight();
    await chip.evaluate(element => element.scrollIntoView({ block: "center" }));
    await expect(jump).toBeVisible();
    await expect.poll(dockHeight).toBeGreaterThan(initialDock);
    const compactDock = await dockHeight();
    await expectDockClearance();
    const chipCenter = await nearestFromBelow(chip);
    expect(chipCenter).toMatchObject({ startedBelow: true, hitTarget: true, clearOfDock: true });
    await page.mouse.move(chipCenter.x, chipCenter.y);
    const preview = scroller.getByRole("tooltip");
    await expect(preview).toContainText("project1.task2");
    await expect(preview).toContainText("Inspect the chat layout");
    await page.mouse.click(chipCenter.x, chipCenter.y);
    await expect(chip).toHaveAttribute("aria-expanded", "true");
    await expect(scroller.locator(".expanded-history")).toContainText("Stable detail paragraph 60.");

    await composer.fill(Array.from({ length: 10 }, (_, index) => `Draft line ${index}`).join("\n"));
    await expect.poll(dockHeight).toBeGreaterThan(compactDock);
    const grownDock = await dockHeight();
    await expectDockClearance();
    const collapseCenter = await nearestFromBelow(scroller.getByRole("button", { name: "Collapse turn" }));
    expect(collapseCenter).toMatchObject({ startedBelow: true, hitTarget: true, clearOfDock: true });
    await page.mouse.click(collapseCenter.x, collapseCenter.y);
    await expect(chip).toHaveAttribute("aria-expanded", "false");
    await expect(chip).toBeFocused();
    await expect.poll(() => chip.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })).toBe(true);

    await jump.click();
    await expect(jump).toHaveCount(0);
    await expect.poll(dockHeight).toBeLessThan(grownDock);
    await expectDockClearance();
    await composer.fill("");
    await expect.poll(dockHeight).toBe(initialDock);
    await expectDockClearance();

    for (const [before, total] of [["m80", 80], ["m40", 120]] as const) {
      const sharedPage = page.waitForRequest(request => new URL(request.url()).searchParams.get("before") === before);
      await scroller.evaluate(element => { element.scrollTop = 0; });
      await sharedPage;
      await expect(articles).toHaveCount(total);
    }
    await expect(scroller.getByRole("button", { name: "Load older messages" })).toHaveCount(0);
    const pager = scroller.getByRole("button", { name: "Load older Turns" });
    await pager.evaluate(element => element.scrollIntoView({ block: "nearest" }));
    const center = await pager.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const center = { x: x + width / 2, y: y + height / 2 };
      return { ...center, hitTarget: element.contains(document.elementFromPoint(center.x, center.y)) };
    });
    expect(center.hitTarget).toBe(true);
    const turnPage = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith("/history/turns") && url.searchParams.get("cursor") === "earlier-turns";
    });
    await page.mouse.click(center.x, center.y);
    expect((await turnPage).ok()).toBe(true);
    await expect(chip).toHaveCount(2);
  });
}

test("fits shared chat bubbles to the panel and caps long replies", async ({ page }) => {
  await installMockApi(page);
  const messages = [
    { id: "own", role: "user", sender: "User", text: "Okay." },
    { id: "peer", role: "user", sender: "Other", text: "Thanks." },
    { id: "reply", role: "agent", sender: "Agent", text: "Long reply. ".repeat(180) + "\n\n```\n" + "sample ".repeat(180) + "\n```" },
  ].map(message => ({ ...message, createdAt: now }));
  await page.route("**/resources/project1.task1/chat?*", route =>
    json(route, { id: "shared", open: true, epoch: 1, unreadCount: 0, messages }));
  await page.goto("/w/ws-test/r/project1.task1");
  const panel = page.locator("#chatTimeline");
  const chat = page.getByRole("region", { name: "Resource chat" });
  const articles = panel.locator("article");
  await expect(articles).toHaveCount(3);
  for (const width of [390, 800, 1023, 1024, 1200]) {
    await chat.evaluate((element, size) => { element.style.width = `${size}px`; }, width);
    const [own, peer, reply] = await articles.evaluateAll(items => items.map(item => {
      const { x, width } = item.getBoundingClientRect();
      return { x, width };
    }));
    expect(peer.x).toBe(reply.x);
    if (width < 1024) expect(own.x).toBeGreaterThan(peer.x);
    else expect(own.x).toBe(peer.x);
    expect(own.width).toBeLessThan(reply.width);
    expect(reply.width).toBeLessThan(width);
    if (width === 1200) expect(reply.width).toBe(720);
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await panel.locator("pre").evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  }
});

test("keeps shared Chat unread per user and ignores legacy execution counters", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await installMockApi(page, "project1.task2");
  const writes: Array<{ user: string; resource: string; op: string; through?: number }> = [];
  const states = new Map<string, { open: boolean; unread: number; execution: number; dialogue: number; readExecution: number; readDialogue: number }>();
  const state = (user: string, resource: string) => {
    const key = `${user}:${resource}`;
    if (!states.has(key)) states.set(key, { open: resource === "project1.task1", unread: resource === "project1.task1" ? 2 : 0, execution: 3, dialogue: 4, readExecution: 0, readDialogue: 0 });
    return states.get(key)!;
  };
  await page.route("**/api/workspaces/ws-test/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname, user = req.headers()["x-pua-user"] || "User";
    if (path.endsWith("/users")) return json(route, { users: [{ name: "User", version: 1 }, { name: "Other", version: 1 }] });
    if (path.endsWith("/tree")) {
      const item = (resource: MockResource) => {
        const s = state(user,resource.id);
        return { ...resource, latestTurnNumber:s.execution, unreadCount:s.execution-s.readExecution, userState:{readTurnNumber:s.readExecution},
          ...(s.open || s.unread ? {chat:{open:s.open,unreadCount:s.unread}} : {}),
          dialogueEvents:{latestTurnNumber:s.dialogue,readTurnNumber:s.readDialogue,unreadCount:s.dialogue-s.readDialogue} };
      };
      return json(route, { projects:[{...item(project),children:project.children.map(item)}], workspace:{id:"workspace",type:"workspace",title:"Isolated E2E"}, activity:{running:[],unread:[],problems:[]} });
    }
    const match = path.match(/\/resources\/([^/]+)(\/chat\/runtime)?\/(.*)$/);
    if (!match) return route.fallback();
    const resource=match[1], dialogue=Boolean(match[2]), op=match[3], s=state(user,resource);
    const chat = () => ({id:`shared-${resource}`,resourceId:resource,open:s.open,epoch:resource==="project1.task1"?1:0,unreadCount:s.unread,binding:{kind:"profile",name:"default"},messages:resource==="project1.task1"?[{id:"public-1",role:"agent",text:"Public history preserved",createdAt:now}]:[]});
    if (op==="chat") return json(route,chat());
    if (op==="chat/read") {writes.push({user,resource,op});s.unread=0;return json(route,chat());}
    if (op==="chat/open"||op==="chat/close") {s.open=op.endsWith("open");return json(route,chat());}
    const count=dialogue?s.dialogue:s.execution;
    const channel=dialogue?"dialogue":"execution";
    const generation={generation:1,generationId:`gen-${channel}-${resource}`,status:"idle",turnNumber:count,createdAt:now};
    const turn={reference:`ref-${channel}-${count}`,turnId:`turn-${count}`,closed:true,status:"completed",triggerRole:"system",startEventId:1,lastEventId:2,generation};
    if(op==="status")return json(route,{resourceId:resource,generation,sessionState:"idle",session:{state:"idle"},waitingMessages:[]});
    if(op==="history/turns")return json(route,{resourceId:resource,completedTurnNumber:count,segments:[{generation,turns:[turn]}],page:{hasMore:false}});
    if(op.startsWith("history/turns/"))return json(route,{turn,latestEventId:2,items:[{type:"message",role:"assistant",text:`${channel} completed ${count}`,startEventId:1,endEventId:2}]});
    if(op==="read") {const through=req.postDataJSON().throughTurnNumber;writes.push({user,resource,op:dialogue?"dialogue-read":"execution-read",through});if(dialogue)s.readDialogue=through;else s.readExecution=through;return json(route,{readTurnNumber:through});}
    if(op==="stream")return route.fulfill({status:200,contentType:"text/event-stream",body:"retry: 1000\n\n"});
    if(op==="events")return json(route,{schema:"agenthub.semantic-events.v1",frames:[],page:{hasMore:false}});
    return route.fallback();
  });
  await page.goto("/w/ws-test/r/project1.task2");
  await page.getByRole("button",{name:"U User No preference set",exact:true}).click();
  const row=page.locator('#projectTree [data-task-id="project1.task1"]');
  await expect(row.locator('.unread-badge')).toHaveText('2');
  await expect(row.locator('.chat-open-icon')).toBeVisible();
  await expect(page.locator('.chat-list,[aria-label="Chats"]')).toHaveCount(0);
  const position=await row.evaluate(el=>{
    const title=el.querySelector('.name-text')!,icon=el.querySelector('.chat-open-icon')!,badge=el.querySelector('.unread-badge')!;
    return {trailing:title.parentElement?.nextElementSibling?.classList.contains('resource-chat-status'),gap:badge.getBoundingClientRect().left-icon.getBoundingClientRect().right};
  });
  expect(position.trailing).toBe(true);expect(position.gap).toBeLessThan(6);
  state('User','project1.task1').unread=3;
  await expect(row.locator('.unread-badge')).toHaveText('3',{timeout:10_000});
  await page.screenshot({path:testInfo.outputPath('unread-tree.png')});
  await row.click();
  const details=page.locator('#detailsPanel');
  const execution=details.getByRole('button',{name:/unread execution Turns?/}),dialogue=details.getByRole('tab',{name:/^Dialog events/});
  await expect(row.locator('.unread-badge')).toHaveCount(0);
  await expect(execution).toHaveCount(0);await expect(dialogue).toHaveCount(0);
  expect(writes.filter(w=>w.op.endsWith('-read'))).toHaveLength(0);
  await details.getByRole('button',{name:/^Turn · System/}).click();
  await expect(details.locator('.expanded-history')).toContainText('execution completed 3');
  state('User','project1.task1').dialogue=5;state('User','project1.task1').execution=4;
  await expect(execution).toHaveCount(0);
  expect(state('User','project1.task1').readExecution).toBe(0);
  expect(state('User','project1.task1').readDialogue).toBe(0);
  await page.getByRole('button',{name:'Chat options',exact:true}).click();
  await page.getByRole('button',{name:'Close chat',exact:true}).click();
  await expect(row.locator('.chat-open-icon')).toHaveCount(0);
  await expect(page.locator('#chatTimeline')).toContainText('Public history preserved');
  await page.getByRole('button',{name:'Reopen chat',exact:true}).click();
  await expect(row.locator('.chat-open-icon')).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('unread-channels.png')});
  await page.locator('#workspaceOpen').click();
  await details.getByRole('tab',{name:'Settings',exact:true}).click();
  await page.locator('#workspaceCurrentUser').selectOption('Other');
  await expect(row.locator('.unread-badge')).toHaveText('2');
  await row.click();
  await expect(execution).toHaveCount(0);await expect(dialogue).toHaveCount(0);
  await expect(page.locator('#chatTimeline')).toContainText('Public history preserved');
  await expect(row.locator('.unread-badge')).toHaveCount(0);
  expect(writes.filter(w=>w.op.endsWith('-read'))).toHaveLength(0);
  expect(writes.filter(w=>w.op==='chat/read').map(w=>w.user)).toEqual(['User','Other']);
});

test("manages natural-language schedules from the fixed Scheduler resource", async ({ page }) => {
  const harness = await installMockApi(page);
  await page.goto("/w/ws-test/r/project1.task1");

  await page.locator('[data-component-owner="scheduler-nav"] button').click();
  await expect(page).toHaveURL(/\/w\/ws-test\/r\/scheduler$/);
  await expect(page.getByRole("heading", { name: /Scheduler/ }).first()).toBeVisible();
  await expect(page.locator(".details-tabs [role=\"tab\"]")).toHaveText(["Chat", "Schedules", "Context", "Settings"]);
  await page.getByRole("tab", { name: "Schedules" }).click();
  await expect(page.getByText("No schedules. The Server will not create empty Scheduler Turns.")).toBeVisible();

  await page.locator(".schedule-list-heading").getByRole("button", { name: "Add schedule" }).click();
  await page.getByLabel("Description", { exact: true }).fill("Notify when the release is ready");
  await page.getByLabel("Condition", { exact: true }).fill("When the release branch is green after 09:00 Shanghai time");
  const target = page.getByLabel("Target resource ID");
  const addSchedule = page.getByRole("dialog").getByRole("button", { name: "Add schedule", exact: true });
  await target.fill("not-a-resource");
  await expect(target).toHaveAttribute("aria-invalid", "true");
  await expect(target).toHaveAttribute("aria-describedby", "schedule-target-error");
  await expect(page.locator("#schedule-target-error")).toContainText("open resource in the current Workspace");
  await expect(addSchedule).toBeDisabled();
  await target.fill("project1.task1");
  await expect(target).toHaveAttribute("aria-invalid", "false");
  await addSchedule.click();
  await expect(page.locator(".schedule-table tbody tr")).toContainText("Notify when the release is ready");
  await expect(page.locator(".schedule-table tbody tr")).toContainText("project1.task1");
  await expect(page.locator(".schedule-target-cell strong")).toHaveText("Infrastructure task");
  await expect(page.getByRole("dialog")).not.toBeVisible();

  await page.getByRole("tab", { name: "Settings" }).click();
  const interval = page.getByLabel("Scheduler wake interval in minutes");
  await interval.fill("45");
  await page.locator(".resource-settings-interval:not(.resource-settings-condition-limit):not(.resource-settings-description-limit)").getByRole("button", { name: "Save" }).click();
  await expect(interval).toHaveValue("45");
  await page.getByRole("tab", { name: "Schedules" }).click();

  const editButton = page.locator(".schedule-table tbody tr").getByRole("button", { name: "Edit" });
  await editButton.click();
  await expect(page.getByRole("dialog", { name: "Edit schedule" })).toBeVisible();
  await expect(page.getByLabel("Description", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(editButton).toBeFocused();
  await page.locator(".schedule-table tbody tr").getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Description", { exact: true }).fill("Notify after verification");
  await page.getByRole("button", { name: "Update schedule" }).click();
  await expect(page.locator(".schedule-table tbody tr")).toContainText("Notify after verification");

  await page.locator(".schedule-table tbody tr").getByRole("button", { name: "Remove" }).click();
  await page.getByRole("alertdialog", { name: "Remove schedule" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.locator(".schedule-table tbody tr")).toHaveCount(0);
  expect(harness.schedulerBodies.map(({ method }) => method)).toEqual(["POST", "PUT", "PUT", "DELETE"]);
  expect(harness.schedulerBodies[0].body).toEqual({
    description: "Notify when the release is ready",
    condition: "When the release branch is green after 09:00 Shanghai time",
    target: "project1.task1",
  });
  expect(harness.schedulerBodies[1].body).toMatchObject({ wakeIntervalMinutes: 45 });
});

test("keeps Scheduler schedules content inside a 440px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installMockApi(page);
  await page.goto("/w/ws-test/r/scheduler");

  const measureSchedulerOverflow = async () => page.locator("#detailsContent").evaluate((root) => [
    { name: "details-content", element: root },
    ...Array.from(root.querySelectorAll<HTMLElement>(".schedule-editor, .schedule-list"))
      .map((element) => ({ name: element.className || element.tagName.toLowerCase(), element })),
  ].map(({ name, element }) => ({ name, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth })));
  const expectNoSchedulerOverflow = async () => {
    const dimensions = await measureSchedulerOverflow();
    for (const dimension of dimensions) {
      expect(dimension.scrollWidth - dimension.clientWidth, dimension.name).toBeLessThanOrEqual(1);
    }
    const documentSize = await page.evaluate(() => ({
      bodyClient: document.body.clientWidth,
      bodyScroll: document.body.scrollWidth,
      htmlClient: document.documentElement.clientWidth,
      htmlScroll: document.documentElement.scrollWidth,
    }));
    expect(documentSize).toEqual({ bodyClient: 440, bodyScroll: 440, htmlClient: 440, htmlScroll: 440 });
  };

  await expect(page.getByText("No schedules. The Server will not create empty Scheduler Turns.")).toBeVisible();
  await expectNoSchedulerOverflow();

  await page.locator(".schedule-list-heading").getByRole("button", { name: "Add schedule" }).click();
  await expectNoSchedulerOverflow();
  await page.getByLabel("Description", { exact: true }).fill("Notify when the release is ready");
  await page.getByLabel("Condition", { exact: true }).fill("When the release branch is green after 09:00 Shanghai time and the deployment checklist is complete");
  await page.getByRole("dialog").getByRole("button", { name: "Add schedule", exact: true }).click();
  await expect(page.locator(".schedule-table tbody tr")).toContainText("Notify when the release is ready");
  await expectNoSchedulerOverflow();
  const table = page.locator(".schedule-table-scroll");
  const tableSize = await table.evaluate((element) => ({ client: element.clientWidth, scroll: element.scrollWidth }));
  expect(tableSize.scroll).toBeGreaterThan(tableSize.client);
  for (const name of ["Edit", "Remove"]) {
    const button = table.getByRole("button", { name, exact: true });
    const box = await button.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    const textLines = await button.locator("span").evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length;
    });
    expect(textLines).toBe(1);
  }
});

test("keeps Scheduler schedule controls at a 44px touch size on a 440px viewport", async ({ page }) => {
  const harness = await installMockApi(page);
  await page.setViewportSize({ width: 440, height: 844 });
  await page.goto("/w/ws-test/r/scheduler");

  await page.locator(".schedule-list-heading").getByRole("button", { name: "Add schedule" }).click();
  const editor = page.locator(".schedule-editor");
  const description = page.getByRole("textbox", { name: "Description", exact: true });
  const condition = page.getByRole("textbox", { name: "Condition", exact: true });
  const target = page.getByRole("textbox", { name: "Target resource ID", exact: true });
  const addSchedule = page.getByRole("dialog").getByRole("button", { name: "Add schedule", exact: true });

  await expect(description).toHaveAttribute("placeholder", "What should the Scheduler understand?");
  await expect(condition).toHaveAttribute("placeholder", "For example: when the release branch is green after 09:00 Shanghai time");
  await expect(condition).toHaveAttribute("rows", "3");
  await expect(target).toHaveAttribute("placeholder", "workspace, scheduler, project1, or project1.task1");
  await expect(addSchedule).toHaveAttribute("type", "button");
  await expect(addSchedule).toBeDisabled();

  const editorBox = await editor.boundingBox();
  expect(editorBox).not.toBeNull();
  for (const control of [description, condition, target, addSchedule]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(editorBox!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(editorBox!.x + editorBox!.width + 1);
  }

  await description.fill("Notify when the release is ready");
  await condition.fill("When the release branch is green after 09:00 Shanghai time");
  await target.fill("project1.task1");
  await expect(addSchedule).toBeEnabled();
  await addSchedule.click();
  await expect.poll(() => harness.schedulerBodies.length).toBe(1);
  expect(harness.schedulerBodies[0].body).toEqual({
    description: "Notify when the release is ready",
    condition: "When the release branch is green after 09:00 Shanghai time",
    target: "project1.task1",
  });
});

test("keeps Svelte Detail documents, History, previews, diffs, and edits stable during refresh", async ({ page }) => {
  const harness = await installMockApi(page, "project1.task1");
  await page.goto("/w/ws-test/r/project1.task1");
  const panel = page.locator("#detailsPanel");
  const content = panel.locator("#detailsContent");
  await expect(panel).toHaveAttribute("data-component-owner", "detail-panel");
  await expect(panel.locator(".resource-ref-badge")).toHaveText("#1");
  await expect(panel.getByRole("tab", { name: "Spec" })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(() => ({
    root: getComputedStyle(document.documentElement).overscrollBehavior,
    body: getComputedStyle(document.body).overscrollBehavior,
    content: getComputedStyle(document.getElementById("detailsContent")!).overscrollBehavior,
  }))).toEqual({ root: "none", body: "none", content: "contain" });
  const headerTop = await panel.locator(".details-header").evaluate((node) => node.getBoundingClientRect().top);
  const tabsTop = await panel.locator(".details-tabs").evaluate((node) => node.getBoundingClientRect().top);
  const documentView = panel.locator('[data-doc-file="spec.md"] .markdown-view');
  await documentView.evaluate((node) => {
    node.setAttribute("data-identity-probe", "stable-document");
    const text = node.querySelector("p")?.firstChild;
    if (text) {
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, Math.min(8, text.textContent?.length || 0));
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    const content = document.getElementById("detailsContent");
    if (content) content.scrollTop = 180;
  });
  await expect.poll(() => content.evaluate((node) => node.scrollTop)).toBe(180);
  await expect.poll(() => panel.evaluate((node) => node.scrollTop)).toBe(0);
  await expect.poll(() => panel.locator(".details-header").evaluate((node) => node.getBoundingClientRect().top)).toBe(headerTop);
  await expect.poll(() => panel.locator(".details-tabs").evaluate((node) => node.getBoundingClientRect().top)).toBe(tabsTop);
  await page.waitForTimeout(5_200);
  await expect(documentView).toHaveAttribute("data-identity-probe", "stable-document");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Baseline");
  await expect.poll(() => content.evaluate((node) => node.scrollTop)).toBe(180);

  await panel.getByRole("tab", { name: "History" }).click();
  const history = panel.locator('[data-component-owner="history-timeline"]');
  await expect(history).toContainText("Generation 1");
  await expect(history).toContainText("test-agent");
  await expect(history).toContainText("Unknown provider");
  await expect(history).toContainText("Unknown model");
  const firstTurn = history.locator(".history-turn").first();
  await firstTurn.locator(".history-turn-header").click();
  await expect(firstTurn).toContainText("gen-1 baseline message 1");
  await history.getByRole("button", { name: "Load older History" }).click();
  await expect(history).toContainText("gen-1 older history");
  await expect(documentView).toHaveAttribute("data-identity-probe", "stable-document");

  await panel.getByRole("tab", { name: "Artifacts" }).click();
  await panel.getByRole("button", { name: /notes\.md/ }).click();
  const preview = page.getByRole("dialog", { name: "File preview" });
  await expect(preview).toContainText("Content for project1-migration/task1-infrastructure/artifacts/notes.md");
  await preview.locator("[data-preview-scroll]").evaluate((node) => { node.setAttribute("data-identity-probe", "stable-preview"); node.scrollTop = 40; });
  await page.waitForTimeout(5_200);
  await expect(preview.locator("[data-preview-scroll]")).toHaveAttribute("data-identity-probe", "stable-preview");
  await expect.poll(() => preview.locator("[data-preview-scroll]").evaluate((node) => node.scrollTop)).toBe(40);
  await preview.getByRole("button", { name: "Close" }).click();

  await panel.getByRole("tab", { name: "Worktrees" }).click();
  await panel.getByRole("button", { name: "View Diff" }).click();
  await expect(page.getByRole("dialog", { name: "Worktree diff" })).toContainText("detail diff");
  await page.getByRole("dialog", { name: "Worktree diff" }).getByRole("button", { name: "Close" }).click();

  await panel.locator(".breadcrumb").getByRole("button", { name: "Isolated E2E", exact: true }).click();
  await expect(panel.getByRole("tab", { name: "AGENTS.md" })).toHaveAttribute("aria-selected", "true");
  await expect(panel.locator('[data-doc-file="AGENTS.md"]')).toContainText("Workspace guidance");
  await panel.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "File preview" });
  const editor = dialog.locator('[data-component-owner="markdown-editor"]');
  await expect(editor.locator(".cm-editor")).toBeVisible();
  await editor.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nEdited workspace guidance.\n");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => harness.agentsBodies.length).toBe(1);
  expect(harness.agentsBodies[0]).toMatchObject({ expectedContentHash: "agents-v1" });
  expect(harness.agentsBodies[0].content).toContain("Edited workspace guidance.");
  await expect(panel.locator('[data-doc-file="AGENTS.md"]')).toContainText("Edited workspace guidance.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await panel.getByRole("tab", { name: "Wiki" }).click();
  await panel.getByRole("button", { name: /index\.md/ }).click();
  await expect(page.getByRole("dialog", { name: "File preview" })).toContainText("Stable wiki content");
});

test("resolves Markdown resource references and navigates through the SPA", async ({ page }) => {
  await installMockApi(page, "project1.task1");
  await page.goto("/w/ws-test/r/project1.task1");

  const reference = page.locator('[data-doc-file="spec.md"] a[data-pua-resource-id="project1.task2"]');
  await expect(reference).toHaveText("Follow-up task");
  await expect(reference).toHaveAttribute("href", "/w/ws-test/r/project1.task2");
  await reference.click();

  await expect(page).toHaveURL(/\/w\/ws-test\/r\/project1\.task2$/);
  await expect(page.getByRole("heading", { name: "Follow-up task", exact: true })).toBeVisible();
});

test("renders History turn detail with conversation timeline components", async ({ page }) => {
  await installMockApi(page, "project1.task1");
  await page.goto("/w/ws-test/r/project1.task1");
  const panel = page.locator("#detailsPanel");
  await panel.getByRole("tab", { name: "History" }).click();
  const history = panel.locator('[data-component-owner="history-timeline"]');
  const firstTurn = history.locator(".history-turn").first();
  await firstTurn.locator(".history-turn-header").click();
  const firstItem = firstTurn.locator(".history-item").first();
  await expect(firstItem.locator(".agent-message-row")).toBeVisible();
  await expect(firstItem).toContainText("gen-1 baseline message 1");
  await expect(history.locator(".history-item-label")).toHaveCount(0);
});

test("keeps narrow chat content inside the column while code blocks scroll locally", async ({ page }) => {
  await installMockApi(page, "project1.task1", false, false, false, [], "idle", 0, "narrow-layout");
  await page.addInitScript(() => {
    localStorage.setItem("pua.web.paneSizes", JSON.stringify({ sidebarWidth: 280, chatWidth: 320, sidebarAttentionHeight: 210 }));
  });
  await page.goto("/w/ws-test/r/project1.task1");

  const log = page.locator("#chatTimeline");
  await expect(log.locator(".agent-message-row.user")).toHaveCount(1);
  await expect(log.locator(".markdown-rendered table")).toHaveCount(1);
  await expect(log.locator(".markdown-rendered pre")).toHaveCount(1);
  await expect(log.locator(".agent-activity-group")).toHaveCount(1);

  await expect.poll(() => log.evaluate((element) => {
    const widthDelta = (node: Element | null) => {
      if (!node) return -1;
      const box = node as HTMLElement;
      return box.scrollWidth - box.clientWidth;
    };
    const messages = [...element.querySelectorAll<HTMLElement>(".agent-message-row")];
    const content = [...element.querySelectorAll<HTMLElement>(".agent-message-content")];
    const nonCodeContent = content.filter((node) => !node.querySelector("pre"));
    const activity = [...element.querySelectorAll<HTMLElement>(".agent-activity-group")];
    const table = element.querySelector<HTMLElement>(".markdown-rendered table");
    const code = element.querySelector<HTMLElement>(".markdown-rendered pre");
    return {
      overflowX: getComputedStyle(element).overflowX,
      overflowY: getComputedStyle(element).overflowY,
      rootOverflow: widthDelta(element),
      ordinaryMessageOverflow: widthDelta(messages.find((node) => node.classList.contains("user")) || null),
      contentOverflow: Math.max(0, ...nonCodeContent.map(widthDelta)),
      activityOverflow: Math.max(0, ...activity.map(widthDelta)),
      tableOverflow: widthDelta(table),
      codeHasLocalOverflow: Boolean(code && code.scrollWidth > code.clientWidth && code.clientWidth <= element.clientWidth),
    };
  })).toEqual({
    overflowX: "hidden",
    overflowY: "auto",
    rootOverflow: 0,
    ordinaryMessageOverflow: 0,
    contentOverflow: 0,
    activityOverflow: 0,
    tableOverflow: 0,
    codeHasLocalOverflow: true,
  });
});

test("shows a working indicator for the active Turn", async ({ page }) => {
  await installMockApi(page, "project1.task1", false, true);
  await page.goto("/w/ws-test/r/project1.task1");

  await expect(page.locator(".turn-working-indicator")).toHaveText("working...");
});

test("pages resource history, sends input, receives SSE, and preserves active reading state during refresh", async ({ page }) => {
  const harness = await installMockApi(page);
  await page.goto("/w/ws-test/r/project1.task1");

  await expect(page.locator("#chatTimeline")).toContainText("SSE update for project1.task1");
  await expect(page.locator("#chatTimeline")).toContainText("gen-1 baseline message 1");
  const historyAnchor = page.locator(".conversation-turn").filter({ hasText: "gen-1 baseline message 1" }).first();
  await expect(historyAnchor).toBeVisible();
  await historyAnchor.evaluate((node) => node.setAttribute("data-history-anchor", "stable"));
  await page.locator("#loadOlderAgentEventsButton, .load-older-events").click();
  await expect(page.locator("#chatTimeline")).toContainText("gen-1 older history");
  await expect(historyAnchor).toHaveAttribute("data-history-anchor", "stable");
  const input = page.locator("#chatInput");
  await input.fill("Preserve this draft until accepted");
  await input.press("Enter");
  await expect.poll(() => harness.inputBodies.length).toBe(1);
  expect(harness.inputBodies[0]).toMatchObject({ text: "Preserve this draft until accepted" });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");

  await input.fill("Draft survives refresh");
  const before = await page.locator("#chatTimeline").evaluate((log) => {
    log.scrollTop = Math.max(1, Math.floor(log.scrollHeight / 3));
    const bubble = log.querySelector(".agent-message-bubble");
    const text = bubble?.firstChild;
    if (!text) throw new Error("message text is unavailable");
    const range = document.createRange();
    range.selectNodeContents(bubble);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return { scrollTop: log.scrollTop, selection: selection?.toString() || "" };
  });
  await input.focus();
  await page.waitForTimeout(5_300);

  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Draft survives refresh");
  const after = await page.locator("#chatTimeline").evaluate((log) => ({
    scrollTop: log.scrollTop,
    selection: window.getSelection()?.toString() || "",
  }));
  expect(after.scrollTop).toBe(before.scrollTop);
  expect(after.selection).toBe(before.selection);
  expect(after.selection).not.toBe("");
  expect(harness.treeRequests).toBeGreaterThan(1);
  expect(harness.streamRequests).toContain("project1.task1");
});

test("multiline send restores single-line Enter and explicitly resumes timeline follow", async ({ page }) => {
  const harness = await installMockApi(page);
  await page.goto("/w/ws-test/r/project1.task1");

  const timeline = page.locator("#chatTimeline");
  await expect(timeline).toContainText("gen-1 baseline message 1");
  await timeline.evaluate((log) => {
    log.scrollTop = 0;
    const bubble = log.querySelector(".agent-message-bubble");
    if (!bubble) throw new Error("message bubble is unavailable");
    const range = document.createRange();
    range.selectNodeContents(bubble);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect.poll(() => timeline.evaluate((log) => log.scrollHeight - log.scrollTop - log.clientHeight)).toBeGreaterThan(32);

  const input = page.locator("#chatInput");
  await input.fill("delete the newline");
  await input.press("Shift+Enter");
  await expect(input).toHaveValue("delete the newline\n");
  await input.press("Backspace");
  await expect(input).toHaveValue("delete the newline");
  await input.press("Enter");
  await expect.poll(() => harness.inputBodies.length).toBe(1);
  expect(harness.inputBodies[0]).toMatchObject({ text: "delete the newline" });
  await expect(input).toHaveValue("");

  await input.fill("first line\nsecond line");
  await input.press("Control+Enter");
  await expect.poll(() => harness.inputBodies.length).toBe(2);
  expect(harness.inputBodies[1]).toMatchObject({ text: "first line\nsecond line" });
  await expect(input).toHaveValue("");
  await expect.poll(() => timeline.evaluate((log) => log.scrollHeight - log.scrollTop - log.clientHeight)).toBeLessThanOrEqual(1);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() || "")).toBe("");

  await input.fill("next single-line message");
  await input.press("Enter");
  await expect.poll(() => harness.inputBodies.length).toBe(3);
  expect(harness.inputBodies[2]).toMatchObject({ text: "next single-line message" });
});

test("shows waiting messages above the composer and inserts one through steer", async ({ page }) => {
  const harness = await installMockApi(page, "project1.task1", true);
  await page.goto("/w/ws-test/r/project1.task1");

  const queue = page.locator(".chat-message-queue");
  await expect(queue).toBeVisible();
  await expect(queue).toContainText("Review the mailbox change now");
  const input = page.locator("#chatInput");
  const queueBounds = await queue.boundingBox();
  const inputBounds = await input.boundingBox();
  expect(queueBounds).not.toBeNull();
  expect(inputBounds).not.toBeNull();
  expect(queueBounds!.y + queueBounds!.height).toBeLessThanOrEqual(inputBounds!.y);

  await queue.getByRole("button", { name: /Insert waiting message/ }).click();
  await expect.poll(() => harness.steeredMessageIds).toEqual(["msg-waiting"]);
  await expect(queue).toBeHidden();
  await expect(page.locator("#toast")).toContainText("Message inserted into the current turn");
});

test("keeps resource chat free of AgentHub Session lifecycle controls", async ({ page }) => {
  await installMockApi(page);
  await page.goto("/w/ws-test/r/project1");
  await expect(page.locator("#agentStartButton")).toHaveCount(0);
  await expect(page.locator("#agentResumeButton")).toHaveCount(0);
  await expect(page.locator("#agentCloseSessionButton")).toHaveCount(0);
});

test("creates and starts a task with a chosen agent from the wizard", async ({ page }) => {
  const harness = await installMockApi(page, "project1");
  const chatMutations: string[] = [];
  await page.route("**/api/workspaces/ws-test/resources/project1.task3/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.includes("/chat")) {
      if (request.method() === "POST") chatMutations.push(path);
      return json(route, { id: "task3-chat", open: false, messages: [], unreadCount: 0 });
    }
    if (path.endsWith("/messages") && request.method() === "POST") {
      if (request.postDataJSON().role === "user") return json(route, { code: "chat_required", error: "user messages must use resource chat" }, 410);
      expect(harness.bindingBodies).toEqual([{ kind: "agent", name: "other-agent" }]);
    }
    return route.fallback();
  });
  await page.goto("/w/ws-test/r/project1");
  await openProjectTaskWizard(page);

  const dialog = page.getByRole("dialog", { name: "Create task" });
  await dialog.locator('input[name="title"]').fill("Auto started task");
  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  await dialog.locator('textarea[name="detail"]').fill("Body");
  await dialog.getByRole("button", { name: "Next", exact: true }).click();

  // The start step preselects the workspace default binding.
  await dialog.getByRole("radio", { name: /Create and start/ }).click();
  await expect(dialog.getByRole("button", { name: "Start agent" })).toContainText("default");
  const agentMenu = page.getByRole("listbox", { name: "Start agent" });
  await dialog.getByRole("button", { name: "Start agent" }).click();
  await agentMenu.getByRole("option", { name: "other-agent review" }).click();
  await expect(dialog.locator("[data-binding-note]")).toBeVisible();
  await expect(dialog.locator('textarea[name="startPrompt"]')).not.toBeEmpty();

  await dialog.getByRole("button", { name: "Create & start", exact: true }).click();
  await expect.poll(() => harness.taskBodies.length).toBe(1);
  // The binding is switched before the start prompt is sent.
  await expect.poll(() => harness.bindingBodies).toEqual([{ kind: "agent", name: "other-agent" }]);
  await expect.poll(() => harness.inputBodies.length).toBe(1);
  expect(harness.inputBodies[0]).toEqual({ resourceId: "project1.task3", text: expect.any(String), role: "system", sender: { name: "PUA Task Start" } });
  expect(String(harness.inputBodies[0].text).trim()).not.toBe("");
  expect(chatMutations).toEqual([]);
  await expect(page.locator("#toast")).toContainText("Task created and started");
  await expect(page).toHaveURL(/project1\.task3/);
});

test("anchors the wizard binding menu to its trigger", async ({ page }) => {
  await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");
  await openProjectTaskWizard(page);

  const dialog = page.getByRole("dialog", { name: "Create task" });
  await dialog.locator('input[name="title"]').fill("Binding anchor");
  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  await dialog.getByRole("radio", { name: /Create and start/ }).click();

  const trigger = dialog.getByRole("button", { name: "Start agent" });
  await trigger.click();
  const menu = page.getByRole("listbox", { name: "Start agent" });
  await expect(menu).toBeVisible();

  const triggerBox = (await trigger.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  // Right edges align and the menu hugs the trigger on either side (viewport
  // coordinates), with every option reachable.
  expect(Math.abs(menuBox.x + menuBox.width - (triggerBox.x + triggerBox.width))).toBeLessThanOrEqual(2);
  const below = Math.abs(menuBox.y - (triggerBox.y + triggerBox.height + 6));
  const above = Math.abs(menuBox.y + menuBox.height - (triggerBox.y - 6));
  expect(Math.min(below, above)).toBeLessThanOrEqual(2);
  for (const option of await menu.getByRole("option").all()) {
    await expect(option).toBeInViewport();
  }
});

test("keeps the Create task wizard usable across desktop and mobile layouts", async ({ page }) => {
  await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");
  await openProjectTaskWizard(page);

  const dialog = page.getByRole("dialog", { name: "Create task" });
  const wizard = dialog.locator('[data-component-owner="task-wizard"]');
  await expect(wizard).toBeVisible();
  await expect(dialog.locator(".wizard-steps li")).toHaveCount(3);
  const desktop = await wizard.evaluate((node) => ({
    bodyOverflow: getComputedStyle(node.querySelector(".wizard-body")!).overflowY,
  }));
  expect(desktop).toEqual({ bodyOverflow: "auto" });

  const title = dialog.locator('input[name="title"]');
  await title.fill("Responsive local draft");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(title).toHaveValue("Responsive local draft");
  await expect(dialog.getByRole("button", { name: "Next", exact: true })).toBeVisible();
  await expect(dialog.locator(".wizard-steps li.active")).toContainText("Title");
  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
});

test("keeps the hovered resource action and keyboard focus clearly distinguishable", async ({ page }) => {
  await installMockApi(page, "project1.task2");
  await page.goto("/w/ws-test/r/project1.task2");

  const projectActions = page.locator("#projectTree > .resource-row .resource-actions-toggle").first();
  const taskActions = page.locator('[data-task-id="project1.task2"] .resource-actions-toggle');
  const menu = page.locator("#tree-resource-actions");
  const create = menu.getByRole("button", { name: "New Task" });
  const archive = menu.getByRole("button", { name: "Archive" });
  const outside = page.locator(".tree-section .section-label");
  const transparent = "rgba(0, 0, 0, 0)";

  function luminance(color: string): number {
    const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(channel => Number(channel) / 255);
    const [red, green, blue] = channels.map(channel => (
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    ));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }

  function contrast(first: string, second: string): number {
    const firstLuminance = luminance(first);
    const secondLuminance = luminance(second);
    return (Math.max(firstLuminance, secondLuminance) + 0.05) / (Math.min(firstLuminance, secondLuminance) + 0.05);
  }

  async function hoverAction(action: Locator) {
    await action.hover({ position: { x: 150, y: 22 } });
    await expect(action).toHaveCSS("background-color", /^rgb\(/);
    const colors = await action.evaluate(button => {
      const style = getComputedStyle(button);
      return {
        background: style.backgroundColor,
        menu: getComputedStyle(button.parentElement!).backgroundColor,
        text: style.color,
        icon: getComputedStyle(button.querySelector("svg")!).stroke,
        outline: style.outlineColor,
      };
    });
    expect(contrast(colors.background, colors.menu), "hover against the menu").toBeGreaterThanOrEqual(3);
    expect(contrast(colors.text, colors.background), "text against the hover fill").toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.icon, colors.background), "icon against the hover fill").toBeGreaterThanOrEqual(3);
    return colors;
  }

  await projectActions.click();
  const restingText = await create.evaluate(button => getComputedStyle(button).color);
  await hoverAction(create);
  await expect(archive).toHaveCSS("background-color", transparent);
  await hoverAction(archive);
  await expect(create).toHaveCSS("background-color", transparent);
  await expect(create).toHaveCSS("color", restingText);
  await outside.hover();
  await expect(archive).toHaveCSS("background-color", transparent);
  await expect(archive).toHaveCSS("color", restingText);
  await outside.click();
  await expect(menu).toHaveCount(0);

  await projectActions.press("Enter");
  await expect(create).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(archive).toBeFocused();
  await expect(archive).toHaveCSS("outline-style", "solid");
  await expect(archive).toHaveCSS("outline-width", "2px");
  const focusContrast = await archive.evaluate(button => ({
    outline: getComputedStyle(button).outlineColor,
    menu: getComputedStyle(button.parentElement!).backgroundColor,
  }));
  expect(contrast(focusContrast.outline, focusContrast.menu), "focus against the menu").toBeGreaterThanOrEqual(3);
  const hoveredFocus = await hoverAction(archive);
  expect(contrast(hoveredFocus.outline, hoveredFocus.background), "focus against the hover fill").toBeGreaterThanOrEqual(3);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(projectActions).toBeFocused();

  await taskActions.click();
  await hoverAction(archive);
  await outside.hover();
  await expect(archive).toHaveCSS("background-color", transparent);
});

test("opens touch row actions and separates archive cancellation from drawer dismissal", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 320, height: 670 }, hasTouch: true, isMobile: true });
  try {
    await installMockApi(page, "project1.task2");
    const archiveRequests: unknown[] = [];
    let allowArchive = false;
    await page.route("**/api/workspaces/ws-test/archive", (route) => {
      archiveRequests.push(route.request().postDataJSON());
      if (!allowArchive) return json(route, { error: "Archive denied" }, 403);
      return json(route, { path: "project1/archive/task1", warnings: [] });
    });
    await page.goto("/w/ws-test/r/project1.task2");
    const drawerToggle = page.locator("#mobileMenuButton");
    await drawerToggle.tap();
    const firstTask = page.locator('[data-task-id="project1.task1"]');
    const actions = firstTask.getByRole("button", { name: /^Actions for / });
    await expect(actions).toBeVisible();
    const bounds = (await actions.boundingBox())!;
    expect(bounds.width).toBeGreaterThanOrEqual(44);
    expect(bounds.height).toBeGreaterThanOrEqual(44);

    await actions.tap();
    const popover = page.locator("#tree-resource-actions");
    const archive = popover.getByRole("button", { name: "Archive" });
    await expect(archive).toBeInViewport();
    await expect(popover.getByRole("button", { name: "New Task" })).toHaveCount(0);
    await archive.press("Enter");
    const confirm = page.getByRole("alertdialog", { name: "Archive task" });
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(confirm).toContainText("project1.task1");
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(actions).toBeFocused();
    await expect(drawerToggle).toHaveAttribute("aria-expanded", "true");
    expect(archiveRequests).toEqual([]);

    await actions.tap();
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(drawerToggle).toHaveAttribute("aria-expanded", "true");
    await actions.tap();
    await archive.tap();
    await confirm.getByRole("button", { name: "Archive", exact: true }).tap();
    await expect(page.locator("#toast")).toContainText("Archive denied");
    await expect(firstTask).toBeVisible();
    await expect(actions).toBeFocused();
    expect(archiveRequests).toEqual([{ resourceId: "project1.task1" }]);

    allowArchive = true;
    await actions.tap();
    await archive.tap();
    await confirm.getByRole("button", { name: "Archive", exact: true }).tap();
    await expect(firstTask).toHaveCount(0);
    await expect(page).toHaveURL(/project1\.task2$/);
    await expect(drawerToggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('[data-task-id="project1.task2"] .tree-row-navigation')).toBeFocused();
    expect(archiveRequests).toEqual([{ resourceId: "project1.task1" }, { resourceId: "project1.task1" }]);
  } finally {
    await page.close();
  }
});

test.describe("Touch row actions in filtered trees", () => {
  test.use({ viewport: { width: 320, height: 670 }, hasTouch: true, isMobile: true });

  for (const filterMode of ["running", "unread"] as const) {
    test(`closes the row menu when a task leaves the ${filterMode} filter`, async ({ page }) => {
      const running = filterMode === "running";
      const selectedId = running ? "project1.task1" : "project1.task2";
      await installMockApi(page, selectedId, false, running);
      let matchesFilter = true;
      await page.route("**/api/workspaces/ws-test/tree", (route) => json(route, {
        projects: [{ ...project, children: project.children.map((task) => {
          if (task.id !== "project1.task1") return task;
          return running
            ? { ...task, runtime: { activeTurn: matchesFilter, status: matchesFilter ? "running" : "idle" } }
            : { ...task, chat: { open: false, unreadCount: matchesFilter ? 1 : 0 } };
        }) }],
        workspace: { id: "workspace", type: "workspace", title: "Isolated E2E" },
      }));
      const detailPath = `/w/ws-test/r/${selectedId}`;
      await page.goto(detailPath);
      const drawerToggle = page.locator("#mobileMenuButton");
      await drawerToggle.tap();
      const filter = page.getByRole("combobox", { name: "Filter projects and tasks" });
      await filter.selectOption(filterMode);
      const task = page.locator('[data-task-id="project1.task1"]');
      await task.getByRole("button", { name: /^Actions for / }).tap();
      const menu = page.locator("#tree-resource-actions");
      await expect(menu.getByRole("button", { name: "Archive" })).toBeFocused();

      matchesFilter = false;
      await expect(task).toHaveCount(0, { timeout: 15_000 });
      await expect(menu).toHaveCount(0);
      await expect(filter).toBeFocused();
      await expect(drawerToggle).toHaveAttribute("aria-expanded", "true");
      await expect(page).toHaveURL(detailPath);

      await page.locator("#treeEditButton").tap();
      await expect(filter).toHaveValue("all");
      await expect(task).toBeVisible();
      await expect(task.locator(".resource-actions")).toHaveCount(0);
      await expect(task.locator(".drag-handle")).toBeVisible();
    });
  }
});

test("normalizes a Workspace user name in the input before saving", async ({ page }) => {
  await installMockApi(page);
  await page.goto("/w/ws-test");

  const details = page.locator("#detailsPanel");
  await details.getByRole("tab", { name: "Settings", exact: true }).click();
  const name = details.locator("#workspaceNewUser");

  await name.fill("bad name");
  await expect(name).toHaveValue("badname");
  await details.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator("#toast")).toContainText("User badname added.");
  await expect(name).toHaveValue("");
  await expect(details.locator("#workspaceCurrentUser")).toContainText("badname");
});

test("preserves composer draft through upload and Settings", async ({ page }) => {
  const harness = await installMockApi(page, "project1.task1", false, false, false, [], "idle", 500);
  await page.goto("/w/ws-test/r/project1.task1");

  const input = page.locator("#chatInput");
  await input.fill("Keep this draft");
  await input.evaluate((node) => { node.dataset.identityProbe = "same-composer"; });
  await page.waitForTimeout(5_200);
  await expect(input).toHaveAttribute("data-identity-probe", "same-composer");
  await expect(input).toHaveValue("Keep this draft");

  await page.getByRole("button", { name: "Upload files" }).click();
  await page.locator("#agentUploadInput").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("isolated upload") });
  await expect(page.getByText("artifacts/upload/notes.txt")).toBeVisible();
  await page.getByRole("dialog", { name: "Upload files" }).getByRole("button", { name: "Done" }).click();
  await expect(input).toHaveValue("Keep this draft\nartifacts/upload/notes.txt");
  expect(harness.uploadNames).toEqual(["notes.txt"]);

  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "System Settings" });
  await settings.getByRole("button", { name: "Agents" }).click();
  await expect(settings.getByLabel("Endpoint")).toHaveCount(0);
  await expect(settings).not.toContainText("API unknown · AgentHub unknown");
  await settings.getByRole("button", { name: "Profiles" }).click();
  await settings.getByRole("button", { name: "Agents" }).click();
  await expect(settings.getByLabel("Endpoint")).toHaveCount(0);
  await expect(settings.locator(".settings-save-hint")).toBeHidden();
  await settings.getByRole("button", { name: "Close" }).click();

  await expect(input).toHaveValue("Keep this draft\nartifacts/upload/notes.txt");
});

test("manages users in the Workspace resource settings instead of System Settings", async ({ page }) => {
  await installMockApi(page, "workspace");
  await page.goto("/w/ws-test");

  await page.getByRole("tab", { name: "Settings", exact: true }).click();
  const details = page.locator("#detailsPanel");
  await expect(details.locator(".resource-settings-section-head strong", { hasText: "Users" })).toBeVisible();
  await expect(details.locator(".resource-settings-user-row > .resource-settings-user-head > strong", { hasText: "User" })).toBeVisible();
  await expect(details.getByTitle("Switch to another user before deleting this user")).toBeDisabled();

  await details.getByLabel("Preference for User").fill("Prefer concise replies");
  await details.getByRole("button", { name: "Save preference" }).click();
  await expect(page.locator("#toast")).toContainText("Preferences saved for User.");

  await page.locator("#systemSettingsButton").click();
  const systemSettings = page.getByRole("dialog", { name: "System Settings" });
  await expect(systemSettings.getByRole("heading", { name: "Workspace users", exact: true })).toHaveCount(0);
});

test("keeps the workspace Users card actions inside a 390px mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockApi(page, "workspace");
  await page.goto("/w/ws-test");

  await page.getByRole("tab", { name: "Settings", exact: true }).click();
  const details = page.locator("#detailsPanel");
  const deleteButton = details.getByTitle("Switch to another user before deleting this user");
  await expect(deleteButton).toBeVisible();

  // The details scroll container must not grow a horizontal scrollbar.
  const horizontalOverflow = await page.locator("#detailsContent").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(horizontalOverflow).toBeLessThanOrEqual(1);

  // The Delete action stays fully inside the 390px viewport instead of being
  // clipped past the card's right edge.
  const box = await deleteButton.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
});

test("keeps canonical navigation synchronized across history, workspace restore, and reorder rollback", async ({ page }) => {
  const harness = await installShellMockApi(page);
  await page.goto("/w/ws-a/r/project1.task1");
  const app = page.locator("#app");
  const detailPanel = page.locator("#detailsPanel");
  await expect(app).toHaveAttribute("data-component-owner", "app-shell");
  await expect(detailPanel).toHaveAttribute("data-component-owner", "detail-panel");
  await detailPanel.evaluate((node) => { node.dataset.identityProbe = "persistent-detail"; });

  await page.getByRole("button", { name: /^Follow-up task/ }).click();
  await expect(page).toHaveURL(/\/w\/ws-a\/r\/project1\.task2$/);
  await expect(page.locator('#projectTree .tree-item.active')).toContainText("Follow-up task");
  await page.goBack();
  await expect(page).toHaveURL(/\/w\/ws-a\/r\/project1\.task1$/);
  await expect(page.locator('#projectTree .tree-item.active')).toContainText("Infrastructure task");
  await page.goForward();
  await expect(page).toHaveURL(/\/w\/ws-a\/r\/project1\.task2$/);
  await expect(detailPanel).toHaveAttribute("data-identity-probe", "persistent-detail");

  await page.locator("#workspaceSwitcher").click();
  await page.getByRole("option", { name: /Workspace B/ }).click();
  await expect(page).toHaveURL(/\/w\/ws-b\/r\/project2\.task1$/);
  await expect(page.locator(".details-header").getByRole("heading", { name: /^Second workspace task\b/ })).toBeVisible();
  await page.locator("#workspaceSwitcher").click();
  await page.getByRole("option", { name: /Workspace A/ }).click();
  await expect(page).toHaveURL(/\/w\/ws-a\/r\/project1\.task2$/);
  await expect(page.locator('#projectTree .tree-item.active')).toContainText("Follow-up task");

  await page.locator("#treeEditButton").click();
  const tasks = page.locator("#projectTree .task-group .tree-item");
  await expect(tasks).toHaveCount(2);
  await expect(tasks.first().locator(".drag-handle")).toBeVisible();
  const before = await tasks.locator(".name-text").allTextContents();
  harness.failNextUIStateSave();
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>("#projectTree .task-group .tree-item")];
    const handle = rows[0]?.querySelector<HTMLElement>(".drag-handle");
    if (!handle || !rows[1]) throw new Error("task drag targets missing");
    const transfer = new DataTransfer();
    handle.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    const rect = rows[1].getBoundingClientRect();
    rows[1].dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer, clientY: rect.bottom - 1 }));
    rows[1].dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer, clientY: rect.bottom - 1 }));
  });
  await expect(page.locator("#toast")).toContainText("ui state save failed");
  await expect.poll(() => tasks.locator(".name-text").allTextContents()).toEqual(before);
  expect(harness.uiStateBodies.some((entry) => entry.workspaceId === "ws-a" && Object.keys((entry.body.taskOrder as Record<string, unknown>) || {}).length > 0)).toBe(true);
});

test("keeps mobile navigation and gives Chat the full details pane", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installShellMockApi(page);
  await page.goto("/w/ws-a/r/project1.task1");

  await page.locator("#mobileMenuButton").click();
  await expect(page.locator("body")).toHaveClass(/mobile-sidebar-open/);
  await page.getByRole("button", { name: "Close navigation" }).click();
  await expect(page.locator("body")).not.toHaveClass(/mobile-sidebar-open/);

  await expect(page.locator("#detailsPanel")).toBeVisible();
  await expect(page.locator("#agentPanel")).toBeHidden();
  await expect(page.locator("#mobileChatButton")).toHaveCount(0);
  await expect(page.locator("#detailsResizeY")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#detailsPanel #chatTimeline")).toBeVisible();
});

test("opens full-width navigation from the title and restores keyboard focus when dismissed", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installShellMockApi(page);
  await page.goto("/w/ws-a/r/project1.task1");

  const menuButton = page.locator("#mobileMenuButton");
  const header = page.locator(".details-header");
  const heading = header.getByRole("heading");
  await expect(heading).toContainText("Infrastructure task");
  const menuBox = await menuButton.boundingBox();
  const headingBox = await heading.boundingBox();
  const headerBox = await header.boundingBox();
  const detailsBox = await page.locator("#detailsPanel").boundingBox();
  expect(menuBox).not.toBeNull();
  expect(headingBox).not.toBeNull();
  expect(headerBox).not.toBeNull();
  expect(detailsBox).not.toBeNull();
  expect(menuBox!.width).toBe(44);
  expect(menuBox!.height).toBe(44);
  expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(headingBox!.x);
  expect(menuBox!.y + menuBox!.height / 2).toBeCloseTo(headingBox!.y + headingBox!.height / 2, 0);
  expect(headerBox!.y).toBe(0);
  expect(detailsBox!.y).toBe(0);

  const documentSize = await page.evaluate(() => ({
    body: document.body.getBoundingClientRect().width,
    html: document.documentElement.getBoundingClientRect().width,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(documentSize.body).toBe(440);
  expect(documentSize.html).toBe(440);
  expect(documentSize.scrollWidth).toBeLessThanOrEqual(documentSize.clientWidth);

  const drawer = page.locator("#mobileSidebar");
  const close = drawer.getByRole("button", { name: "Close navigation" });
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  await menuButton.press("Enter");
  await expect(close).toBeFocused();
  await expect(close).toHaveCSS("width", "44px");
  await expect(close).toHaveCSS("height", "44px");
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  await expect(drawer).toHaveCSS("width", "440px");
  await expect(page.locator(".workspace-panel")).toHaveJSProperty("inert", true);
  await page.keyboard.press("Escape");
  await expect(menuButton).toBeFocused();
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");

  await menuButton.click();
  await close.click();
  await expect(drawer).toBeHidden();
  await expect(menuButton).toBeFocused();
  await expect(page).toHaveURL(/\/w\/ws-a\/r\/project1\.task1$/);
  await expect(page.locator("#projectTree .tree-item.active")).toContainText("Infrastructure task");
});

test("keeps title navigation usable while loading, with a long title, and without a workspace", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 670 });
  await installShellMockApi(page);
  const title = "A long resource title that must fit next to the navigation button and breadcrumbs";
  let releaseDetail!: () => void;
  const detailReady = new Promise<void>((resolve) => { releaseDetail = resolve; });
  await page.route("**/api/workspaces/ws-a/resources/project1.task2", async (route) => {
    await detailReady;
    await json(route, { ...project.children[1], title, files: [], artifacts: [], repos: [] });
  });
  const menuButton = page.getByRole("button", { name: "Open navigation" });
  const drawer = page.locator("#mobileSidebar");
  const close = drawer.getByRole("button", { name: "Close navigation" });
  try {
    await page.goto("/w/ws-a/r/project1.task1");
    await expect(page.locator(".details-header h1")).toContainText("Infrastructure task");
    await menuButton.click();
    await drawer.getByRole("button", { name: /^Follow-up task/ }).click();
    await expect(page.getByText("Loading details...")).toBeVisible();
    await menuButton.click();
    await expect(drawer).toHaveCSS("width", "320px");
    await close.click();
    await expect(menuButton).toBeFocused();
  } finally {
    releaseDetail();
  }
  const heading = page.locator(".details-header h1");
  await expect(heading).toContainText(title);
  await expect(heading).toHaveCSS("text-overflow", "ellipsis");
  expect(await heading.evaluate((node) => node.scrollWidth > node.clientWidth && node.clientWidth > 0)).toBe(true);
  await expect(menuButton).toBeFocused();

  await page.route("**/api/workspaces", (route) => json(route, { version: 3, activeId: "", workspaces: [], agentProfiles: [] }));
  await page.goto("/");
  await expect(page.getByText("No workspace selected")).toBeVisible();
  await menuButton.click();
  await expect(close).toBeFocused();
  await close.click();
  await expect(menuButton).toBeFocused();
});

test("keeps the 440px workspace drawer controls at a 44px touch size", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installShellMockApi(page);
  await page.goto("/w/ws-b");

  await page.locator("#mobileMenuButton").click();
  await expect(page.locator("body")).toHaveClass(/mobile-sidebar-open/);

  const head = page.locator(".workspace-switcher-head");
  const openWorkspace = page.locator("#workspaceOpen");
  const switchWorkspace = page.locator("#workspaceSwitcher");
  await expect(openWorkspace).toBeVisible();
  await expect(switchWorkspace).toBeVisible();
  await expect.poll(async () => (await head.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
  await expect(openWorkspace).toHaveAttribute("title", "Open workspace");
  await expect(openWorkspace).toHaveAttribute("aria-label", "Open workspace");
  await expect(switchWorkspace).toHaveAttribute("title", "Switch workspace");
  await expect(switchWorkspace).toHaveAttribute("aria-haspopup", "listbox");

  const headBox = (await head.boundingBox())!;
  const openBox = (await openWorkspace.boundingBox())!;
  const switchBox = (await switchWorkspace.boundingBox())!;
  expect(headBox.height).toBe(46);
  expect(openBox.height).toBeGreaterThanOrEqual(44);
  expect(switchBox.height).toBeGreaterThanOrEqual(44);
  expect(switchBox.width).toBe(32);
  expect(openBox.x).toBeGreaterThanOrEqual(headBox.x);
  expect(openBox.x + openBox.width).toBeLessThanOrEqual(headBox.x + headBox.width);
  expect(switchBox.x).toBeGreaterThanOrEqual(headBox.x);
  expect(switchBox.x + switchBox.width).toBeLessThanOrEqual(headBox.x + headBox.width);

  const documentSize = await page.evaluate(() => ({
    body: document.body.getBoundingClientRect().width,
    html: document.documentElement.getBoundingClientRect().width,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(documentSize.body).toBe(440);
  expect(documentSize.html).toBe(440);
  expect(documentSize.scrollWidth).toBeLessThanOrEqual(documentSize.clientWidth);

  await switchWorkspace.click();
  await expect(page.locator("#workspaceMenu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#workspaceMenu")).toBeHidden();
  await page.getByRole("button", { name: "Close navigation" }).click();
  await expect(page.locator("body")).not.toHaveClass(/mobile-sidebar-open/);
  await expect(page).toHaveURL(/\/w\/ws-b$/);
});

test("keeps the Scheduler navigation drawer entry at a 44px touch size", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installMockApi(page);
  await page.goto("/w/ws-test/r/project1.task1");

  await page.locator("#mobileMenuButton").click();
  await expect(page.locator("body")).toHaveClass(/mobile-sidebar-open/);

  const drawer = page.locator("#mobileSidebar");
  const scheduler = page.locator('[data-component-owner="scheduler-nav"] > button');
  await expect(scheduler).toBeVisible();
  await expect(scheduler).toBeEnabled();
  await expect(scheduler).toHaveAttribute("title", "Workspace Scheduler");
  await expect(scheduler).toHaveAttribute("type", "button");
  await expect(scheduler).toHaveAccessibleName("Scheduler Time and condition triggers");

  // The drawer slides in, so wait for its transform to settle before comparing
  // the entry's geometry with the drawer bounds.
  await expect.poll(async () => (await drawer.boundingBox())?.x ?? -1).toBe(0);
  const drawerBox = (await drawer.boundingBox())!;
  const schedulerBox = (await scheduler.boundingBox())!;
  expect(schedulerBox.height).toBeGreaterThanOrEqual(44);
  expect(schedulerBox.x).toBeGreaterThanOrEqual(drawerBox.x);
  expect(schedulerBox.x + schedulerBox.width).toBeLessThanOrEqual(drawerBox.x + drawerBox.width + 1);

  const documentSize = await page.evaluate(() => ({
    bodyClient: document.body.clientWidth,
    bodyScroll: document.body.scrollWidth,
    htmlClient: document.documentElement.clientWidth,
    htmlScroll: document.documentElement.scrollWidth,
  }));
  expect(documentSize).toEqual({ bodyClient: 440, bodyScroll: 440, htmlClient: 440, htmlScroll: 440 });

  await scheduler.click();
  await expect(page).toHaveURL(/\/w\/ws-test\/r\/scheduler$/);
});

test("keeps the 440px Projects actions at a 44px touch size", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installShellMockApi(page);
  await page.goto("/w/ws-b");

  await page.locator("#mobileMenuButton").click();
  await expect(page.locator("body")).toHaveClass(/mobile-sidebar-open/);

  const tree = page.locator('[data-component-owner="project-tree"]');
  const title = tree.locator(".section-title");
  const label = title.locator(".section-label");
  const reorder = tree.locator("#treeEditButton");
  const create = tree.locator("#newProjectButton");
  await expect.poll(async () => (await tree.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
  await expect(label).toHaveText("Projects");
  await expect(reorder).toHaveAttribute("type", "button");
  await expect(reorder).toHaveAttribute("title", "Reorder projects");
  await expect(reorder).toHaveAttribute("aria-pressed", "false");
  await expect(create).toHaveAttribute("type", "button");
  await expect(create).toHaveAttribute("title", "New project");

  const titleBox = (await title.boundingBox())!;
  const firstProject = tree.locator("#projectTree > .tree-item").first();
  const firstProjectBox = (await firstProject.boundingBox())!;
  expect(titleBox.height).toBeGreaterThanOrEqual(44);
  for (const button of [reorder, create]) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(titleBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(titleBox.x + titleBox.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(firstProjectBox.y);
  }

  const documentSize = await page.evaluate(() => ({
    body: document.body.getBoundingClientRect().width,
    html: document.documentElement.getBoundingClientRect().width,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(documentSize.body).toBe(440);
  expect(documentSize.html).toBe(440);
  expect(documentSize.scrollWidth).toBeLessThanOrEqual(documentSize.clientWidth);

  await reorder.click();
  await expect(reorder).toHaveAttribute("title", "Done reordering");
  await expect(reorder).toHaveAttribute("aria-pressed", "true");
  await expect(tree).toHaveClass(/editing/);
  await reorder.click();
  await expect(reorder).toHaveAttribute("title", "Reorder projects");

  await create.click();
  await expect(page.getByRole("dialog", { name: "Create project" })).toBeVisible();
  await page.getByRole("dialog", { name: "Create project" }).getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog", { name: "Create project" })).toHaveCount(0);
});

test("keeps 440px Projects resource rows at a 44px touch size without changing tree semantics", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installShellMockApi(page);
  await page.goto("/w/ws-a/r/project1.task1");

  await page.locator("#mobileMenuButton").click();
  await expect(page.locator("body")).toHaveClass(/mobile-sidebar-open/);

  const projectRow = page.locator("#projectTree > .tree-item").first();
  const projectNavigation = projectRow.locator(".tree-row-navigation");
  const taskRows = page.locator("#projectTree .task-item");
  const taskNavigation = taskRows.locator(".tree-row-navigation");
  await expect.poll(async () => (await projectRow.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
  await expect(projectNavigation).toHaveAttribute("type", "button");
  await expect(projectNavigation).toHaveAttribute("aria-label", /Migration project/);
  await expect(taskRows).toHaveCount(2);
  await expect(taskNavigation.first()).toHaveAttribute("type", "button");
  await expect(taskNavigation.first()).toHaveAttribute("aria-label", /Infrastructure task.*Not started/);
  await expect(taskNavigation.nth(1)).toHaveAttribute("aria-label", /Follow-up task.*Not started/);

  const projectBox = await projectRow.boundingBox();
  expect(projectBox).not.toBeNull();
  for (const row of [projectRow, taskRows.first(), taskRows.nth(1)]) {
    const box = await row.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(440);
    // The favorite star is gone; rows keep plain button semantics only.
    await expect(row.locator('[role="checkbox"]')).toHaveCount(0);
  }

  const taskBox = await taskRows.first().boundingBox();
  expect(taskBox).not.toBeNull();
  expect(taskBox!.x).toBeGreaterThan(projectBox!.x);
  await expect(taskRows.first().locator(".task-state-icon")).toHaveCount(1);

  const treeSection = page.locator("#mobileSidebar .tree-section");
  await expect(treeSection).toBeVisible();
  expect(await treeSection.evaluate((node) => getComputedStyle(node).overflowY)).toBe("auto");

  const documentSize = await page.evaluate(() => ({
    body: document.body.getBoundingClientRect().width,
    html: document.documentElement.getBoundingClientRect().width,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(documentSize.body).toBe(440);
  expect(documentSize.html).toBe(440);
  expect(documentSize.scrollWidth).toBeLessThanOrEqual(documentSize.clientWidth);

  await taskNavigation.nth(1).click();
  await expect(page).toHaveURL(/\/w\/ws-a\/r\/project1\.task2$/);
  await expect(page.locator("#mobileSidebar")).toBeHidden();
  await expect(page.locator("#mobileMenuButton")).toBeFocused();
  await expect(page.locator("#projectTree .tree-item.active")).toContainText("Follow-up task");
});

test("keeps Workspace Wiki file rows at a 44px touch size without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installShellMockApi(page);
  await page.goto("/w/ws-b");

  const panel = page.locator("#detailsPanel");
  await panel.getByRole("tab", { name: "Wiki", exact: true }).click();
  const browser = panel.locator('[data-component-owner="file-browser"]');
  const rows = browser.locator("button.artifact-row.file");
  await expect(rows).toHaveCount(2);

  for (const name of ["index.md", "link-preview.md"]) {
    const row = rows.filter({ hasText: name });
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("type", "button");
    await expect(row).toHaveAccessibleName(new RegExp(`${name} \\d+ B`));
    const box = await row.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(440);

    const download = row.locator("a.artifact-download");
    await expect(download).toHaveAttribute("download", name);
    await expect(download).toHaveAttribute("aria-label", `Download ${name}`);
    await expect(download).toHaveAttribute("href", new RegExp(`path=wiki%2F${name}&download=1$`));
  }

  const previewRow = rows.filter({ hasText: "link-preview.md" });
  await previewRow.click();
  await expect(page.getByRole("dialog", { name: "File preview" })).toContainText("Stable wiki content");
  await expect(previewRow).toHaveClass(/active/);
  const activeBox = await previewRow.boundingBox();
  expect(activeBox).not.toBeNull();
  expect(activeBox!.height).toBeGreaterThanOrEqual(44);

  const detailsSize = await page.locator("#detailsContent").evaluate((node) => ({
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth,
  }));
  expect(detailsSize.scrollWidth).toBeLessThanOrEqual(detailsSize.clientWidth);

  const documentSize = await page.evaluate(() => ({
    body: document.body.getBoundingClientRect().width,
    html: document.documentElement.getBoundingClientRect().width,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(documentSize.body).toBe(440);
  expect(documentSize.html).toBe(440);
  expect(documentSize.scrollWidth).toBeLessThanOrEqual(documentSize.clientWidth);

  await page.getByRole("dialog", { name: "File preview" }).getByRole("button", { name: "Close" }).click();
});

test("displays Chat beside the sidebar in the two-column layout", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await installShellMockApi(page);
  await page.goto("/w/ws-a/r/project1.task1");

  await expect(page.locator("#mobileSidebar")).toBeVisible();
  await expect(page.locator("#detailsResize")).toBeHidden();
  await expect(page.locator("#detailsResizeY")).toHaveCount(0);
  await expect(page.locator("#detailsPanel #chatTimeline")).toBeVisible();
  await expect(page.locator("#agentPanel")).toBeHidden();

  // Widening back to the three-column layout shows both panes side by side.
  await page.setViewportSize({ width: 1500, height: 800 });
  await expect(page.locator("#detailsResizeY")).toBeHidden();
  await expect(page.locator("#detailsPanel")).toBeVisible();
  await expect(page.locator("#agentPanel")).toBeVisible();
  await expect(page.locator("#detailsResize")).toBeVisible();
});

test("adds, drags, resizes and collapses task state bars in the dock and drawer", async ({ page }) => {
  await installMockApi(page);
  const children = [...project.children, {...project.children[0], id:"project1.task3", state:"waiting"}];
  await page.route("**/api/workspaces/ws-test/tree", route => json(route, {projects:[{...project, children}]}));
  const cards = [{id:"total", kind:"stat", source:"tasks", title:"Task count", version:1, collapsed:false, height:0}];
  const writes: Array<Record<string, unknown>> = [];
  await page.route("**/api/workspaces/ws-test/cards", route => {
    if (route.request().method() === "GET") return json(route, cards);
    const change = route.request().postDataJSON();
    writes.push(change);
    if (change.action === "create") {
      expect(change).toMatchObject({kind:"bar", source:"task-states"});
      cards.push({id:"states", version:1, collapsed:false, height:0, ...change});
    } else {
      const index = cards.findIndex(card => card.id === change.id);
      const card = cards[index];
      expect(change.version).toBe(card.version);
      card.version++;
      if (change.before !== undefined) {
        cards.splice(index, 1);
        cards.splice(change.before ? cards.findIndex(card => card.id === change.before) : cards.length, 0, card);
      }
      if (change.height !== undefined) card.height = change.height;
      if (change.collapsed !== undefined) card.collapsed = change.collapsed;
    }
    return json(route, {cards});
  });
  await page.goto("/w/ws-test/r/project1.task1");
  await page.getByRole("button", {name:"Add card", exact:true}).click();
  await page.getByRole("combobox", {name:"Style", exact:true}).selectOption({label:"Bar Chart"});
  await expect(page.getByRole("combobox", {name:"Data source"})).toHaveValue("task-states");
  await page.getByRole("button", {name:"Add to workspace"}).click();
  const articles = page.locator("#agentPanel article");
  const chart = articles.filter({hasText:"Task states"});
  const count = articles.filter({hasText:"Task count"});
  const title = chart.getByRole("button", {name:/^Task states/});
  const body = chart.locator(".body");
  const drawer = page.getByRole("button", {name:"Open workspace cards"});
  for (const width of [1500, 320]) {
    await page.setViewportSize({width, height:800});
    if (width === 320) {
      await drawer.click();
      await expect.poll(() => page.locator("#agentPanel").evaluate(panel => panel.getBoundingClientRect().right <= innerWidth)).toBe(true);
    }
    const rows = chart.getByRole("listitem");
    await expect(rows.nth(0)).toContainText(/not started\s*2/);
    await expect(rows.nth(1)).toContainText(/waiting\s*1/);
    const widths = await chart.locator(".track > div").evaluateAll(bars => bars.map(bar => bar.getBoundingClientRect().width));
    expect(widths[0]).toBeGreaterThan(0);
    expect(Math.abs(widths[0] - 2 * widths[1])).toBeLessThan(1);

    const moveUp = width === 1500;
    const titleBox = (await title.boundingBox())!;
    const target = (await count.boundingBox())!;
    const dragX = titleBox.x + titleBox.width / 2;
    const dragY = titleBox.y + titleBox.height / 2;
    const dropY = target.y + target.height * (moveUp ? 0.25 : 0.75);
    const moveWrites = writes.length;
    await page.mouse.move(dragX, dragY);
    await page.mouse.down();
    await page.mouse.move(dragX, dropY, {steps:8});
    await expect(chart).toHaveClass(/dragging/);
    await expect(moveUp ? count : page.locator("#agentPanel .stack")).toHaveClass(moveUp ? /drop-before/ : /drop-end/);
    expect(writes).toHaveLength(moveWrites);
    await page.mouse.up();
    await expect(moveUp ? articles.first() : articles.last()).toContainText("Task states");
    await expect(title).toHaveAttribute("aria-expanded", "true");
    expect(writes.slice(moveWrites)).toMatchObject([{id:"states", before:moveUp ? "total" : ""}]);

    const resize = chart.getByRole("button", {name:"Resize Task states", exact:true});
    await resize.scrollIntoViewIfNeeded();
    const grip = (await resize.boundingBox())!;
    const startHeight = await body.evaluate(node => parseFloat(getComputedStyle(node).height));
    const delta = moveUp ? 137 : -59;
    const height = Math.round(startHeight + delta);
    const resizeWrites = writes.length;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    if (!moveUp) {
      await page.mouse.down();
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + delta, {steps:8});
      await expect(body).toHaveCSS("height", `${height}px`);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await expect(body).toHaveCSS("height", `${startHeight}px`);
      expect(writes).toHaveLength(resizeWrites);
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    }
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + delta, {steps:8});
    await expect(body).toHaveCSS("height", `${height}px`);
    expect(writes).toHaveLength(resizeWrites);
    await page.mouse.up();
    await expect.poll(() => writes.slice(resizeWrites)).toMatchObject([{id:"states", height}]);
    await page.reload({waitUntil:"domcontentloaded"});
    if (!moveUp) await drawer.click();
    await expect(body).toHaveCSS("height", `${height}px`);
    await expect(moveUp ? articles.first() : articles.last()).toContainText("Task states");
    await expect.poll(() => chart.evaluate(card => {
      const board = card.closest(".board")!;
      const bounds = card.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && card.scrollWidth <= card.clientWidth &&
        board.scrollWidth <= board.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    })).toBe(true);

    await title.click();
    await expect(chart.locator(".brief")).toHaveText("3");
    await expect(resize).toHaveCount(0);
    await title.click();
    await expect(rows.first()).toBeVisible();
    await expect(body).toHaveCSS("height", `${height}px`);
  }
});

test("fits the published HTML viewport to the selected card height", async ({ page }) => {
  await installMockApi(page);
  const card = {
    id:"html", kind:"html", source:"agent", title:"Published HTML", version:1, height:199,
    content:{html:Array.from({length:8}, (_, index) => `<div style="height:32px">Row ${index + 1}</div>`).join("")},
  };
  await page.route("**/api/workspaces/ws-test/cards", route => {
    const cards = [card, {...card, id:"short", title:"Short HTML", height:48}, {...card, id:"auto", title:"Automatic HTML", height:undefined}];
    if (route.request().method() === "GET") return json(route, cards);
    card.height = route.request().postDataJSON().height;
    card.version++;
    return json(route, {cards});
  });
  await page.goto("/w/ws-test/r/project1.task1");
  const article = (title:string) => page.locator("#agentPanel article").filter({has:page.getByRole("button", {name:title, exact:true})});
  const published = article(card.title);
  const viewport = published.locator("iframe");
  const expectFit = async (title:string, height:number) => {
    const body = article(title).locator(".body");
    await expect(body).toHaveCSS("height", `${height}px`);
    const contentHeight = await body.evaluate(node => {
      const style = getComputedStyle(node);
      return node.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    });
    await expect(body.locator("iframe")).toHaveCSS("height", `${contentHeight}px`);
    expect(await body.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
  };
  await expectFit(card.title, 199);
  await expectFit("Short HTML", 48);
  await expect(article("Automatic HTML").locator("iframe")).toHaveCSS("height", "150px");
  await published.getByRole("button", {name:"Resize Published HTML"}).press("ArrowDown");
  await expectFit(card.title, 215);
  await page.setViewportSize({width:320, height:800});
  await page.getByRole("button", {name:"Open workspace cards"}).click();
  await expectFit(card.title, 215);
  const lastRow = viewport.contentFrame().getByText("Row 8");
  await lastRow.scrollIntoViewIfNeeded();
  expect(await lastRow.evaluate(node => node.ownerDocument.scrollingElement!.scrollTop)).toBeGreaterThan(0);
});

test("adds Magpie usage and keeps multiple accounts readable in a narrow drawer", async ({ page }) => {
  test.setTimeout(90000);
  await installMockApi(page);
  const cards: Array<{id:string; kind:string; source:string; title:string; version:number; collapsed:boolean; height:number}> = [];
  await page.route("**/api/workspaces/ws-test/cards", async route => {
    if (route.request().method() === "GET") return route.fulfill({json:cards});
    const change = route.request().postDataJSON();
    if (change.action === "create") {
      cards.push({id:"quota-card", kind:change.kind, source:change.source, title:change.title, version:1, collapsed:false, height:0});
    } else {
      Object.assign(cards[0], change, {version:cards[0].version + 1});
    }
    return route.fulfill({json:{cards}});
  });
  const longPlan = "Enterprise".repeat(10);
  const providers = [
    {id:"first", label:"First provider", accountLabel:"A1", planLabel:longPlan, quotas:[
      {key:"weekly", label:"Weekly", remainingPercent:22, windowPositionPercent:68, resetInSeconds:9000, resetsAt:"2027-02-01T00:00:00Z"},
      {key:"other", label:"Other window", remainingPercent:80, resetsAt:"2027-01-01T00:00:00Z"},
      {key:"due", label:"Daily", remainingPercent:null, expired:true, stale:true},
    ]},
    {id:"second", label:"Second provider", accountLabel:"B2", quotas:[{key:"balance", label:"Balance", remainingPercent:null, display:"$12"}]},
    ...Array.from({length:10}, (_, index) => ({
      id:`extra-${index}`, label:"Shared provider", accountLabel:`Account ${index + 1}`,
      quotas:["Daily", "Monthly"].map(label => ({key:label, label, remainingPercent:53.5, windowPositionPercent:40, resetInSeconds:5400})),
    })),
  ];
  let snapshot = {configured:true, connected:true, stale:true, providers};
  let requests = 0;
  await page.route("**/cards/magpie-quota", async route => {
    requests++;
    return route.fulfill({json:snapshot});
  });
  await page.goto("/w/ws-test/r/project1.task1");
  await page.getByRole("button", {name:"Add card", exact:true}).click();
  expect(requests).toBe(0);
  await page.getByRole("combobox", {name:"Style", exact:true}).selectOption("quota");
  await page.getByRole("button", {name:"Add to workspace"}).click();
  const card = page.locator("#agentPanel article");
  await expect(card.getByText("22% left")).toBeVisible();
  const cursor = card.getByRole("img", {name:"68% of reset window remaining"});
  await expect(cursor).toBeVisible();
  expect(await cursor.evaluate(node=>node.style.left)).toBe("68%");
  await expect(card.getByRole("img")).toHaveCount(21);
  await expect(card.getByText("in 2h 30m", {exact:true})).toBeVisible();
  await expect(card.getByText("Reset due")).toBeVisible();
  await expect(card.locator("time")).toHaveAttribute("datetime", "2027-01-01T00:00:00Z");
  const body = card.locator(".body");
  await expect(body.locator(".status")).toHaveCount(0);
  const filters = card.getByRole("group", {name:"Filter entries"});
  const options = card.locator("summary[aria-label='Options for Magpie usage']");
  for (const width of [1500, 320]) {
    if (width === 320) {
      await page.setViewportSize({width, height:720});
      await page.getByRole("button", {name:"Open workspace cards"}).click();
    }
    await expect(filters).toBeHidden();
    await expect(body.locator("input, details")).toHaveCount(0);
    await expect(body.getByText(longPlan)).toHaveCount(0);
    await expect(body.getByRole("heading", {name:"Shared provider Account 1", exact:true})).toBeVisible();
    const rows = body.locator(".window");
    await expect(rows).toHaveCount(24);
    expect(await rows.evaluateAll(nodes => nodes.every(row => {
      const boxes = Array.from(row.children, child => child.getBoundingClientRect());
      return Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom));
    }))).toBe(true);
    const size = await body.evaluate(node => ({height:node.clientHeight, fits:node.scrollWidth <= node.clientWidth}));
    expect(size.fits).toBe(true);
    expect(size.height).toBeLessThan(1000);
    await test.info().attach(`quota-layout-${width}`, {body:JSON.stringify(size), contentType:"application/json"});
    await options.click();
    await expect(filters.getByRole("checkbox")).toHaveCount(24);
    const menu = await filters.boundingBox();
    expect(menu!.x).toBeGreaterThanOrEqual(0);
    expect(menu!.x + menu!.width).toBeLessThanOrEqual(width);
    await options.click();
  }
  await expect(card.getByText("$12", {exact:true})).toBeVisible();
  await options.click();
  const balance = card.getByRole("checkbox", {name:"Second provider · B2 · Balance"});
  await balance.uncheck();
  await expect(card.getByText("$12", {exact:true})).toHaveCount(0);
  await options.click();
  await expect(filters).toBeHidden();
  await card.getByRole("button", {name:"Magpie usage", exact:true}).click();
  await expect(card.getByText("11 accounts")).toBeVisible();
  await expect(body).toHaveCount(0);
  expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.reload({waitUntil:"domcontentloaded"});
  await page.getByRole("button", {name:"Open workspace cards"}).click();
  await expect(card.getByText("11 accounts")).toBeVisible();
  await options.click();
  await expect(balance).not.toBeChecked();
  await balance.check();
  await expect(card.getByText("12 accounts")).toBeVisible();
  await options.click();
  await card.getByRole("button", {name:/^Magpie usage/}).click();
  await expect(card.getByText("$12", {exact:true})).toBeVisible();
  await options.click();
  await expect(card.locator(".menu").getByRole("button")).toHaveText(["Remove"]);
  await page.setViewportSize({width:1500, height:800});
  for (const [state, message] of [
    [{configured:false, connected:false, stale:false, providers:[]}, "Magpie not configured"],
    [{configured:true, connected:false, stale:false, providers:[]}, "Magpie disconnected"],
    [{configured:true, connected:false, stale:true, providers}, "Magpie disconnected"],
  ] as const) {
    snapshot = {...state, providers:[...state.providers]};
    await page.reload({waitUntil:"domcontentloaded"});
    await expect(card.getByText(message, {exact:true})).toBeVisible();
    await expect(body).not.toContainText("Stale readings");
    if (state.providers.length) await expect(body.getByText("22% left")).toBeVisible();
    await expect(card.getByText("0% left", {exact:true})).toHaveCount(0);
  }
});

test("collapses docked cards and opens a drawer from the details header at narrower widths", async ({ page }) => {
  await page.setViewportSize({ width: 1441, height: 800 });
  await installMockApi(page);
  await page.goto("/w/ws-test/r/project1.task1");

  const panel = page.locator("#agentPanel");
  const details = page.locator("#detailsPanel");
  const sidebar = page.locator("#mobileSidebar");
  const divider = page.locator("#detailsResize");
  const launcher = page.getByRole("button", { name: "Open workspace cards" });
  const collapse = page.getByRole("button", { name: "Collapse workspace cards" });
  const close = page.getByRole("button", { name: "Close workspace cards" });
  const drawer = page.getByRole("dialog", { name: "Workspace cards" });

  await expect(panel).toBeVisible();
  await expect(panel).toHaveCSS("position", "static");
  await expect(launcher).toHaveCount(0);
  const dockedDetailsWidth = (await details.boundingBox())!.width;

  await page.setViewportSize({ width: 1440, height: 800 });
  await expect(panel).toBeHidden();
  await page.setViewportSize({ width: 1441, height: 800 });
  await expect(panel).toBeVisible();

  await collapse.focus();
  await collapse.press("Enter");
  await expect(panel).toBeHidden();
  await expect(divider).toBeHidden();
  await expect(launcher).toBeFocused();
  await expect(details.locator(".details-header > :last-child")).toHaveClass("cards-launch");
  expect((await details.boundingBox())!.width).toBeGreaterThan(dockedDetailsWidth);

  await page.setViewportSize({ width: 1440, height: 800 });
  const drawerDetailsWidth = (await details.boundingBox())!.width;
  await launcher.click();
  await expect(drawer).toBeVisible();
  await expect(panel).toHaveCSS("position", "absolute");
  await expect(panel).toHaveCSS("width", "420px");
  await expect(details).toHaveAttribute("inert", "");
  expect((await details.boundingBox())!.width).toBe(drawerDetailsWidth);
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(launcher).toBeFocused();

  for (const width of [980, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(sidebar).toBeHidden();
    await expect(sidebar.locator(".cards-launch")).toHaveCount(0);
    await launcher.click();
    await expect(drawer).toBeVisible();
    await expect(panel).toHaveCSS("width", `${width}px`);
    await close.click();
    await expect(panel).toBeHidden();
    await expect(launcher).toBeFocused();
  }
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(sidebar).toBeVisible();
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "Close navigation" }).click();

  await page.setViewportSize({ width: 1441, height: 800 });
  await expect(panel).toBeHidden();
  await launcher.press("Space");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveCSS("position", "static");
  await expect(collapse).toBeFocused();
  await expect(divider).toBeVisible();
  expect((await details.boundingBox())!.width).toBe(dockedDetailsWidth);
});

test("ignores saved appearance preferences and keeps responsive layout and pane resizing", async ({ page }) => {
  await installShellMockApi(page);
  await page.goto("/w/ws-a/r/project1.task1");
  await page.evaluate(() => {
    localStorage.setItem("pua.web.themePreference", "riso");
    localStorage.setItem("pua.web.layoutPreference", "split");
    localStorage.setItem("pua.web.fontScales", JSON.stringify({ sidebar: 1.25, details: 0.8, chat: 1.4 }));
  });
  await page.reload();

  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-layout", "three");
  await expect(page.locator("html")).toHaveCSS("--bg", "#f4f5f7");
  await expect(page.locator(".brand-copy strong")).toHaveCSS("font-size", "15px");
  await expect(page.locator(".details-title")).toHaveCSS("font-size", "17px");
  await expect(page.locator("#chatTimeline")).toHaveCSS("font-size", "13px");
  await page.locator("#systemSettingsButton").click();
  const settings = page.getByRole("dialog", { name: "System Settings" });
  await expect(settings.locator(".settings-tab")).toHaveText(["System", "Workspace", "Agents", "Profiles", "Notifications"]);
  await settings.locator(".settings-close").click();

  for (const [handle, offset] of [
    ["#sidebarResize", 32],
    ["#detailsResize", -32],
  ] as const) {
    const box = (await page.locator(handle).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + offset, y);
    await page.mouse.up();
  }
  await page.reload();
  await expect(page.locator("#mobileSidebar")).toHaveCSS("width", "312px");
  await expect(page.locator("#agentPanel")).toHaveCSS("width", "452px");

  for (const [width, layout] of [[1441, "three"], [1440, "two"], [981, "two"], [980, "single"], [390, "single"]] as const) {
    await page.setViewportSize({ width, height: 800 });
    await expect(body).toHaveAttribute("data-layout", layout);
  }
  await expect(page.locator("#detailsPanel #chatTimeline")).toBeVisible();
  await expect(page.locator("#mobileSidebar")).toBeHidden();
  await page.locator("#mobileMenuButton").click();
  await expect(page.locator('#projectTree [data-task-id="project1.task1"]')).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator("#mobileSidebar")).toHaveCSS("width", "844px");
  await expect(page.locator("#mobileSidebarClose")).toBeInViewport();
  await page.setViewportSize({ width: 980, height: 600 });
  await expect(page.locator("#mobileSidebar")).toHaveCSS("width", "980px");
  await page.setViewportSize({ width: 981, height: 600 });
  await expect(page.locator("#mobileSidebar")).toHaveCSS("width", "312px");
  await expect(page.locator("#mobileMenuButton")).toBeHidden();
  await expect(page.locator("#sidebarResize")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("#mobileSidebar")).toBeHidden();
});

test("keeps every task details tab reachable without horizontal scrolling in a 390px mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockApi(page, "project1.task1");
  await page.goto("/w/ws-test/r/project1.task1");

  const panel = page.locator("#detailsPanel");
  const tabs = panel.locator(".details-tabs");
  await expect(tabs).toBeVisible();
  await expect(tabs.locator('[role="tab"]')).toHaveText(["Task", "History", "Artifacts", "Worktrees", "Settings"]);

  // The tab strip itself must not overflow the pane horizontally.
  const tabStrip = await tabs.evaluate((node) => ({ client: node.clientWidth, scroll: node.scrollWidth }));
  expect(tabStrip.scroll).toBeLessThanOrEqual(tabStrip.client);

  // Every tab, including the trailing Settings tab, stays inside the viewport.
  for (const tab of await tabs.locator('[role="tab"]').all()) {
    const box = await tab.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  }

  // The trailing tab can be activated directly, without scrolling it into view.
  const settingsTab = tabs.getByRole("tab", { name: "Settings" });
  await settingsTab.click();
  await expect(settingsTab).toHaveAttribute("aria-selected", "true");
});

test("keeps Project detail tabs at a 44px touch target in a 440px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");

  const panel = page.locator("#detailsPanel");
  const tabs = panel.locator(".details-tabs");
  await expect(tabs).toBeVisible();
  await expect(tabs.locator('[role="tab"]')).toHaveText(["Project", "History", "Artifacts", "Settings"]);

  const tabStrip = await tabs.evaluate((node) => ({ client: node.clientWidth, scroll: node.scrollWidth }));
  expect(tabStrip.scroll).toBeLessThanOrEqual(tabStrip.client);

  for (const tab of await tabs.locator('[role="tab"]').all()) {
    const box = await tab.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(440);
  }

  const documentSize = await page.evaluate(() => ({
    body: document.body.getBoundingClientRect().width,
    html: document.documentElement.getBoundingClientRect().width,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(documentSize.body).toBe(440);
  expect(documentSize.html).toBe(440);
  expect(documentSize.scrollWidth).toBeLessThanOrEqual(documentSize.clientWidth);

  const settingsTab = tabs.getByRole("tab", { name: "Settings" });
  await settingsTab.click();
  await expect(settingsTab).toHaveAttribute("aria-selected", "true");
});

test("keeps the Workspace Generation lifecycle Save target at 44px in a 440px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installShellMockApi(page);
  await page.goto("/w/ws-b");

  const panel = page.locator("#detailsPanel");
  const settingsTab = panel.getByRole("tab", { name: "Settings", exact: true });
  await expect(settingsTab).toBeVisible();
  await settingsTab.click();

  const save = panel.locator(".resource-settings-generation-controls").getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  const saveBox = (await save.boundingBox())!;
  expect(saveBox.height).toBeGreaterThanOrEqual(44);

  const budgets = [
    "Maximum Turns per Generation",
    "Maximum accumulated Turn minutes per Generation",
  ];
  const contentBox = (await panel.locator("#detailsContent").boundingBox())!;
  for (const ariaLabel of budgets) {
    const input = panel.locator(`input[aria-label="${ariaLabel}"]`);
    await expect(input).toHaveAttribute("type", "number");
    await expect(input).toHaveAttribute("aria-label", ariaLabel);
    const geometry = await input.evaluate((element) => {
      const inputBox = element.getBoundingClientRect();
      const labelBox = element.closest("label")?.getBoundingClientRect();
      return {
        input: { x: inputBox.x, right: inputBox.right, height: inputBox.height },
        label: labelBox ? { x: labelBox.x, right: labelBox.right, height: labelBox.height } : null,
      };
    });
    expect(geometry.label).not.toBeNull();
    expect(geometry.input.height).toBeGreaterThanOrEqual(44);
    expect(geometry.label!.height).toBeGreaterThanOrEqual(44);
    for (const box of [geometry.input, geometry.label!]) {
      expect(box.x).toBeGreaterThanOrEqual(contentBox.x);
      expect(box.right).toBeLessThanOrEqual(contentBox.x + contentBox.width + 1);
    }
  }

  // Changing a valid budget still enables the existing Save action; the
  // control remains a normal number input with the same labels and handler.
  await panel.locator('input[aria-label="Maximum Turns per Generation"]').fill("25");
  await expect(save).toBeEnabled();

  expect(saveBox.x).toBeGreaterThanOrEqual(contentBox.x);
  expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(contentBox.x + contentBox.width + 1);
  const overflow = await panel.locator("#detailsContent").evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const documentOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(documentOverflow).toBeLessThanOrEqual(1);
});

test("keeps Scheduler Settings controls at a 44px touch size in a 440px viewport", async ({ page }) => {
  const harness = await installMockApi(page);
  await page.setViewportSize({ width: 440, height: 844 });
  await page.goto("/w/ws-test/r/scheduler");

  const panel = page.locator("#detailsPanel");
  await panel.getByRole("tab", { name: "Settings", exact: true }).click();

  const content = panel.locator("#detailsContent");
  const contentBox = (await content.boundingBox())!;
  const binding = panel.getByRole("button", { name: "Scheduler Agent binding", exact: true });
  const interval = panel.getByRole("spinbutton", { name: "Scheduler wake interval in minutes" });
  const save = panel.locator(".resource-settings-interval:not(.resource-settings-condition-limit):not(.resource-settings-description-limit)").getByRole("button", { name: "Save", exact: true });

  await expect(binding).toHaveAttribute("type", "button");
  await expect(binding).toHaveAttribute("aria-haspopup", "listbox");
  await expect(binding).toHaveAttribute("aria-expanded", "false");
  await expect(interval).toHaveAttribute("type", "number");
  await expect(interval).toHaveAttribute("aria-label", "Scheduler wake interval in minutes");
  await expect(save).toHaveAttribute("type", "button");
  await expect(save).toBeDisabled();

  const conditionLimit = panel.getByRole("spinbutton", { name: "Scheduler condition character limit" });
  const limitSave = panel.locator(".resource-settings-condition-limit").getByRole("button", { name: "Save", exact: true });
  await expect(conditionLimit).toHaveValue("128");
  await expect(limitSave).toBeDisabled();
  const descriptionLimit = panel.getByRole("spinbutton", { name: "Scheduler description character limit" });
  const descriptionSave = panel.locator(".resource-settings-description-limit").getByRole("button", { name: "Save", exact: true });
  await expect(descriptionLimit).toHaveValue("32");
  await expect(descriptionSave).toBeDisabled();

  for (const control of [binding, interval, save, conditionLimit, limitSave, descriptionLimit, descriptionSave]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(contentBox.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(contentBox.x + contentBox.width + 1);
  }

  await binding.click();
  const menu = page.getByRole("listbox", { name: "Scheduler Agent binding", exact: true });
  await expect(menu).toBeVisible();
  await expect(binding).toHaveAttribute("aria-expanded", "true");
  await expect(menu.getByRole("option")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(binding).toHaveAttribute("aria-expanded", "false");

  await interval.fill("45");
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => harness.schedulerBodies.length).toBe(1);
  expect(harness.schedulerBodies[0]).toMatchObject({
    method: "PUT",
    path: "/api/workspaces/ws-test/scheduler/settings",
    body: { agentBinding: { kind: "profile", name: "fast" }, wakeIntervalMinutes: 45 },
  });
  await expect(interval).toHaveValue("45");
  await expect(save).toBeDisabled();

  await expect(conditionLimit).toBeEnabled();
  await conditionLimit.fill("0");
  await expect(conditionLimit).toHaveAttribute("aria-invalid", "true");
  await expect(limitSave).toBeDisabled();
  await conditionLimit.fill("2");
  await expect(limitSave).toBeEnabled();
  await limitSave.click();
  await expect.poll(() => harness.schedulerBodies.length).toBe(2);
  expect(harness.schedulerBodies[1].body).toMatchObject({ wakeIntervalMinutes: 45, conditionMaxChars: 2, descriptionMaxChars: 32 });
  await expect(limitSave).toBeDisabled();
  await expect(conditionLimit).toBeEnabled();
  await descriptionLimit.fill("0");
  await expect(descriptionLimit).toHaveAttribute("aria-invalid", "true");
  await expect(descriptionSave).toBeDisabled();
  await descriptionLimit.fill("2");
  await expect(descriptionSave).toBeEnabled();
  await descriptionSave.click();
  await expect.poll(() => harness.schedulerBodies.length).toBe(3);
  expect(harness.schedulerBodies[2].body).toMatchObject({ wakeIntervalMinutes: 45, conditionMaxChars: 2, descriptionMaxChars: 2 });
  await expect(descriptionSave).toBeDisabled();
  await expect(descriptionLimit).toBeEnabled();
  await panel.getByRole("tab", { name: "Schedules", exact: true }).click();
  await page.locator(".schedule-list-heading").getByRole("button", { name: "Add schedule" }).click();
  const addSchedule = page.getByRole("dialog").getByRole("button", { name: "Add schedule", exact: true });
  await page.getByLabel("Description", { exact: true }).fill("Check");
  await page.getByLabel("Condition", { exact: true }).fill("\u4e2d😀\u4e2d");
  await expect(addSchedule).toBeDisabled();
  await page.getByLabel("Condition", { exact: true }).fill("\u4e2d😀");
  await expect(addSchedule).toBeDisabled();
  await page.getByLabel("Description", { exact: true }).fill(" \u4e2d😀 ");
  await expect(page.getByRole("dialog").getByText("Description (2/2)")).toBeVisible();
  await expect(addSchedule).toBeEnabled();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await panel.getByRole("tab", { name: "Settings", exact: true }).click();
  const detailsSize = await content.evaluate((node) => ({ clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }));
  expect(detailsSize.scrollWidth).toBeLessThanOrEqual(detailsSize.clientWidth);
  const documentSize = await page.evaluate(() => ({
    body: document.body.getBoundingClientRect().width,
    html: document.documentElement.getBoundingClientRect().width,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(documentSize.body).toBe(440);
  expect(documentSize.html).toBe(440);
  expect(documentSize.scrollWidth).toBeLessThanOrEqual(documentSize.clientWidth);
});

test("opens read-only System information by default", async ({ page }) => {
  await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");

  await page.locator("#systemSettingsButton").click();
  const settings = page.getByRole("dialog", { name: "System Settings" });
  await expect(settings.getByRole("button", { name: "System" })).toHaveAttribute("aria-current", "page");
  const panel = settings.locator('[data-component-owner="system-info-panel"]');
  await expect(panel.getByRole("heading", { name: "System Information" })).toBeVisible();
  await expect(panel).toContainText("/tmp/pua/serve.json");
  await expect(panel).toContainText("/tmp/pua-e2e");
  await expect(panel).toContainText("/tmp/agenthub/sessions");
  await expect(panel.locator("input, select, textarea, [type=submit]")).toHaveCount(0);

  const cards = panel.locator(".system-info-card");
  await expect(cards).toHaveCount(2);
  const puaBox = (await cards.nth(0).boundingBox())!;
  const agentHubBox = (await cards.nth(1).boundingBox())!;
  expect(agentHubBox.y).toBeGreaterThanOrEqual(puaBox.y + puaBox.height);
});

test("shows an unavailable AgentHub without hiding PUA system information", async ({ page }) => {
  await installMockApi(page, "project1");
  await page.route("**/api/settings/system", (route) => json(route, {
    ...mockSystemInfo([{ name: "Isolated E2E", path: "/tmp/pua-e2e" }]),
    agentHub: {
      mode: "external", address: "127.0.0.1", port: "4646", endpoint: "http://127.0.0.1:4646/agenthub",
      connected: false, compatible: false, version: "", paths: { config: "", sessions: "", archive: "", logs: "" }, error: "connection refused",
    },
  }));
  await page.goto("/w/ws-test/r/project1");

  await page.locator("#systemSettingsButton").click();
  const panel = page.locator('[data-component-owner="system-info-panel"]');
  await expect(panel).toContainText("Unavailable");
  await expect(panel).toContainText("connection refused");
  await expect(panel).toContainText("/tmp/pua/serve.json");
});

test("keeps every System Settings tab reachable without horizontal scrolling in a 390px mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");

  await page.locator("#mobileMenuButton").click();
  await page.locator("#systemSettingsButton").click();
  const settings = page.getByRole("dialog", { name: "System Settings" });
  const tabs = settings.locator(".settings-tabs");
  await expect(tabs).toBeVisible();
  await expect(tabs.locator(".settings-tab")).toHaveText(["System", "Workspace", "Agents", "Profiles", "Notifications"]);

  // The tab strip itself must not overflow the modal horizontally.
  const tabStrip = await tabs.evaluate((node) => ({ client: node.clientWidth, scroll: node.scrollWidth }));
  expect(tabStrip.scroll).toBeLessThanOrEqual(tabStrip.client);

  // Every tab, including the trailing Agents/Profiles/Notifications tabs, stays inside the viewport.
  for (const tab of await tabs.locator(".settings-tab").all()) {
    const box = await tab.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  }

  // The trailing tab can be activated directly, without scrolling it into view.
  const notificationsTab = tabs.locator(".settings-tab", { hasText: "Notifications" });
  await notificationsTab.click();
  await expect(notificationsTab).toHaveAttribute("aria-current", "page");
});

test("keeps the System Settings close control in the dialog header at a 220px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 220, height: 844 });
  await installMockApi(page, "project1");
  await page.goto("/w/ws-test/r/project1");

  await page.locator("#mobileMenuButton").click();
  await page.locator("#systemSettingsButton").click();
  const settings = page.getByRole("dialog", { name: "System Settings" });
  const close = settings.locator(".settings-close");
  await expect(close).toBeVisible();
  const heading = settings.locator("h2", { hasText: "System Information" });
  await expect(heading).toBeVisible();

  // The close control keeps its own header row above the content heading
  // instead of sharing the heading's line (the 220px regression).
  await expect.poll(async () => Math.round((await close.boundingBox())?.width || 0)).toBe(44);
  const closeBox = (await close.boundingBox())!;
  const headingBox = (await heading.boundingBox())!;
  expect(closeBox.width).toBe(44);
  expect(closeBox.height).toBe(44);
  expect(closeBox.y + closeBox.height).toBeLessThanOrEqual(headingBox.y);

  // The close control stays fully inside the narrow modal.
  const modalBox = (await settings.boundingBox())!;
  expect(closeBox.x).toBeGreaterThanOrEqual(modalBox.x);
  expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(modalBox.x + modalBox.width + 1);
  const contentOverflow = await settings.locator(".settings-content").evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(contentOverflow).toBeLessThanOrEqual(0);

  // Scrolling the panel content does not move the close control.
  await settings.locator(".settings-body").evaluate((node) => node.scrollTo(0, 400));
  const scrolledCloseBox = (await close.boundingBox())!;
  expect(Math.abs(scrolledCloseBox.y - closeBox.y)).toBeLessThanOrEqual(1);

  // And it still closes the dialog.
  await close.click();
  await expect(settings).toBeHidden();
});

test("keeps Profiles settings cards inside the 390px mobile viewport without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMockApi(page, "project1.task1");
  // Later-registered routes win: serve profiles with realistic long
  // descriptions like the production environment that surfaced the bug.
  const describedProfiles = [
    { key: "default", description: "Balanced, recommended agent", agentName: "test-agent" },
    { key: "fast", description: "Faster responses for simple tasks", agentName: "test-agent" },
    { key: "reasoning", description: "More thorough reasoning for complex tasks", agentName: "other-agent" },
  ];
  await page.route("**/api/workspaces", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        version: 3,
        activeId: "ws-test",
        workspaces: [{ id: "ws-test", name: "Isolated E2E", path: "/tmp/pua-e2e" }],
        agentProfiles: describedProfiles,
      }),
    });
  });
  await page.route("**/api/settings/agenthub", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        config: { agentProfiles: describedProfiles },
        connected: true,
        compatible: true,
        catalog: {
          providers: [{ id: "test", name: "Test Provider" }],
          agents: ["test-agent", "other-agent"].map((name) => ({ name, providerId: "test", available: true })),
          probes: [],
        },
      }),
    });
  });
  await page.goto("/w/ws-test/r/project1.task1");

  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.locator("#systemSettingsButton").click();
  const settings = page.getByRole("dialog", { name: "System Settings" });
  await settings.getByRole("button", { name: "Profiles" }).click();
  const addProfile = settings.getByRole("button", { name: "Add profile" });
  await expect(addProfile).toBeVisible();

  const assertNoHorizontalOverflow = async () => {
    // The settings content viewport must not grow a horizontal scrollbar.
    const overflow = await settings.locator(".settings-content").evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    // Every profile card, its delete action and the Add profile button stay
    // inside the modal content area.
    const contentBox = (await settings.locator(".settings-content").boundingBox())!;
    for (const card of await settings.locator(".settings-profile-card").all()) {
      const box = await card.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(contentBox.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(contentBox.x + contentBox.width + 1);
    }
    for (const action of await settings.locator(".settings-profile-card .icon-button.danger").all()) {
      const box = await action.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(contentBox.x + contentBox.width + 1);
    }
    const addBox = (await addProfile.boundingBox())!;
    expect(addBox.x + addBox.width).toBeLessThanOrEqual(contentBox.x + contentBox.width + 1);
  };
  await assertNoHorizontalOverflow();

  // Expanding a card to edit it must not reintroduce overflow either.
  await settings.getByRole("button", { name: "Delete profile reasoning" }).waitFor();
  await settings.locator(".settings-profile-card-toggle", { hasText: "reasoning" }).click();
  await expect(settings.getByLabel("Summary")).toBeVisible();
  await assertNoHorizontalOverflow();
});

test("keeps Workspace settings card actions inside a 440px mobile viewport without clipping", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 844 });
  await installMockApi(page, "project1");
  // Later-registered routes win: list several workspaces like the production
  // environment that surfaced the clipped "PUA default" action buttons.
  await page.route("**/api/workspaces", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        version: 3,
        activeId: "ws-test",
        workspaces: [
          { id: "ws-test", name: "Isolated E2E", path: "/tmp/pua-e2e" },
          { id: "ws-alpha", name: "Alpha Projects", path: "/tmp/pua-alpha" },
          { id: "ws-beta", name: "Beta Projects", path: "/tmp/pua-beta" },
        ],
        agentProfiles: [{ key: "default", agentName: "test-agent" }],
      }),
    });
  });
  await page.goto("/w/ws-test/r/project1");

  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.locator("#systemSettingsButton").click();
  const settings = page.getByRole("dialog", { name: "System Settings" });
  await settings.getByRole("button", { name: "Workspace", exact: true }).click();
  const entries = settings.locator(".settings-workspace-entry");
  await expect(entries).toHaveCount(3);

  // The settings content viewport must not grow a horizontal scrollbar.
  const content = settings.locator(".settings-content");
  const overflow = await content.evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  // Every workspace card action (icon picker, rename, remove) stays fully
  // inside the modal content area instead of being clipped past its left edge.
  const contentBox = (await content.boundingBox())!;
  for (const entry of await entries.all()) {
    for (const action of await entry.locator(".settings-row-actions button").all()) {
      const box = await action.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(contentBox.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(contentBox.x + contentBox.width + 1);
    }
  }
});

test("expanded execution Turns stay live and read-only alongside the Chat composer", async ({ page }, testInfo) => {
  const harness = await installMockApi(page);
  let revision = 10;
  let open = true;
  let running = true;
  let dialogueBinding = { kind: "profile", name: "default" };
  const writes: string[] = [];
  const streams: string[] = [];
  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    const records: Array<{ url: string; closed: boolean }> = [];
    (window as unknown as { eventStreams: typeof records }).eventStreams = records;
    window.EventSource = class extends NativeEventSource {
      record: { url: string; closed: boolean };
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        this.record = { url: String(url), closed: false }; records.push(this.record);
      }
      close() { this.record.closed = true; super.close(); }
    };
  });
  await page.route("**/api/workspaces/ws-test/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (req.method() !== "GET") writes.push(path);
    if (path.endsWith("/chats")) return json(route, { chats: [] });
    const match = path.match(/\/resources\/([^/]+)(\/chat\/runtime)?\/(.*)$/);
    if (!match) return route.fallback();
    const resourceId = decodeURIComponent(match[1]), dialogue = Boolean(match[2]), op = match[3];
    const channel = dialogue ? "dialogue" : "execution";
    const generationId = `gen-${channel}-${resourceId}`, sessionId = `session-${channel}-${resourceId}`;
    const generation = { generation: 1, generationId, status: running ? "running" : "idle", agentName: "test-agent", createdAt: now };
    const turn = { reference: `ref-${channel}`, turnId: "turn-1", closed: false, status: "active", startEventId: 1, lastEventId: 3, startedAt: now, generation };
    const chat = () => ({id:"chat-test",resourceId,open,epoch:1,binding:dialogueBinding,intervalSeconds:0,messages:[{id:"public-1",role:"agent",text:"Public conversation remains separate",createdAt:now}]});
    if (op === "chat") return json(route, chat());
    if (op === "chat/read") return json(route, chat());
    if (op === "chat/close" || op === "chat/open") { open = op.endsWith("open"); return json(route,chat()); }
    if (op === "chat/binding") { dialogueBinding=req.postDataJSON().binding;return json(route,chat()); }
    if (op === "status") return json(route,{resourceId,generation,sessionState:running?"working":"idle",session:{id:sessionId,state:running?"running":"idle",currentTurnId:running?"turn-1":""},waitingMessages:[],acceptsMessages:true});
    if (op === "history/turns") return json(route,{resourceId,segments:[{generation,turns:[turn]}],page:{hasMore:false}});
    if (op.startsWith("history/turns/ref-")) return json(route,{turn,latestEventId:3,items:[
      {type:"message",role:"user",text:`${channel} trigger for ${resourceId}`,startEventId:1,endEventId:1},
      {type:"message",role:"assistant",text:Array.from({length:20},(_,i)=>`${channel} history paragraph ${i+1}`).join("\n\n"),startEventId:2,endEventId:2},
      {type:"tool",callId:"tool-1",name:"Command",summary:`echo ${channel}`,status:"completed",startEventId:3,endEventId:3},
    ]});
    if (op === "events") {
      const events = [
        {id:1,type:"message.user",data:{role:"user",text:`${channel} trigger for ${resourceId}`}},
        {id:2,type:"message.assistant.delta",data:{role:"assistant",text:Array.from({length:20},(_,i)=>`${channel} history paragraph ${i+1}`).join("\n\n")}},
        {id:3,type:"tool.call",data:{schemaVersion:1,callId:"tool-1",operation:"finish",toolKind:"command",name:"Command",summary:`echo ${channel}`,status:"completed",output:{text:"tool output verified",mode:"replace"}}},
      ];
      const frames=events.filter(e=>e.id>Number(url.searchParams.get("after")||0)).map(e=>({schema:"agenthub.semantic-events.v1",cursor:e.id,mode:"replace",source:{eventId:e.id,type:e.type,sessionId,turnId:"turn-1",time:now},events:[{id:`sem_${e.id}_0`,sourceEventId:e.id,index:0,type:e.type,sessionId,turnId:"turn-1",time:now,data:e.data}]}));
      return json(route,{schema:"agenthub.semantic-events.v1",frames,latestCursor:3,page:{hasMore:false,nextAfter:3}});
    }
    if (op === "stream") {
      streams.push(req.url());
      const type="message.assistant.delta";
      const frame={schema:"agenthub.semantic-events.v1",cursor:revision,mode:"replace",source:{eventId:revision,type,sessionId,turnId:"turn-1",time:now},events:[{id:`sem_${revision}_0`,sourceEventId:revision,index:0,type,sessionId,turnId:"turn-1",time:now,data:{role:"assistant",text:`${channel} live revision ${revision}`}}]};
      return route.fulfill({status:200,contentType:"text/event-stream",body:`retry: 200\nid: ${revision}\ndata: ${JSON.stringify(frame)}\n\n`});
    }
    return route.fallback();
  });
  await page.goto("/w/ws-test/r/project1.task1");
  const details=page.locator("#detailsPanel");
  await details.getByRole("textbox",{name:"Chat message"}).fill("Draft across Turn details");
  const turnChip = details.getByRole("button", { name: /^Turn · Unknown source/ });
  await turnChip.click();
  await expect(details).toContainText("execution live revision 10");
  await expect(details.locator('[data-component-owner="event-timeline"]').first()).toBeVisible();
  await expect(details.getByRole("textbox",{name:"Chat message"})).toBeVisible();
  await expect(details.locator(".agent-message-row")).toContainText(["execution trigger", "execution history paragraph", "execution live revision"]);
  const geometry=await details.locator("#chatTimeline").evaluate(el=>({client:el.clientHeight,scroll:el.scrollHeight,overflow:getComputedStyle(el).overflowY}));
  expect(geometry.client).toBeGreaterThan(100);expect(geometry.scroll).toBeGreaterThan(geometry.client);expect(geometry.overflow).toBe("auto");
  revision=11;
  await expect(details).toContainText("execution live revision 11");
  await details.locator(".agent-activity-group > summary").click();
  await details.locator(".agent-tool-item > summary").click();
  await expect(details.getByText("tool output verified",{exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath("execution-events.png")});
  await expect(details.getByRole("tab",{name:"Dialog events",exact:true})).toHaveCount(0);
  expect(streams.some(s=>s.includes("/chat/runtime/"))).toBe(false);
  await expect(page.getByLabel("Dialogue controls")).toHaveCount(0);
  await expect(turnChip).toHaveAttribute("aria-expanded","true");
  running=false;
  await expect(details.locator(".turn-working-indicator")).toHaveCount(0);
  expect(writes.filter(p=>/\/(timer|messages|approval)$/.test(p))).toEqual([]);
  expect(harness.inputBodies).toHaveLength(0);
  await turnChip.click();
  await expect(turnChip).toHaveAttribute("aria-expanded","false");
  await expect(details.getByRole("textbox",{name:"Chat message"})).toHaveValue("Draft across Turn details");
  await page.getByRole("button",{name:"Chat options",exact:true}).click();
  await page.getByRole("button",{name:"Close chat",exact:true}).click();
  await expect(page.getByText("Public conversation remains separate",{exact:true})).toBeVisible();
  await expect(details.getByRole("textbox",{name:"Chat message"})).toHaveCount(0);
  await expect(turnChip).toHaveAttribute("aria-expanded","true");
  await expect(details.locator(".expanded-history")).toBeVisible();
  await page.getByRole("button",{name:"Reopen chat",exact:true}).click();
  await expect(page.getByText("Public conversation remains separate",{exact:true})).toBeVisible();
});

test("unifies mixed Turn icons, Generation markers, shared messages and waiting previews", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await installMockApi(page);
  const epoch = (offset: number) => new Date(Date.parse(now) + offset * 1000).toISOString();
  const generation = (number: number) => ({
    generation: number, generationId: `mixed-${number}`, status: "idle", agentName: "Test Agent",
    provider: "Fixture Provider", model: "Fixture Model", createdAt: epoch(number * 100),
  });
  const gen1 = generation(1), gen2 = generation(2), gen3 = generation(3);
  const turn = (label: string, offset: number, type: string | undefined, sender: string | undefined, gen = gen2) => ({
    reference: `ref-${label}`, turnId: label, closed: true, status: "completed", startedAt: epoch(offset),
    triggerRole: type, triggerSender: sender ? { id: sender } : undefined,
    triggerMessageId: `mail-${label}`, triggerPreview: label === "agent" ? "Long request ".repeat(120) : `${label} body`,
    eventCount: 3, startEventId: offset, lastEventId: offset + 2, generation: gen,
  });
  const agent = turn("agent", 201, "agent", "project1.task2");
  const system = turn("system", 202, "system", "PUA");
  const scheduler = { ...turn("schedule", 203, "system", undefined), triggerType: "schedule_exact_due" };
  const user = { ...turn("user", 221, "user", "User"), eventCount: 4, lastEventId: 224 };
  const lost = turn("unknown", 222, undefined, undefined);
  const older = turn("older", 101, "system", "Older generation", gen1);
  const delivered = turn("delivered", 320, "agent", "project1.task2", gen3);
  const next = turn("next", 321, "system", undefined, gen3);
  const mixed = [agent, system, scheduler, ...Array.from({ length: 8 }, (_, index) => turn(`extra-${index}`, 204 + index, "system", `Worker ${index}`)), user, lost];
  const input = { id: "visible-input", role: "user", sender: "User", text: "Visible user message", createdAt: epoch(220), inputMessageIds: [user.triggerMessageId] };
  const output = { id: "visible-output", role: "agent", sender: "Test Agent", text: "Visible reply", createdAt: epoch(223), turnId: user.turnId, startEventId: 222 };
  const final = { ...output, id: "visible-final", text: "Visible final reply", createdAt: epoch(224), startEventId: 224 };
  const waiting = [
    { messageId: delivered.triggerMessageId, role: "agent", sender: { id: "project1.task2" }, text: "Waiting request preview" },
    { messageId: "mail-scheduled-next", type: "scheduler_tick", text: "Upcoming schedule preview" },
  ];
  let open = false, chatEpoch = 0, current = gen2, historyDenied = false;
  let pending = waiting.slice();
  const historyRequests: string[] = [];
  await page.route("**/api/workspaces/ws-test/resources/project1.task1/**", async route => {
    const request = route.request(), url = new URL(request.url());
    const op = url.pathname.split("/project1.task1/")[1];
    if (op === "status") return json(route, { generation: current, sessionState: "idle", waitingMessages: pending, messages: { waiting: pending.length } });
    if (op === "chat/open") { open = true; chatEpoch++; }
    if (op === "chat/close") open = false;
    if (op === "chat" || op === "chat/open" || op === "chat/close") return json(route, {
      id: "mixed-chat", open, epoch: chatEpoch, unreadCount: 0, messages: chatEpoch ? [input, output, final] : [],
    });
    if (!op.startsWith("history/")) return route.fallback();
    historyRequests.push(`${op}:${request.headers()["x-pua-user"]}`);
    if (historyDenied) return route.fulfill({ status: 403, contentType: "application/json", body: '{"error":"Denied"}' });
    if (op === "history/turns") {
      const before = url.searchParams.has("cursor");
      const segments = before
        ? [{ generation: gen1, turns: [older] }, { generation: gen2, turns: [agent] }]
        : [{ generation: gen2, turns: mixed }, ...(current === gen3 ? [{ generation: gen3, turns: [delivered, next] }] : [])];
      return json(route, { segments, page: { hasMore: !before, nextCursor: before ? undefined : "earlier" } });
    }
    const selected = [...mixed, older, delivered, next].find(candidate => op.endsWith(`/${candidate.reference}`));
    if (!selected) return route.fallback();
    const items = selected === user ? [
      { type: "message", role: "user", messageId: user.triggerMessageId, text: input.text, startEventId: 221 },
      { type: "message", role: "assistant", text: output.text, startEventId: 222 },
      { type: "message", role: "assistant", text: "Unpublished detail", startEventId: 223 },
      { type: "message", role: "assistant", text: final.text, startEventId: final.startEventId },
    ] : [{ type: "message", role: "assistant", text: `${selected.turnId} detail [Project spec](/project1/spec.md)`, startEventId: selected.lastEventId }];
    return json(route, { turn: selected, latestEventId: selected.lastEventId, items });
  });

  await page.goto("/w/ws-test/r/project1.task1");
  const chat = page.getByRole("region", { name: "Resource chat" }), gen2Marker = chat.locator('[data-generation-id="mixed-2"]');
  const chips = chat.locator(".history-chip[data-chat-row] button"), allDetails = chat.locator(".expanded-history");
  const agentChip = chat.getByRole("button", { name: "Turn · Task Agent · project1.task2" });
  const schedulerChip = chat.getByRole("button", { name: "Turn · Scheduler" });
  await expect(chips).toHaveCount(13);
  await expect(chat.getByRole("button", { name: "Open chat", exact: true })).toBeVisible();
  await expect(chat.getByRole("textbox", { name: "Chat message" })).toHaveCount(0);
  await expect(chat.getByRole("button", { name: "Turn · Unknown source" })).toBeVisible();
  expect(await agentChip.boundingBox()).toMatchObject({ y: (await schedulerChip.boundingBox())!.y });
  await agentChip.hover();
  await expect(chat.getByRole("tooltip")).toContainText("Long request");
  await expect(chat.getByRole("tooltip")).toHaveCSS("position", "fixed");
  expect((await chat.getByRole("tooltip").textContent())!.length).toBeLessThan(550);
  await agentChip.click();
  const agentDetails = allDetails.filter({ hasText: "agent detail" });
  await expect(agentDetails.getByText("Project spec", { exact: true })).toBeVisible();
  await agentDetails.getByRole("button", { name: "Collapse turn" }).click();
  await expect(agentChip).toBeFocused();
  await expect(agentChip).toHaveAttribute("aria-expanded", "false");

  await chat.getByRole("button", { name: "Load older Turns", exact: true }).click();
  await expect(chat.locator("[data-generation-id]")).toHaveCount(2);
  await expect(gen2Marker).toHaveCount(1);
  await expect(chat.getByRole("button", { name: "Load older Turns", exact: true })).toHaveCount(0);
  await chat.getByRole("button", { name: "Open chat", exact: true }).click();
  await expect(chat.getByRole("textbox", { name: "Chat message" })).toBeVisible();
  await expect(chat.locator("article")).toHaveText([/Visible user message/, /Visible reply/, /Visible final reply/]);
  await chat.getByRole("button", { name: "Turn · User", exact: true }).click();
  await expect(allDetails).toContainText("Unpublished detail");
  await expect(allDetails).toContainText("Visible user message");
  await expect(allDetails).toContainText("Visible reply");
  await expect(chat.getByText("Visible reply", { exact: true })).toHaveCount(2);
  await expect(chat.getByText("Visible final reply", { exact: true })).toHaveCount(2);
  await allDetails.getByRole("button", { name: "Collapse turn" }).click();
  await chat.getByRole("button", { name: "Chat options" }).click();
  await chat.getByRole("button", { name: "Close chat", exact: true }).click();
  await expect(chat.getByRole("button", { name: "Reopen chat" })).toBeFocused();
  await expect(chat.getByRole("textbox", { name: "Chat message" })).toHaveCount(0);

  await expect(chat.getByRole("group", { name: "Waiting messages" }).locator("button")).toHaveCount(2);
  current = gen3;
  await expect(chat.locator('[data-generation-id="mixed-3"]')).toBeVisible();
  await expect(chat.locator('[data-generation-id="mixed-1"]')).toHaveCount(1);
  await expect(gen2Marker).toHaveCount(1);
  await expect(chat.getByRole("button", { name: "Waiting · Task Agent · project1.task2" })).toHaveCount(0);
  await expect(chat.getByRole("button", { name: "Load older Turns", exact: true })).toHaveCount(0);
  pending = [...waiting.slice(1), { messageId: "mail-new", role: "system", sender: { id: "PUA" }, text: "New waiting preview" }];
  await expect(chat.getByRole("button", { name: "Waiting · System · PUA" })).toBeVisible();
  await expect(chat.getByRole("button", { name: "Turn · System", exact: true }).last()).toHaveAttribute("aria-expanded", "true");
  await expect(allDetails).toContainText("next detail");
  await allDetails.getByRole("button", { name: "Collapse turn" }).click();
  await chat.getByRole("button", { name: "Reopen chat" }).click();
  await expect(chat.getByRole("textbox", { name: "Chat message" })).toBeFocused();

  await page.setViewportSize({ width: 370, height: 780 });
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const scheduled = chat.getByRole("button", { name: "Waiting · Scheduler" });
  await scheduled.scrollIntoViewIfNeeded();
  const waitBox = (await scheduled.boundingBox())!;
  expect(waitBox.width).toBeGreaterThanOrEqual(44);
  const tap = async (box: { x: number; y: number; width: number; height: number }) => {
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await tap(waitBox);
  await expect(chat.getByRole("tooltip")).toContainText("Upcoming schedule preview");
  await tap(waitBox);
  await expect(chat.getByRole("tooltip")).toHaveCount(0);
  await schedulerChip.scrollIntoViewIfNeeded();
  await tap((await schedulerChip.boundingBox())!);
  await expect(allDetails).toContainText("schedule detail");
  await expect(chat.locator("[data-generation-id]")).toHaveCount(3);
  expect(await gen2Marker.evaluate(element => Math.abs(element.clientWidth - element.parentElement!.clientWidth))).toBeLessThan(3);
  const chipRows = await chat.locator(".history-chip").evaluateAll(elements => new Set(elements.slice(1, 12).map(element => element.getBoundingClientRect().top)).size);
  expect(chipRows).toBeGreaterThan(1);
  await page.screenshot({ path: testInfo.outputPath("unified-chat-touch.png") });

  await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await allDetails.getByRole("button", { name: "Collapse turn" }).click();
  await page.keyboard.press("Shift+Tab");
  await expect(chat.getByRole("tooltip")).toContainText("system body");
  await page.keyboard.press("Escape");
  await expect(chat.getByRole("tooltip")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(allDetails).toContainText("system detail");
  expect(historyRequests.every(request => request.endsWith(":User"))).toBe(true);

  historyDenied = true;
  await page.reload();
  await expect(chat.getByText("Execution history unavailable.", { exact: false })).toBeVisible();
  await expect(chips).toHaveCount(0);
  await expect(chat.locator("article")).toHaveCount(3);
  await expect(chat.getByRole("textbox", { name: "Chat message" })).toBeVisible();
});

for (const width of [1500, 440]) {
  test(`follows the latest Turn with Chat closed at ${width}px`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    const generation = { generation: 1, generationId: "follow", status: "idle", createdAt: now };
    const sessionId = "follow-session";
    const makeTurn = (turnId: string, startEventId: number, closed: boolean) => ({
      reference: `ref-${turnId}`, turnId, closed, status: closed ? "completed" : "active",
      startedAt: new Date(Date.parse(now) + startEventId * 1000).toISOString(),
      startEventId, lastEventId: startEventId + 1, eventCount: 2, triggerRole: "system", generation,
    });
    const turns = [makeTurn("older", 1, true), makeTurn("initial", 10, true)];
    const schema = "agenthub.semantic-events.v1";
    let open = false;
    let liveEventId = 0;
    let streamedEventId = 0;
    const frame = (turn: typeof turns[number], eventId: number, text: string) => {
      const type = "message.assistant.delta";
      const source = { eventId, type, sessionId, turnId: turn.turnId, time: turn.startedAt };
      return { schema, cursor: eventId, mode: "replace", source, events: [
        { ...source, id: `event-${eventId}`, sourceEventId: eventId, index: 0, data: { role: "assistant", text } },
      ] };
    };
    await page.route("**/api/workspaces/ws-test/resources/project1.task1/**", async route => {
      const request = route.request(), url = new URL(request.url());
      const op = url.pathname.split("/project1.task1/")[1];
      const latest = turns.at(-1)!;
      const state = latest.closed ? "idle" : "running";
      if (op === "status") return json(route, {
        generation: { ...generation, status: state, turnNumber: turns.length },
        sessionState: latest.closed ? "idle" : "working",
        session: { id: sessionId, state, currentTurnId: latest.closed ? undefined : latest.turnId },
        waitingMessages: [],
      });
      if (op === "chat/open") open = true;
      if (op === "chat" || op === "chat/open") return json(route, {
        id: "follow-chat", open, epoch: open ? 1 : 0, unreadCount: 0, messages: [],
      });
      if (op === "history/turns") return json(route, { segments: [{ generation, turns }], page: { hasMore: false } });
      const turn = turns.find(candidate => op === `history/turns/${candidate.reference}`);
      if (turn) return json(route, { turn, latestEventId: turn.lastEventId, items: [
        { type: "message", role: "assistant", text: `${turn.turnId} detail`, startEventId: turn.lastEventId },
      ] });
      if (op === "events") return json(route, { schema, frames: [frame(latest, latest.startEventId + 1, `${latest.turnId} detail`)], page: { hasMore: false } });
      if (op === "stream") {
        let data = "";
        if (liveEventId > streamedEventId) {
          streamedEventId = liveEventId;
          data = `id: ${liveEventId}\ndata: ${JSON.stringify(frame(latest, liveEventId, `Live update ${liveEventId}`))}\n\n`;
        }
        return route.fulfill({ status: 200, contentType: "text/event-stream", body: `retry: 200\n\n${data}` });
      }
      return route.fallback();
    });
    await page.goto("/w/ws-test/r/project1.task1");
    const chat = page.locator("#chatTimeline");
    const details = chat.locator(".expanded-history");
    const chip = (turnId: string) => chat.locator(`[data-turn-chip="follow:${turnId}"] button`);
    await expect(details).toHaveText([/initial detail/], { timeout: 15_000 });
    await expect(chip("older")).toHaveAttribute("aria-expanded", "false");
    await chip("older").click();
    await expect(details).toHaveText([/older detail/, /initial detail/]);

    const running = makeTurn("running", 20, false);
    turns.push(running);
    await expect(details).toHaveText([/older detail/, /running detail/]);
    await expect(chip("initial")).toHaveAttribute("aria-expanded", "false");
    liveEventId = 22;
    await expect(details.last()).toContainText("Live update 22");
    expect(await chat.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(width);

    await details.last().getByRole("button", { name: "Collapse turn" }).click();
    running.closed = true;
    running.status = "completed";
    await expect(chip("running")).toHaveAccessibleName("Turn · System");
    await expect(chip("running")).toHaveAttribute("aria-expanded", "false");
    await expect(details).toHaveText([/older detail/]);

    turns.push(makeTurn("next", 30, true));
    await expect(details).toHaveText([/older detail/, /next detail/]);
    await chip("next").click();
    await expect(details).toHaveText([/older detail/]);
    await page.getByRole("tab", { name: "Spec", exact: true }).click();
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    await expect(details).toHaveText([/older detail/, /next detail/]);

    const dock = page.locator(".public-chat-dock");
    await dock.getByRole("button", { name: "Open chat", exact: true }).click();
    await expect(dock.getByRole("textbox", { name: "Chat message" })).toBeVisible();
    turns.push(makeTurn("chat-open", 40, true));
    await expect(chip("chat-open")).toHaveAttribute("aria-expanded", "false");
    await expect(details).toHaveText([/older detail/]);
  });
}

for (const width of [1500, 440]) {
  test(`expands the active Turn above Waiting at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    const generation = { ...resourceGeneration, status: "running" };
    const [completed] = resourceTurnSummaries();
    const running = {
      reference: "ref-turn-stream", turnId: "turn-stream", closed: false, status: "active", triggerRole: "agent",
      startedAt: new Date(Date.parse(now) + 60_000).toISOString(), eventCount: 2, startEventId: 101, lastEventId: 102, generation,
    };
    let waitingMessages = [{ messageId: "msg-waiting", role: "agent", text: "Queued work" }];
    const resourceApi = "**/api/workspaces/ws-test/resources/project1.task1";
    await page.route(`${resourceApi}/status`, route => json(route, {
      generation, sessionState: "working", session: { id: "session-1", state: "running", currentTurnId: running.turnId },
      waitingMessages,
    }));
    await page.route(`${resourceApi}/chat?*`, route => json(route, { id: "test-chat", open: true, epoch: 1, unreadCount: 0, messages: [] }));
    await page.route(`${resourceApi}/history/turns?*`, route => json(route, {
      segments: [{ generation, turns: [completed, running] }], page: { hasMore: false },
    }));
    await page.route(`${resourceApi}/history/turns/${running.reference}`, route => json(route, {
      turn: running, latestEventId: running.lastEventId, items: [],
    }));
    const schema = "agenthub.semantic-events.v1";
    const source = { eventId: running.lastEventId, time: running.startedAt, type: "message.assistant.delta", sessionId: "session-1", turnId: running.turnId };
    await page.route(`${resourceApi}/events?*`, route => json(route, { schema, frames: [{
      schema, cursor: source.eventId, mode: "replace", source, events: [
        { ...source, id: "event-running", sourceEventId: source.eventId, index: 0, data: { text: "Running Turn output" } },
      ],
    }], page: { hasMore: false } }));
    await page.route(`${resourceApi}/stream?*`, route => route.fulfill({ status: 204 }));
    await page.goto("/w/ws-test/r/project1.task1");
    const chat = page.locator("#chatTimeline");
    const controls = chat.getByRole("group", { name: "Execution controls" });
    const queue = chat.getByRole("group", { name: "Waiting messages" });
    const activeChip = controls.getByRole("button", { name: "Turn · Agent · active", exact: true });
    const activeDetails = chat.locator('[aria-label="Execution controls"] + .expanded-history');
    const historyChip = chat.locator(`[data-turn-chip="gen-1:${completed.turnId}"]`);
    const historyDetails = chat.locator(`[data-turn-chip="gen-1:${completed.turnId}"] + .expanded-history`);
    await historyChip.getByRole("button").click();
    await expect(historyDetails).toContainText("gen-1 baseline message 1");
    await activeChip.click();
    await expect(activeDetails).toContainText("Running Turn output");
    await expect(chat.locator('.expanded-history + [aria-label="Waiting messages"]')).toBeVisible();
    const [controlsBox, detailsBox, queueBox] = await Promise.all([
      controls.boundingBox(), activeDetails.boundingBox(), queue.boundingBox(),
    ]);
    expect(controlsBox!.y + controlsBox!.height).toBeLessThanOrEqual(detailsBox!.y);
    expect(detailsBox!.y + detailsBox!.height).toBeLessThanOrEqual(queueBox!.y);
    await activeDetails.getByRole("button", { name: "Collapse turn" }).click();
    await expect(activeChip).toHaveAttribute("aria-expanded", "false");
    await expect(activeDetails).toHaveCount(0);
    await expect(chat.locator('[aria-label="Execution controls"] + [aria-label="Waiting messages"]')).toBeVisible();
    await expect(historyDetails).toBeVisible();

    waitingMessages = [];
    await page.reload();
    await expect(queue).toHaveCount(0);
    await activeChip.click();
    await expect(activeDetails).toContainText("Running Turn output");
  });
}

test("moves active Turn icons and durable pending user bubbles through the unified Chat", async ({ page }) => {
  test.setTimeout(120_000);
  await installMockApi(page);
  const start = Date.now() - 3000;
  const generation = { generation: 1, generationId: "active-queue", status: "running", createdAt: new Date(start - 1000).toISOString() };
  type Input = { id: string; role: "user"; sender: string; text: string; createdAt: string; inputMessageIds: string[] };
  const inputs: Input[] = [];
  let pending: Input[] = [];
  type Sender = { id?: string; name?: string };
  type ResumeSource = { role?: string; type?: string; sender?: Sender };
  type WaitingSource = { messageId: string; role: string; type?: string; sender?: Sender; resumeSource?: ResumeSource; text: string };
  let waitingSources: WaitingSource[] = [];
  let olderSourcesAvailable = false;
  const turns: Array<{ reference: string; turnId: string; closed: boolean; status: string; startedAt: string; triggerRole: string; triggerType?: string; triggerSender?: Sender; resumeSource?: ResumeSource; triggerMessageId: string; triggerPreview: string; eventCount: number; startEventId: number; lastEventId: number }> = [];
  const begin = (role: string, type?: string, input?: Input, sender?: Sender, resumeSource?: ResumeSource) => {
    const index = turns.length + 1;
    turns.push({
      reference: `source-${index}`, turnId: `source-${index}`, closed: false, status: "active", startedAt: new Date(Date.now() + index).toISOString(),
      triggerRole: role, triggerType: type, triggerSender: sender, resumeSource,
      triggerMessageId: input?.inputMessageIds[0] || `mail-${index}`, triggerPreview: input?.text || "Source preview",
      eventCount: 2, startEventId: 10 * index, lastEventId: 10 * index + 1,
    });
    if (input) pending = pending.filter(message => message !== input);
  };
  const finish = () => {
    const latest = turns.at(-1)!;
    latest.lastEventId++;
    latest.closed = true;
    latest.status = "completed";
  };
  begin("system");
  await page.route("**/api/workspaces/ws-test/resources/project1.task1/**", async route => {
    const request = route.request(), url = new URL(request.url());
    const op = url.pathname.split("/project1.task1/")[1];
    const latest = turns.at(-1)!;
    const current = latest.closed ? undefined : latest;
    const state = current ? "running" : "idle";
    const gen = { ...generation, status: state, turnNumber: turns.length, turnTotals: {
      count: turns.length, executionMs: turns.filter(turn => turn.closed).length * 2000,
      activeStartedAt: current?.startedAt, latestEventId: latest.lastEventId,
    } };
    if (op === "status") return json(route, {
      generation: gen, sessionState: current ? "working" : "idle",
      session: { id: "active-queue-session", state, currentTurnId: current?.turnId },
      waitingMessages: [...pending.map(message => ({
        messageId: message.inputMessageIds[0], type: "user_chat_input", role: "user", sender: { name: message.sender }, text: message.text,
      })), ...waitingSources],
    });
    if (op === "chat/messages") {
      const body = request.postDataJSON();
      const input: Input = { id: `input-${body.id}`, role: "user", sender: "User", text: body.text,
        createdAt: new Date().toISOString(), inputMessageIds: [`mail-${body.id}`] };
      inputs.push(input);
      pending.push(input);
    }
    if (op === "chat" || op === "chat/messages") return json(route, {
      id: "active-queue-chat", open: true, epoch: 1, unreadCount: 0, queuedMessages: pending,
      messages: op === "chat/messages" ? inputs.slice(-1) : inputs,
    });
    if (op === "history/turns") {
      const older = url.searchParams.get("cursor") === "older-sources";
      const entries = turns.map(turn => ({ ...turn, generation: gen }));
      if (older) entries.unshift({
        ...entries[0], turnId: "old-resume", reference: "old-resume", triggerType: "turn_resume",
        triggerMessageId: "old-resume-input", triggerPreview: "Legacy resume without retained opener", startedAt: gen.createdAt,
        startEventId: 1, lastEventId: 2, closed: true, status: "completed",
      });
      return json(route, { segments: [{ generation: gen, turns: entries }],
        page: { hasMore: olderSourcesAvailable && !older, nextCursor: olderSourcesAvailable && !older ? "older-sources" : "" } });
    }
    if (op.startsWith("history/turns/")) {
      const turn = turns.find(candidate => op.endsWith(`/${candidate.reference}`));
      if (turn) return json(route, { turn: { ...turn, generation: gen }, latestEventId: turn.lastEventId, items: [
        { type: "message", role: turn.triggerRole, text: turn.triggerPreview, startEventId: turn.startEventId },
        { type: "message", role: "assistant", text: `${turn.closed ? "Completed" : "Active"} ${turn.turnId}`, startEventId: turn.lastEventId },
      ] });
    }
    if (op === "events") return json(route, { schema: "agenthub.semantic-events.v1", frames: [], page: { hasMore: false } });
    if (op === "stream") return route.fulfill({ status: 200, contentType: "text/event-stream", body: "retry: 1000\n\n" });
    return route.fallback();
  });
  await page.goto("/w/ws-test/r/project1.task1");
  const chat = page.locator("#chatTimeline");
  const controls = chat.getByRole("group", { name: "Execution controls" });
  const queue = chat.getByRole("group", { name: "Waiting messages" });
  const chip = (turn: string) => chat.locator(`[data-turn-chip="active-queue:${turn}"] button`);
  await expect(controls).toContainText("Agent is handling a system message", { timeout: 15_000 });
  await expect(controls.getByRole("button", { name: "Turn · System · active", exact: true })).toHaveCount(1);
  await expect(chip("source-1").locator("svg")).toHaveAttribute("data-lucide", "bell");
  await expect(controls.getByRole("button", { name: "Stop execution" })).toBeVisible();

  const first = "First queued [attachment](/project1/task1/files/notes.md)", second = "Second queued";
  const dock = page.locator(".public-chat-dock");
  for (const text of [first, second]) {
    await dock.getByRole("textbox", { name: "Chat message" }).fill(text);
    await dock.getByRole("button", { name: "Send input" }).click();
    await expect(chat.locator("[data-queued-chat-message]").last()).toContainText(text.split(" [")[0]);
  }
  await expect(queue.getByRole("button")).toHaveCount(2);
  await expect(queue.getByRole("button").first().locator(".reply-marker svg")).toHaveAttribute("data-lucide", "reply");
  await queue.getByRole("button").first().hover();
  await expect(chat.getByRole("tooltip")).toContainText("First queued");
  await expect(chat.locator("[data-queued-chat-message] a")).toHaveText("attachment");
  expect(await controls.evaluate(element => element.nextElementSibling?.getAttribute("aria-label"))).toBe("Waiting messages");
  await page.reload();
  await expect(chat.locator("[data-queued-chat-message]")).toHaveText([/First queued/, /Second queued/]);
  await expect(chat.locator("article").filter({ hasText: "First queued" })).toHaveCount(1);

  finish();
  begin("user", "user_chat_input", inputs[0]);
  await expect(controls).toContainText("Agent is replying");
  await expect(controls.getByRole("button", { name: "Turn · User · active", exact: true })).toHaveCount(1);
  const userChip = chip("source-2");
  const replyMarker = userChip.locator(".reply-marker");
  await expect(userChip).toHaveCSS("width", "34px");
  await expect(userChip.locator(":scope > svg")).toHaveAttribute("data-lucide", "user");
  await expect(userChip.locator(":scope > svg")).toHaveCSS("width", "17px");
  await expect(replyMarker).toHaveCSS("right", "1px");
  await expect(replyMarker.locator("svg")).toHaveAttribute("data-lucide", "reply");
  await expect(replyMarker.locator("svg")).toHaveCSS("width", "10px");
  await expect(replyMarker.locator("polyline")).toHaveCount(1);
  await expect(chip("source-2")).toHaveCount(1);
  await expect(chip("source-1")).toHaveCount(1);
  await expect(chat.locator("[data-queued-chat-message]")).toHaveText([/Second queued/]);
  await expect(chat.locator("[data-chat-row]").filter({ hasText: "First queued" }).getByRole("link", { name: "attachment" })).toHaveCount(1);
  await chip("source-2").click();
  await expect(chip("source-2")).toHaveAttribute("aria-expanded", "true");
  finish();
  await expect(controls).toHaveCount(0);
  await expect(chip("source-2")).toBeFocused();
  await expect(chat.locator(".expanded-history")).toContainText("Completed source-2");
  await chat.getByRole("button", { name: "Collapse turn" }).click();

  begin("user", "user_chat_input", inputs[1]);
  await expect(controls).toContainText("Agent is replying");
  await expect(queue).toHaveCount(0);
  await expect(chat.locator("[data-queued-chat-message]")).toHaveCount(0);
  await expect(chat.locator("article").getByText("Second queued", { exact: true })).toHaveCount(1);
  for (const [role, type, label, accessibleName, icon] of [
    ["system", "chat_notification", "Agent is updating you", "Turn · User notification", "message-square-dot"],
    ["agent", undefined, "Agent is handling an agent message", "Turn · Agent", "bot"],
    ["system", "schedule_exact_due", "Agent is running scheduled work", "Turn · Scheduler", "calendar-clock"],
  ] as const) {
    finish();
    begin(role, type);
    await expect(controls).toContainText(label);
    await expect(controls.getByRole("button", { name: `${accessibleName} · active`, exact: true })).toHaveCount(1);
    await expect(chip(turns.at(-1)!.turnId).locator("svg")).toHaveAttribute("data-lucide", icon);
  }
  await expect(chat.locator("[data-generation-turn-count]")).toHaveText("6 Turns");
  await expect(chat.locator("[data-generation-duration]")).toHaveText(/1[1-9]s execution/);
  finish();
  await expect(chat.locator("[data-generation-duration]")).toHaveText("12s execution");
  await expect(chat.locator("[data-turn-chip]")).toHaveCount(6);

  const agentSources = [
    { id: "workspace", name: "Workspace lead", kind: "Workspace", icon: "building-2" },
    { id: "project7", name: "Project lead", kind: "Project", icon: "folder-kanban" },
    { id: "project7.task2", name: "Reviewer", kind: "Task", icon: "target" },
  ];
  waitingSources = agentSources.map(sender => ({ messageId: sender.id, role: "agent", sender, text: `Message from ${sender.name}` }));
  waitingSources.push({ messageId: "resume-review", role: "system", type: "turn_resume",
    resumeSource: { role: "agent", sender: agentSources[2] }, text: "Resume the review" });
  await page.setViewportSize({ width: 440, height: 800 });
  await page.reload();
  for (const sender of agentSources) {
    const waiting = queue.getByRole("button", { name: `Waiting · ${sender.kind} Agent · ${sender.name}`, exact: true });
    await expect(waiting.locator("svg")).toHaveAttribute("data-lucide", sender.icon);
    begin("agent", undefined, undefined, sender);
    await page.reload();
    const button = chip(turns.at(-1)!.turnId);
    const sourceLabel = `Turn · ${sender.kind} Agent · ${sender.name}`;
    await expect(button).toHaveAccessibleName(`${sourceLabel} · active`);
    await expect(button.locator("svg")).toHaveAttribute("data-lucide", sender.icon);
    finish();
    await page.reload();
    await expect(button).toHaveAccessibleName(sourceLabel);
  }
  const queuedResume = queue.getByRole("button", { name: "Waiting · Task Agent · Reviewer · Resumed" });
  await expect(queuedResume.locator("svg")).toHaveCount(2);
  await queuedResume.hover();
  const tooltip = chat.getByRole("tooltip");
  await expect(tooltip).toContainText("Task Agent · Reviewer · Resumed");
  await expect(tooltip).toContainText("Resume the review");

  for (const [resumeSource, name, icon] of [
    [{ role: "agent", sender: agentSources[2] }, "Task Agent · Reviewer", "target"],
    [{ role: "user", type: "user_chat_input", sender: { name: "User" } }, "User", "user"],
    [{ role: "user", type: "user_chat_input", sender: { name: "User" } }, "User", "user"],
  ] as const) {
    begin("system", "turn_resume", undefined, undefined, resumeSource);
    await page.reload();
    const button = chip(turns.at(-1)!.turnId);
    await expect(controls).toContainText("Agent is resuming work");
    await expect(button).toHaveAccessibleName(`Turn · ${name} · Resumed · active`);
    await expect(button.locator("svg").first()).toHaveAttribute("data-lucide", icon);
    await expect(button.locator(".resume-marker svg")).toHaveAttribute("data-lucide", "rotate-ccw");
    await expect(button.locator(".resume-marker")).toHaveCSS("right", "1px");
    if (resumeSource.role === "user") {
      await expect(button.locator(".reply-marker svg")).toHaveAttribute("data-lucide", "reply");
      await expect(button.locator(".reply-marker")).toHaveCSS("left", "1px");
    }
    finish();
    await page.reload();
    await expect(button).toHaveAccessibleName(`Turn · ${name} · Resumed`);
  }

  olderSourcesAvailable = true;
  await page.reload();
  await chat.getByRole("button", { name: "Load older Turns", exact: true }).click();
  const olderResume = chip("old-resume");
  await expect(olderResume).toHaveAccessibleName("Turn · Unknown source · Resumed");
  await expect(olderResume.locator("svg").first()).toHaveAttribute("data-lucide", "circle-help");
  await olderResume.scrollIntoViewIfNeeded();
  await page.keyboard.press("Tab");
  await olderResume.focus();
  await expect(tooltip).toContainText("Unknown source · Resumed");
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  expect(await chat.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(440);

  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await expect(userChip).toHaveCSS("width", "44px");
  await expect(replyMarker.locator("svg")).toHaveCSS("width", "10px");
  await session.detach();
});

test("keeps orphan replay events out of Turn chips across a running Chat reload and history refresh", async ({ page }) => {
  await installMockApi(page);
  const stamp = (eventId: number) => new Date(Date.parse(now) + eventId * 1000).toISOString();
  const generation = {
    generation: 4, generationId: "replay-4", status: "running", createdAt: stamp(0),
    turnTotals: { count: 5, executionMs: 61000, latestEventId: 1970 },
  };
  const previous = [[18, 393], [394, 439], [440, 793], [796, 1246]].map(([startEventId, lastEventId]) => ({
    generation, reference: `replay-${startEventId}`, turnId: `turn-${startEventId}`, triggerRole: "user",
    startedAt: stamp(startEventId), startEventId, lastEventId, closed: true, status: "completed", eventCount: 2,
  }));
  const active = {
    generation, reference: "replay-active", turnId: "active", triggerRole: "system", triggerPreview: "Resume the fixture",
    startedAt: stamp(1968), startEventId: 1968, lastEventId: 1970, closed: false, status: "active", eventCount: 3,
  };
  const frame = (id: number, type: string, data: Record<string, unknown>, turnId?: string) => {
    const source = { sessionId: "replay-session", time: stamp(id), turnId };
    const events = [{ id: `replay-${id}`, sourceEventId: id, index: 0, type, data }];
    return `id: ${id}\ndata: ${JSON.stringify({ schema: "agenthub.semantic-events.v1", cursor: id, source, events })}\n\n`;
  };
  let indexed = false;
  await page.route("**/api/workspaces/ws-test/resources/project1.task1/**", async route => {
    const url = new URL(route.request().url());
    const op = url.pathname.split("/project1.task1/")[1];
    if (op === "status") return json(route, {
      generation, sessionState: "working",
      session: { id: "replay-session", state: "running", currentTurnId: active.turnId },
      waitingMessages: [],
    });
    if (op === "chat") return json(route, { id: "replay-chat", open: true, epoch: 1, unreadCount: 0, messages: [] });
    if (op === "history/turns") return json(route, {
      segments: [{ generation, turns: indexed ? [...previous, active] : previous }], page: { hasMore: false },
    });
    if (op === "history/turns/replay-active") return json(route, { turn: active, latestEventId: 1968, items: [] });
    if (op === "events") return json(route, { schema: "agenthub.semantic-events.v1", frames: [], page: { hasMore: false } });
    if (op === "stream") {
      const replay = indexed ? frame(1971, "provider.event", { method: "fixture/refresh" }) : [
        frame(1247, "message.reasoning.delta", { text: "Unassigned fixture reasoning" }),
        frame(1248, "provider.event", { method: "fixture/unassigned" }),
        frame(1969, "message.reasoning.delta", { text: "Reasoning inside the formal Turn" }, active.turnId),
        frame(1970, "provider.event", { method: "fixture/active" }, active.turnId),
      ].join("");
      const notice = `event: pua.notice\ndata: ${JSON.stringify({ data: { text: "Replay frames received" } })}\n\n`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: `retry: 1000\n\n${replay}${notice}` });
    }
    return route.fallback();
  });
  const chat = page.locator("#chatTimeline");
  const chips = chat.locator("[data-turn-chip]");
  const marker = chat.locator('[data-generation-id="replay-4"]');
  const controls = chat.getByRole("group", { name: "Execution controls" });
  const activeChip = controls.getByRole("button", { name: "Turn · System · active", exact: true });
  const expectUnindexed = async () => {
    await expect(chat.getByText("Replay frames received", { exact: true })).toBeVisible();
    await expect(chips).toHaveCount(4);
    await expect(chat.getByRole("button", { name: /Turn · System/ })).toHaveCount(0);
    await expect(controls.getByRole("button", { name: "Stop execution" })).toBeVisible();
    await expect(marker.locator("[data-generation-turn-count]")).toHaveText("5 Turns");
  };
  await page.goto("/w/ws-test/r/project1.task1");
  await expectUnindexed();
  await page.reload();
  await expectUnindexed();

  indexed = true;
  await expect(activeChip).toBeVisible();
  await expect(chips).toHaveCount(5);
  await expect(marker).toHaveCount(1);
  await expect(marker.locator("[data-generation-turn-count]")).toHaveText("5 Turns");
  if (await activeChip.getAttribute("aria-expanded") !== "true") await activeChip.click();
  const details = chat.getByRole("region", { name: "System Turn details" });
  await expect(details).toContainText("Reasoning inside the formal Turn");
  await expect(chat.getByText("Unassigned fixture reasoning", { exact: true })).toHaveCount(0);
  await details.getByRole("button", { name: "Collapse turn" }).click();
  await expect(activeChip).toHaveAttribute("aria-expanded", "false");
});

for (const { mode, width } of [{ mode: "recovering", width: 1500 }, { mode: "starting", width: 440 }]) {
  test(`hides empty Session event rows while ${mode} in unified Chat at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 });
    await installMockApi(page);
    const stamp = (second: number) => new Date(Date.parse(now) + second * 1000).toISOString();
    const generation = {
      generation: 34, generationId: "startup-34", status: mode, createdAt: stamp(0),
      turnTotals: { count: 2, executionMs: 61000, latestEventId: 25 },
    };
    const firstTurn = {
      reference: "startup-first", turnId: "first", triggerRole: "system", triggerPreview: "System task",
      startedAt: stamp(13), startEventId: 13, lastEventId: 14, closed: true, status: "completed", eventCount: 2,
    };
    const notification = {
      reference: "startup-notify", turnId: "notification", triggerRole: "system", triggerType: "chat_notification",
      startedAt: stamp(20), startEventId: 20, lastEventId: 25, closed: false, status: "active", eventCount: 6,
    };
    const prefix: Array<[number, string?, Record<string, unknown>?]> = [
      [1, "session.created"], [2, "session.state", { state: "starting" }], [3],
      [4], [5], [6], [7], [8], [9, "session.provider"], [10, "session.state", { state: "ready" }], [11], [12],
    ];
    const diagnostics: typeof prefix = [
      [15, "provider.metadata"],
      [16, "session.state", { state: "stopped", reason: "startup_error" }],
      [17, "provider.error", { message: "Fixture provider diagnostic" }],
      [18, "message.input", { role: "system", text: "Fixture system message outside a Turn" }],
      [19, "provider.metadata"],
    ];
    const schema = "agenthub.semantic-events.v1";
    const frame = ([id, type, data]: typeof prefix[number]) => {
      const source = { sessionId: "startup-session", time: stamp(id) };
      const events = type ? [{ ...source, id: `event-${id}`, sourceEventId: id, index: 0, type, data }] : [];
      return `id: ${id}\ndata: ${JSON.stringify({ schema, cursor: id, source, events })}\n\n`;
    };
    let published = false;
    const cursors: string[] = [];
    const head = () => ({ ...generation, status: published ? "running" : mode });
    await page.route("**/api/workspaces/ws-test/resources/project1.task1/**", async route => {
      const request = route.request();
      const url = new URL(request.url());
      const op = url.pathname.split("/project1.task1/")[1];
      if (op === "status") return json(route, {
        generation: head(), sessionState: published ? "working" : mode,
        session: { id: "startup-session", state: published ? "running" : "starting", currentTurnId: published ? notification.turnId : undefined },
        waitingMessages: [],
      });
      if (op === "chat") return json(route, { id: "startup-chat", open: true, epoch: 1, unreadCount: 0, messages: [] });
      if (op === "history/turns") {
        const cursor = url.searchParams.get("cursor");
        if (cursor) cursors.push(cursor);
        const turns = [{ ...(cursor ? firstTurn : notification), generation: head() }];
        return json(route, { segments: published ? [{ generation: head(), turns }] : [],
          page: { hasMore: published && !cursor, nextCursor: published && !cursor ? "startup-before" : "" } });
      }
      if (op === "history/turns/startup-first") return json(route, {
        turn: { ...firstTurn, generation: head() }, latestEventId: firstTurn.lastEventId,
        items: [{ type: "message", role: "system", text: "Real System Turn detail", startEventId: 13 }],
      });
      if (op === "stream") {
        const body = published ? diagnostics.map(frame).join("") : prefix.map(frame).join("") +
          `event: pua.notice\ndata: ${JSON.stringify({ data: { text: "Startup frames received" } })}\n\n`;
        return route.fulfill({ status: 200, contentType: "text/event-stream", body: `retry: 1000\n\n${body}` });
      }
      return route.fallback();
    });

    await page.goto("/w/ws-test/r/project1.task1");
    const chat = page.locator("#chatTimeline");
    const chips = chat.locator("[data-turn-chip]");
    await expect(chat.getByText("Startup frames received")).toBeVisible();
    await expect(chips).toHaveCount(0);

    published = true;
    const marker = chat.locator('[data-generation-id="startup-34"]');
    const controls = chat.getByRole("group", { name: "Execution controls" });
    const system = chat.getByRole("button", { name: "Turn · System", exact: true });
    await expect(controls.getByRole("button", { name: "Turn · User notification · active", exact: true })).toBeVisible();
    await expect(controls).toContainText("Agent is updating you");
    await expect(chat.getByText("Session stopped · startup error")).toBeVisible();
    await expect(chat.getByText("Fixture provider diagnostic")).toBeVisible();
    await expect(chat.getByText("Fixture system message outside a Turn")).toBeVisible();
    await expect(chips).toHaveCount(1);
    await expect(system).toHaveCount(0);

    await expect(marker.locator("[data-generation-turn-count]")).toHaveText("2 Turns");
    await expect(marker.locator("[data-generation-duration]")).toHaveText("1m 1s execution");
    await chat.getByRole("button", { name: "Load older Turns", exact: true }).click();
    await expect.poll(() => cursors).toEqual(["startup-before"]);
    await expect(marker).toHaveCount(1);
    await expect(marker.locator("[data-generation-turn-count]")).toHaveText("2 Turns");
    await expect(marker.locator("[data-generation-duration]")).toHaveText("1m 1s execution");
    await expect(chips).toHaveCount(2);
    await expect(chips.first()).toHaveAttribute("data-turn-chip", "startup-34:first");
    await system.click();
    await expect(chat.getByRole("region", { name: "System Turn details" })).toContainText("Real System Turn detail");
  });
}

test("keeps whole-Generation statistics and hands the sticky marker across three paged sections", async ({ page }) => {
  test.setTimeout(60_000);
  await installMockApi(page);
  const stamp = (index: number) => new Date(Date.parse(now) + index * 1000).toISOString();
  const generations = [1, 2, 3].map(index => ({
    generation: index + 36, generationId: `sticky-${index}`, status: "idle", createdAt: stamp(index * 100),
    agentName: index === 2 ? "Shared Chat regression fixture agent with a longer profile name" : "Agent",
    turnTotals: { count: index * 10, executionMs: index * 61000, latestEventId: 150 },
  }));
  const segments = generations.map(generation => {
    const index = generation.generation - 36;
    return { generation, turns: Array.from({ length: index * 10 }, (_, turnIndex) => ({
      generation, reference: `sticky-${index}-${turnIndex}`, turnId: `turn-${index}-${turnIndex}`,
      triggerRole: "system", closed: true, status: "completed", eventCount: 2,
      startedAt: stamp(index * 100 + 2 + turnIndex), startEventId: 20 * turnIndex + 1, lastEventId: 20 * turnIndex + 2,
    })) };
  });
  const messages = [1, 2, 3].flatMap(generation => Array.from({ length: 20 }, (_, index) => ({
    id: `sticky-msg-${generation}-${index}`, role: "agent", createdAt: stamp(generation * 100 + 1 + index),
    text: `Generation ${generation} message ${index}\n\n${"Shared history provides scrollable content. ".repeat(8)}`,
  })));
  let open = true;
  let running = false;
  let singleGeneration = false;
  const historyCursors: string[] = [];
  let olderChatPages = 0;
  await page.route("**/api/workspaces/ws-test/resources/project1.task1/**", async route => {
    const url = new URL(route.request().url());
    const op = url.pathname.split("/project1.task1/")[1];
    if (op === "status") return json(route, {
      generation: { ...generations[2], status: running ? "running" : "idle" },
      sessionState: running ? "working" : "idle", session: { state: running ? "running" : "idle" }, waitingMessages: [],
    });
    if (op === "chat/close") open = false;
    if (op === "chat" || op === "chat/close") {
      const before = url.searchParams.has("before");
      if (before) olderChatPages++;
      return json(route, {
        id: "sticky-chat", open, epoch: 1, unreadCount: 0, queuedMessages: [],
        messages: op === "chat/close" || url.searchParams.has("after") ? [] : before ? messages.slice(0, 20) : messages.slice(singleGeneration ? 40 : 20),
        hasOlder: !singleGeneration && !before && !url.searchParams.has("after"), hasNewer: false,
      });
    }
    if (op === "history/turns") {
      const cursor = url.searchParams.get("cursor");
      if (cursor) historyCursors.push(cursor);
      const headersSince = url.searchParams.get("generationHeadersSince");
      const generationHeaders = !singleGeneration && !cursor && headersSince
        ? (Date.parse(headersSince) < Date.parse(generations[1].createdAt) ? generations.slice(0, 2) : [generations[1]]) : [];
      if (cursor === "sticky-middle") return json(route, {
        segments: [{ ...segments[2], turns: segments[2].turns.slice(0, -5) }, segments[1]], page: { hasMore: true, nextCursor: "sticky-earlier" },
      });
      if (cursor === "sticky-earlier") return json(route, {
        segments: [segments[0]], page: { hasMore: true, nextCursor: "outside-chat" },
      });
      if (cursor === "outside-chat") return json(route, { segments: [{
        generation: { ...generations[0], generation: 36, generationId: "outside-chat", createdAt: stamp(0) },
        turns: [], gap: { code: "session_missing", message: "No older session", retryable: false },
      }], page: { hasMore: false } });
      return json(route, { segments: [{ ...segments[2], turns: segments[2].turns.slice(-5) }], generationHeaders,
        page: { hasMore: !singleGeneration, nextCursor: singleGeneration ? "" : "sticky-middle" } });
    }
    return route.fallback();
  });
  const chat = page.locator("#chatTimeline");
  const marker = (generation: number) => chat.locator(`[data-generation-id="sticky-${generation}"]`);
  const navigate = (id: string) => chat.evaluate((scroll, message) => {
    const row = scroll.querySelector<HTMLElement>(`[data-chat-row="message:${message}"]`)!;
    scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 60;
  }, id);
  const pinned = (generation: number) => marker(generation).evaluate(element => {
    const scroll = element.closest("#chatTimeline")!;
    const bounds = element.getBoundingClientRect();
    const top = scroll.getBoundingClientRect().top;
    return Math.abs(bounds.top - top) <= 1 && element.contains(document.elementFromPoint(bounds.left + bounds.width / 2, top + 1));
  });
  const crossBoundary = async (previous: number) => {
    await navigate(`sticky-msg-${previous}-10`);
    await expect.poll(() => pinned(previous)).toBe(true);
    const scrollToOffset = (offset: number) => marker(previous + 1).evaluate(async (element, offset) => {
      const heading = element.closest<HTMLElement>("[data-generation-heading]")!;
      const scroll = element.closest("#chatTimeline")!;
      heading.style.position = "static";
      const distance = heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top - scroll.clientTop;
      heading.style.removeProperty("position");
      scroll.scrollTop += distance + offset;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    }, offset);
    await scrollToOffset(90);
    await expect.poll(() => pinned(previous + 1)).toBe(true);
    const duringScroll = await chat.evaluate((scroll, previous) => {
      const top = scroll.getBoundingClientRect().top + scroll.clientTop;
      const current = scroll.querySelector(`[data-generation-id="sticky-${previous + 1}"]`)!;
      const older = scroll.querySelector(`[data-generation-id="sticky-${previous}"]`)!;
      const bounds = older.getBoundingClientRect();
      const center = bounds.left + bounds.width / 2;
      const heading = current.closest<HTMLElement>("[data-generation-heading]")!;
      heading.style.position = "static";
      const boundary = scroll.scrollTop + heading.getBoundingClientRect().top - top;
      heading.style.removeProperty("position");
      scroll.scrollTop = boundary + 72;
      const drift = current.getBoundingClientRect().top - top;
      scroll.scrollTop = boundary - 2;
      return { drift, departing: current.getBoundingClientRect().top - top,
        atTop: document.elementFromPoint(center, top + 0.25)?.closest<HTMLElement>("[data-generation-id]")?.dataset.generationId };
    }, previous);
    expect(duringScroll.drift).toBeCloseTo(0, 0);
    expect(duringScroll.departing).toBeCloseTo(2, 0);
    expect(duringScroll.atTop).toBe(`sticky-${previous}`);
    for (const [offset, expected] of [[-1, previous], [2, previous + 1], [-2, previous]]) {
      await scrollToOffset(offset);
      await expect.poll(() => chat.evaluate(scroll => {
        const top = scroll.getBoundingClientRect().top;
        return [...scroll.querySelectorAll("[data-generation-id]")].map(element => {
          const bounds = element.getBoundingClientRect();
          const center = bounds.left + bounds.width / 2;
          const unobscured = element.contains(document.elementFromPoint(center, top + 1))
            && element.contains(document.elementFromPoint(center, bounds.bottom - 1));
          return { id: element.getAttribute("data-generation-id"), top: bounds.top - top, unobscured };
        });
      })).toEqual(expect.arrayContaining([{
        id: `sticky-${expected}`, top: expect.closeTo(0, 0), unobscured: true,
      }]));
      if (offset < 0) {
        expect(await marker(previous + 1).evaluate(element => {
          const scroll = element.closest("#chatTimeline")!;
          return element.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
        })).toBeGreaterThan(0);
      }
    }
    const box = await chat.boundingBox();
    if (!box) throw new Error("Chat scroller is missing");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 80);
    await expect.poll(() => pinned(previous + 1)).toBe(true);
    await page.mouse.wheel(0, -120);
    await expect.poll(() => pinned(previous)).toBe(true);
  };
  const viewports = [{ width: 1500, height: 844 }, { width: 440, height: 820 }];
  await page.goto("/w/ws-test/r/project1.task1");
  await expect(marker(2).locator("[data-generation-turn-count]")).toHaveText("20 Turns", { timeout: 15_000 });
  await expect(marker(2).locator("[data-generation-duration]")).toHaveText("2m 2s execution");
  await expect(marker(2)).toContainText("Generation 38");
  await expect(marker(3)).toContainText("Generation 39");
  await expect(chat.locator('[data-turn-chip^="sticky-2:"]')).toHaveCount(20);
  await expect(chat.getByText("Generation 2 message 10", { exact: true })).toBeAttached();
  await navigate("sticky-msg-2-10");
  await expect.poll(() => pinned(2)).toBe(true);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await crossBoundary(2);
  }

  await chat.evaluate(scroll => scroll.scrollTop = 0);
  await expect.poll(() => olderChatPages).toBe(1);
  await expect(chat.getByText("Generation 1 message 0", { exact: true })).toBeAttached();
  await expect(marker(1)).toContainText("Generation 37");
  await expect(chat.locator('[data-turn-chip^="sticky-1:"]')).toHaveCount(10);
  await expect.poll(() => historyCursors).toEqual(["sticky-middle", "sticky-earlier"]);
  for (const generation of [1, 2, 3]) {
    const owners = await chat.locator(`[data-turn-chip^="sticky-${generation}:"]`).evaluateAll(chips => chips.map(chip => {
      let sibling = chip.previousElementSibling;
      while (sibling && !sibling.hasAttribute("data-generation-heading")) sibling = sibling.previousElementSibling;
      return sibling?.getAttribute("data-generation-heading");
    }));
    expect(owners).toEqual(Array(generation * 10).fill(`generation:sticky-${generation}`));
    await expect(marker(generation)).toHaveCount(1);
    await expect(marker(generation).locator("[data-generation-turn-count]")).toHaveText(`${generation * 10} Turns`);
  }
  const older = chat.getByRole("button", { name: "Load older Turns", exact: true });
  const hit = await older.evaluate(element => {
    element.scrollIntoView({ block: "nearest" });
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    return { x, y, target: element.contains(document.elementFromPoint(x, y)) };
  });
  expect(hit.target).toBe(true);
  await page.mouse.click(hit.x, hit.y);
  await expect(chat.getByText("No older session")).toBeVisible();
  expect(historyCursors).toEqual(["sticky-middle", "sticky-earlier", "outside-chat"]);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await crossBoundary(1);
    await crossBoundary(2);
  }
  await navigate("sticky-msg-3-10");
  running = true;
  await expect(marker(3).locator("[data-generation-status]")).toHaveText("running");
  await expect.poll(() => pinned(3)).toBe(true);
  await crossBoundary(2);
  const dock = page.locator(".public-chat-dock");
  await dock.getByRole("button", { name: "Chat options" }).click();
  await dock.getByRole("button", { name: "Close chat", exact: true }).click();
  await expect(dock.getByRole("button", { name: "Reopen chat" })).toBeVisible();
  await navigate("sticky-msg-2-10");
  await expect.poll(() => pinned(2)).toBe(true);

  singleGeneration = true;
  open = true;
  await page.reload();
  await expect(chat.locator("[data-generation-id]")).toHaveCount(1);
  await expect(chat.getByText("Generation 3 message 10", { exact: true })).toBeAttached();
  await navigate("sticky-msg-3-10");
  await expect.poll(() => pinned(3)).toBe(true);
});

for (const width of [280, 220, 320]) {
  const mobile = width === 320;
  test(`keeps row actions and chat markers aligned in ${width}px ${mobile ? "mobile viewport" : "sidebar"}`, async ({ page }, testInfo) => {
    await installMockApi(page, "project1.task2");
    if (mobile) {
      await page.setViewportSize({ width, height: 670 });
      await page.emulateMedia({ reducedMotion: "reduce" });
    } else {
      await page.addInitScript(sidebarWidth => localStorage.setItem("pua.web.paneSizes", JSON.stringify({
        sidebarWidth, chatWidth: 420, sidebarAttentionHeight: 210,
      })), width);
    }
    await page.route("**/api/workspaces/ws-test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/ui-state")) return json(route, {version:2,expandedProjects:["project1"],lastResourceId:"project1.task2",folders:[{id:"vf-layout",projectId:"project1",name:"Nested tasks",expanded:true}],taskOrder:{project1:["project1.task1","project1.task2","vf-layout"]},folderOrder:{"vf-layout":["project1.task3"]}});
      if (path.endsWith("/tree")) return json(route, {
        projects:[{...project,title:"A project with a long descriptive title",chat:{open:true,unreadCount:5},children:[
          {...project.children[0],title:"A very long task title that must truncate before the chat markers",chat:{open:true,unreadCount:120}},
          {...project.children[1],title:"Short",chat:{open:true,unreadCount:0}},
          {...project.children[0],id:"project1.task3",title:"Nested task with another very long title",chat:{open:false,unreadCount:3}},
          {...project.children[0],id:"project1.task4",title:"Task with no chat",chat:{open:false,unreadCount:0}},
        ]}],workspace:{id:"workspace",type:"workspace",title:"Isolated E2E"},activity:{running:[],unread:[],problems:[]},
      });
      if (path.endsWith("/chat")) return json(route,{id:"layout-chat",open:true,epoch:1,unreadCount:0,messages:[],binding:{kind:"profile",name:"default"}});
      return route.fallback();
    });
    await page.goto("/w/ws-test/r/project1.task2");
    if (mobile) await page.locator("#mobileMenuButton").click();
    const markers = page.locator('#projectTree .resource-chat-status');
    await expect(markers).toHaveCount(4);
    const chatTabIcon = page.locator("#detailsPanel").getByRole("tab", { name: "Chat", exact: true }).locator("svg");
    await expect(chatTabIcon).toHaveAttribute("data-lucide", "message-square");
    await expect(chatTabIcon.locator("path")).not.toHaveCount(0);
    const chatGlyph = await chatTabIcon.innerHTML();
    const openIcons = markers.locator(".chat-open-icon svg");
    await expect(openIcons).toHaveCount(3);
    for (const marker of await openIcons.all()) {
      await expect(marker).toBeVisible();
      await expect(marker).toHaveAttribute("data-lucide", "message-square");
      await expect.poll(() => marker.innerHTML()).toBe(chatGlyph);
    }
    const rows = page.locator("#projectTree .resource-row");
    const triggers = rows.getByRole("button", { name: /^Actions for / });
    await expect(triggers).toHaveCount(5);
    const geometry = () => rows.evaluateAll(elements => elements.map(row => {
      const title = row.querySelector(".name-text")!;
      const name = row.querySelector(".name")!;
      const group = row.querySelector(".resource-chat-status");
      const trigger = row.querySelector(".resource-actions-toggle")!;
      const span = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width };
      };
      return {
        title: span(title),
        trigger: span(trigger),
        group: group ? span(group) : null,
        nameRight: span(name).right,
        rowRight: span(row).right,
        overflow: row.scrollWidth - row.clientWidth,
      };
    }));
    const resting = await geometry();
    for (const [index, row] of resting.entries()) {
      await expect(triggers.nth(index)).toBeVisible();
      const actions = rows.nth(index).locator(".resource-actions");
      await expect(actions).toHaveCSS("opacity", "1");
      await expect(actions).toHaveCSS("pointer-events", "auto");
      expect(row.trigger.width).toBe(mobile ? 44 : 28);
      expect(row.rowRight - row.trigger.right).toBeCloseTo(4);
      expect(row.trigger.right).toBeCloseTo(resting[0].trigger.right);
      expect(row.overflow).toBeLessThanOrEqual(1);
      if (row.group) {
        expect(row.group.right).toBeCloseTo(resting[0].group!.right);
        expect(row.trigger.left - row.group.right).toBeCloseTo(4);
        expect(row.group.left - row.nameRight).toBeGreaterThanOrEqual(5);
      }
    }
    const longTask = page.locator('[data-task-id="project1.task1"]');
    await expect(longTask.locator(".unread-badge")).toHaveText("99+");
    await expect(longTask.locator(".tree-row-navigation")).toHaveAccessibleName(/120 unread chat messages/);
    const openTask = page.locator('[data-task-id="project1.task2"]');
    await expect(openTask.locator(".unread-badge")).toHaveCount(0);
    await expect(openTask.locator(".tree-row-navigation")).toHaveAccessibleDescription("Chat open");
    const nestedTask = page.locator('[data-task-id="project1.task3"]');
    await expect(nestedTask.locator(".chat-open-icon")).toHaveCount(0);
    await expect(nestedTask.locator(".unread-badge")).toHaveText("3");
    await expect(page.locator('[data-task-id="project1.task4"] .resource-chat-status')).toHaveCount(0);
    for (const taskRow of [longTask, nestedTask]) {
      const truncated = await taskRow.locator(".name-text").evaluate(title => title.scrollWidth > title.clientWidth);
      expect(truncated).toBe(true);
    }

    const projectRow = rows.first();
    const trigger = triggers.first();
    await projectRow.hover();
    expect(await geometry()).toEqual(resting);
    await projectRow.locator(".tree-row-navigation").press("Tab");
    await expect(trigger).toBeFocused();
    expect(await geometry()).toEqual(resting);
    await page.keyboard.press(width === 220 ? "Space" : "Enter");
    const menu = page.locator("#tree-resource-actions");
    const create = menu.getByRole("button", { name: "New Task" });
    await expect(create).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(await geometry()).toEqual(resting);
    await page.keyboard.press("Tab");
    await expect(menu.getByRole("button", { name: "Archive" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(create).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(/project1\.task2$/);
    expect(await geometry()).toEqual(resting);
    await page.screenshot({ path: testInfo.outputPath(`chat-markers-${width}.png`) });

    await trigger.click();
    await expect(menu).toBeVisible();
    await page.locator(".tree-section .section-label").click();
    await expect(menu).toHaveCount(0);
    await expect(page).toHaveURL(/project1\.task2$/);

    await page.locator('#treeEditButton').click();
    await expect(markers).toHaveCount(0);
    await expect(triggers).toHaveCount(0);
    const overlaps=await page.locator('#projectTree .tree-item').evaluateAll(rows=>rows.some(row=>{
      const name=row.querySelector('.name')!,actions=row.querySelector('.row-actions'),drag=row.querySelector('.drag-handle');
      return (actions && name.getBoundingClientRect().right>actions.getBoundingClientRect().left+1)||(drag && drag.getBoundingClientRect().right>row.getBoundingClientRect().right+1);
    }));
    expect(overlaps).toBe(false);
    await page.locator("#treeEditButton").click();
    await expect(markers).toHaveCount(4);
    await expect(triggers).toHaveCount(5);
  });
}

test("Unread follows public Chat badges and keeps the selected detail after reading", async ({ page }) => {
  await installMockApi(page, "project1.task2");
  const writes: Array<{ user: string; resource: string; op: string; through?: number }> = [];
  const states = new Map<string, { open: boolean; unread: number; execution: number; dialogue: number; readExecution: number; readDialogue: number }>();
  const state = (user: string, resource: string) => {
    const key = `${user}:${resource}`;
    if (!states.has(key)) states.set(key, { open: false, unread: user === "User" && resource === "project1.task1" ? 2 : 0, execution: 3, dialogue: 4, readExecution: 0, readDialogue: 0 });
    return states.get(key)!;
  };
  await page.route("**/api/workspaces/ws-test/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname, user = req.headers()["x-pua-user"] || "User";
    if (path.endsWith("/users")) return json(route, { users: [{ name: "User", version: 1 }, { name: "Other", version: 1 }] });
    if (path.endsWith("/tree")) {
      const item = (resource: MockResource) => {
        const s = state(user,resource.id);
        return { ...resource, latestAgentName:"Codex", latestTurnNumber:s.execution, unreadCount:s.execution-s.readExecution, userState:{readTurnNumber:s.readExecution},
          ...(user === "User" ? {chat:{open:s.open,unreadCount:s.unread}} : {}),
          dialogueEvents:{latestTurnNumber:s.dialogue,readTurnNumber:s.readDialogue,unreadCount:s.dialogue-s.readDialogue} };
      };
      return json(route, { projects:[{...item(project),children:project.children.map(item)}], workspace:{id:"workspace",type:"workspace",title:"Isolated E2E"} });
    }
    const match = path.match(/\/resources\/([^/]+)(\/chat\/runtime)?\/(.*)$/);
    if (!match) return route.fallback();
    const resource=match[1], dialogue=Boolean(match[2]), op=match[3], s=state(user,resource);
    if (/chat\/(open|close|messages|timer)$/.test(op)) writes.push({user,resource,op});
    const chat = () => ({id:`${user}-${resource}`,resourceId:resource,open:s.open,epoch:resource==="project1.task1"&&user==="User"?1:0,unreadCount:s.unread,binding:{kind:"profile",name:"default"},messages:resource==="project1.task1"&&user==="User"?[{id:"public-1",role:"agent",text:"Public history preserved",createdAt:now}]:[]});
    if (op==="chat") return json(route,chat());
    if (op==="chat/read") {writes.push({user,resource,op});s.unread=0;return json(route,chat());}
    if (op==="chat/open"||op==="chat/close") {s.open=op.endsWith("open");return json(route,chat());}
    const count=dialogue?s.dialogue:s.execution;
    const channel=dialogue?"dialogue":"execution";
    const generation={generation:1,generationId:`gen-${channel}-${resource}`,status:"idle",turnNumber:count,createdAt:now};
    const turn={reference:`ref-${channel}-${count}`,turnId:`turn-${count}`,closed:true,status:"completed",triggerRole:"system",startEventId:1,lastEventId:2,generation};
    if(op==="status")return json(route,{resourceId:resource,generation,sessionState:"idle",session:{state:"idle"},waitingMessages:[]});
    if(op==="history/turns")return json(route,{resourceId:resource,completedTurnNumber:count,segments:[{generation,turns:[turn]}],page:{hasMore:false}});
    if(op.startsWith("history/turns/"))return json(route,{turn,latestEventId:2,items:[{type:"message",role:"assistant",text:`${channel} completed ${count}`,startEventId:1,endEventId:2}]});
    if(op==="read") {const through=req.postDataJSON().throughTurnNumber;writes.push({user,resource,op:dialogue?"dialogue-read":"execution-read",through});if(dialogue)s.readDialogue=through;else s.readExecution=through;return json(route,{readTurnNumber:through});}
    if(op==="stream")return route.fulfill({status:200,contentType:"text/event-stream",body:"retry: 1000\n\n"});
    if(op==="events")return json(route,{schema:"agenthub.semantic-events.v1",frames:[],page:{hasMore:false}});
    return route.fallback();
  });
  await page.goto("/w/ws-test/r/project1.task2");
  await page.getByRole("button", { name: "U User No preference set", exact: true }).click();
  const filter = page.getByRole("combobox", { name: "Filter projects and tasks" });
  const tree = page.locator("#projectTree");
  const task = tree.locator('[data-task-id="project1.task1"]');
  await filter.selectOption("unread");
  await expect(task.locator(".unread-badge")).toHaveText("2");
  await expect(task.locator(".chat-open-icon")).toHaveCount(0);
  await expect(tree.locator('[data-task-id="project1.task2"]')).toHaveCount(0);
  await expect(page).toHaveURL(/\/r\/project1\.task2$/);

  await task.click();
  await expect.poll(() => state("User", "project1.task1").unread).toBe(0);
  await expect(task).toHaveCount(0);
  await expect(tree).toContainText("No projects or tasks with unread chat");
  await expect(page).toHaveURL(/\/r\/project1\.task1$/);
  const details = page.locator("#detailsPanel");
  await expect(details).toContainText("Infrastructure task");
  await expect(details.getByRole("button", { name: "3 unread execution Turns" })).toHaveCount(0);
  expect(writes.filter((entry) => entry.op.endsWith("-read"))).toHaveLength(0);

  state("User", "project1.task2").unread = 1;
  await expect(tree.locator('[data-task-id="project1.task2"] .unread-badge')).toHaveText("1", { timeout: 10_000 });
  await page.locator("#treeEditButton").click();
  await expect(filter).toHaveValue("all");
  await expect(filter).toBeDisabled();
});

test("public Chat keeps multiline IME edits from scrolling the history", async ({ page }) => {
  test.setTimeout(60_000);
  await installMockApi(page);
  const messages = Array.from({ length: 40 }, (_, index) => ({
    id: `ime-${index}`, role: "agent", text: `Shared message ${index}`, createdAt: now,
  }));
  const chat = { id: "ime-chat", open: true, epoch: 1, unreadCount: 0 };
  await page.route("**/resources/project1.task1/chat?*", route => {
    const after = new URL(route.request().url()).searchParams.get("after");
    const start = after ? messages.findIndex(message => message.id === after) + 1 : 0;
    return json(route, { ...chat, messages: messages.slice(start) });
  });
  await page.route("**/resources/project1.task1/chat/messages?*", route => {
    const { id, text } = route.request().postDataJSON();
    const message = { id, text, role: "user", sender: "User", createdAt: new Date().toISOString() };
    messages.push(message);
    return json(route, { ...chat, messages: [message] });
  });
  await page.goto("/w/ws-test/r/project1.task1");
  const timeline = page.locator("#chatTimeline");
  const chatRegion = page.getByRole("region", { name: "Resource chat" });
  const composer = chatRegion.getByRole("textbox", { name: "Chat message" });
  const tailDistance = () => timeline.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop);
  const settledLayout = () => chatRegion.evaluate(async element => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return {
      top: element.querySelector("#chatTimeline")!.scrollTop,
      height: element.querySelector(".public-chat-dock")!.getBoundingClientRect().height,
    };
  });

  await expect(timeline.locator(".public-messages article")).toHaveCount(40);
  const draft = "First line\nSecond line\nThird line\nFourth line\nFifth line\n";
  await composer.fill(draft);
  await expect.poll(tailDistance).toBeLessThan(2);
  await timeline.evaluate(element => { element.scrollTop -= 32; });
  const before = await settledLayout();
  expect(await tailDistance()).toBeCloseTo(32, 0);

  const refresh = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/chat") && url.searchParams.get("after") === messages.at(-1)?.id;
  });
  const session = await page.context().newCDPSession(page);
  for (const text of ["n", "ni", "nih", "nihao", "你好"]) {
    await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await expect(composer).toHaveValue(draft + text);
    expect(await settledLayout()).toEqual(before);
  }
  await session.send("Input.insertText", { text: "你好" });
  await expect(composer).toHaveValue(`${draft}你好`);
  expect((await refresh).ok()).toBe(true);
  expect(await settledLayout()).toEqual(before);

  messages.push({ id: "ime-new", role: "agent", text: "New message while following", createdAt: now });
  await expect(timeline.getByText("New message while following")).toBeVisible({ timeout: 10_000 });
  await expect.poll(tailDistance).toBeLessThan(2);

  await composer.press("Control+Enter");
  await expect(composer).toHaveValue("");
  await expect(timeline.locator("article").last()).toContainText("你好");
  await expect.poll(tailDistance).toBeLessThan(2);
  expect((await settledLayout()).height).toBeLessThan(before.height);

  await composer.fill("Single-line message");
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  await expect(timeline.locator("article").last()).toContainText("Single-line message");
  await expect.poll(tailDistance).toBeLessThan(2);
});

test("public Chat restores the upload dialog, send card and execution model selector", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const harness = await installMockApi(page);
  const chat = { id: "composer-chat", open: true, epoch: 1, unreadCount: 0, messages: [] as Array<{ id: string; role: string; text: string; createdAt: string }> };
  let selectedBinding = { kind: "profile", name: "default" };
  const sends: Array<{ id: string; text: string }> = [];
  const uploads: Array<{ name: string; user: string | undefined }> = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/workspaces/ws-test/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith("/tree")) return json(route, {
      root: "/tmp/pua-e2e",
      workspace: { id: "workspace", type: "workspace", title: "Isolated E2E", path: "." },
      projects: [{ ...project, children: project.children.map(task => ({ ...task, agentBinding: selectedBinding })) }],
      activity: { running: [], unread: [], problems: [] },
    });
    if (path.endsWith("/agent-binding") && request.method() === "PUT") {
      selectedBinding = request.postDataJSON();
      return route.fallback();
    }
    if (path === "/api/workspaces/ws-test/resources/project1.task1" && request.method() === "GET") {
      return json(route, { ...resourceDetail(project.children[0]), agentBinding: selectedBinding });
    }
    if (path.endsWith("/chat/messages")) {
      const body = request.postDataJSON(); sends.push(body);
      chat.messages.push({ ...body, role: "user", createdAt: now });
      return json(route, chat);
    }
    if (path.endsWith("/chat/close") || path.endsWith("/chat/open")) {
      chat.open = path.endsWith("/open"); return json(route, chat);
    }
    if (path.endsWith("/chat") || path.endsWith("/chat/read")) return json(route, chat);
    if (path.endsWith("/uploads")) {
      const name = (request.postData() || "").match(/filename="([^"]+)"/)?.[1] || "unknown";
      uploads.push({ name, user: request.headers()["x-pua-user"] });
      if (name === "failed.txt") return json(route, { error: "Upload rejected" }, 400);
      return json(route, { name, path: `artifacts/upload/${name}` }, 201);
    }
    return route.fallback();
  });
  await page.goto("/w/ws-test/r/project1.task1");
  const input = page.getByRole("textbox", { name: "Chat message" });
  const send = page.getByRole("button", { name: "Send input", exact: true });
  await expect(input).toBeVisible(); await expect(send).toBeDisabled();
  await input.fill("Please review these files");
  await page.getByRole("button", { name: "Upload files", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Upload files" });
  await expect(dialog.getByText("Paste files from the clipboard")).toBeVisible();
  await page.locator("#agentUploadInput").setInputFiles([
    { name: "notes (1).txt", mimeType: "text/plain", buffer: Buffer.from("selected") },
    { name: "failed.txt", mimeType: "text/plain", buffer: Buffer.from("failure") },
  ]);
  await page.locator("#agentUploadDropZone").evaluate(element => {
    const data = new DataTransfer(); data.items.add(new File(["dropped"], "dropped.txt", { type: "text/plain" }));
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    const clipboard = new DataTransfer(); clipboard.items.add(new File(["pasted"], "pasted.txt", { type: "text/plain" }));
    document.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
  });
  await expect(dialog.getByText("3 uploaded · 1 failed.", { exact: false })).toBeVisible();
  await expect(dialog.getByText("Upload rejected", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("composer-upload.png") });
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(input).toHaveValue(/Please review these files\n\[notes \(1\).txt\].*notes%20%281%29.txt/);
  await expect(input).toHaveValue(/\[dropped.txt\]/); await expect(input).toHaveValue(/\[pasted.txt\]/);
  expect(await input.inputValue()).not.toContain("failed.txt");
  expect(uploads.every(upload => upload.user === "User")).toBe(true);
  await page.getByRole("button", { name: "Binding target", exact: true }).click();
  await page.locator('[role="option"][data-binding="profile:review"]').click();
  await expect.poll(() => harness.bindingBodies).toEqual([{ kind: "profile", name: "review" }]);
  await expect(page.getByRole("button", { name: "Binding target", exact: true })).toContainText("review");
  await page.screenshot({ path: testInfo.outputPath("composer-ready.png") });
  await input.press("Enter"); expect(sends).toHaveLength(0);
  await input.press("Control+Enter");
  await expect.poll(() => sends.length).toBe(1); await expect(input).toHaveValue("");
  await input.fill("Second message"); await send.click();
  await expect.poll(() => sends.length).toBe(2); await expect(input).toHaveValue("");
  expect(harness.inputBodies).toHaveLength(0);
  await expect(page.getByRole("tab", { name: /Dialog events/ })).toHaveCount(0);
  for (const theme of ["default", "slate", "riso"]) {
    await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      const chatPanel = document.getElementById("chatTimeline")!.closest<HTMLElement>(".persistent-chat")!;
      chatPanel.style.width = "260px"; chatPanel.style.minWidth = "260px";
    }, theme);
    await input.fill("A draft in the restored composer");
    const bounds = await page.locator(".public-chat-composer").evaluate(element => {
      const form = element.querySelector("form")!, send = element.querySelector(".chat-send-button")!;
      const options = element.querySelector(".chat-options-trigger")!;
      return { overflow: form.scrollWidth - form.clientWidth, right: send.getBoundingClientRect().right, edge: element.getBoundingClientRect().right,
        overlap: options.getBoundingClientRect().right - send.getBoundingClientRect().left };
    });
    expect(bounds.overflow).toBeLessThanOrEqual(1); expect(bounds.right).toBeLessThanOrEqual(bounds.edge);
    expect(bounds.overlap).toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath(`composer-${theme}-narrow.png`) });
  }
  await page.getByRole("button", { name: "Chat options", exact: true }).click();
  await page.getByRole("button", { name: "Close chat", exact: true }).click();
  await expect(input).toHaveCount(0); await expect(page.getByText("Second message", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reopen chat", exact: true }).click(); await expect(input).toBeVisible();
  expect(errors).toEqual([]);
});

for (const width of [1500, 390]) {
  test(`configures Telegram in Workspace Settings at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const harness = await installMockApi(page, "workspace");
    await page.addInitScript(() => localStorage.setItem("pua.web.users.v2", JSON.stringify({ version: 2, selections: { "ws-test": "disksing" } })));
    await page.route("**/api/workspaces/ws-test/users", route => json(route, { users: [{ version: 1, name: "User", preference: "" }, { version: 1, name: "disksing", preference: "" }] }));
    const saved: Array<Record<string, unknown>> = [];
    let configured = false;
    await page.route("**/api/workspaces/ws-test/telegram**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/pair")) return json(route, { url: "https://t.me/example_bot?start=example", expiresAt: "2030-01-01T00:10:00Z" });
      if (request.method() === "PUT") { saved.push(request.postDataJSON()); configured = true; }
      return json(route, { configured, enabled: configured, botName: configured ? "example_bot" : "", accounts: [], topicCount: 0, lastError: "", lastPoll: "", deliveryProblems: [] });
    });
    await page.goto("/w/ws-test");
    if (width < 700) await page.getByRole("button", { name: "Open navigation" }).click();
    await page.locator("#systemSettingsButton").click();
    const settings = page.getByRole("dialog", { name: "System Settings" });
    await settings.getByRole("button", { name: "Workspace", exact: true }).click();
    await settings.locator(".telegram-settings summary").click();
    await settings.getByLabel("Bot token", { exact: true }).fill("123:example-token-for-test-only");
    await settings.getByLabel("Enable Telegram connection").check();
    await settings.getByRole("button", { name: "Save connection" }).click();
    await expect(settings.locator(".telegram-settings")).toContainText("@example_bot");
    await expect(settings.getByLabel("Bot token", { exact: true })).toHaveValue("");
    expect(saved).toEqual([{ token: "123:example-token-for-test-only", enabled: true }]);
    await expect(settings.getByRole("combobox", { name: "Workspace user", exact: true })).toHaveValue("disksing");
    await settings.getByRole("combobox", { name: "Workspace user", exact: true }).selectOption("User");
    await settings.getByLabel("Bot token", { exact: true }).fill("123:unsaved-token");
    await settings.getByLabel("Enable Telegram connection").uncheck();
    const polls = harness.treeRequests;
    await expect.poll(() => harness.treeRequests, { timeout: 20000 }).toBeGreaterThan(polls + 1);
    await expect(settings.getByLabel("Bot token", { exact: true })).toHaveValue("123:unsaved-token");
    await expect(settings.getByRole("combobox", { name: "Workspace user", exact: true })).toHaveValue("User");
    await expect(settings.getByLabel("Enable Telegram connection")).not.toBeChecked();
    await settings.getByRole("combobox", { name: "Workspace user", exact: true }).selectOption("disksing");
    await settings.getByRole("button", { name: "Create pairing link" }).click();
    await expect(settings.getByRole("link", { name: "Open Telegram to pair this account" })).toHaveAttribute("href", "https://t.me/example_bot?start=example");
    const overflow = await settings.locator(".settings-content").evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await settings.locator(".telegram-settings").screenshot({ path: testInfo.outputPath(`telegram-settings-${width}.png`) });
  });
}
