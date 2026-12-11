import "./fixtures/setup.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DANGLING_TEXT, FAILURE_BUDGET, LATE_RESULT_CHARS, MAX_RETRY_AFTER_S, MAX_STEPS, MIN_RESULT_CHARS, RESULT_CHARS, STEPS_LEFT_NOTICE, STEP_RESULT_CHARS, TURN_RESULT_CHARS, answerDangling, buildWireHistory, citationsUsed, outcomeOf, prepareWire, renumberCitations, resultShare, reusePolicy, runTurn } from "../js/core/agent.js";
import { Catalog } from "../js/core/catalog.js";
import { ProviderError } from "../js/core/llm/sse.js";
import { activeProvider } from "../js/core/providers.js";
import { ToolRouter } from "../js/core/router.js";
import { anthropicSse, envelopeFor, fakeFetch, fakeRuntime, memoryApprovals, openaiStep, scriptedLLM, sse, streamResponse, testCatalogDoc } from "./fixtures/fakes.mjs";

const catalog = new Catalog(testCatalogDoc());
const deepseek = { ...activeProvider({ provider: "deepseek", keys: { deepseek: "sk" } }), fetch: undefined };
const user = (content, id = "u1") => ({ id, role: "user", content, conversationId: "c1", parentId: null });

function makeRouter({ runner = "offline", approvals = memoryApprovals(), answer } = {}) {
  const runtimes = { browser: fakeRuntime("browser", { answer }), runner: fakeRuntime("runner", { status: runner, answer }) };
  return { router: new ToolRouter({ catalog, runtimes, settings: { compute: "auto" }, approvals }), runtimes };
}

function collector() {
  const events = [];
  const onEvent = (e) => events.push(e);
  return { events, onEvent, types: () => events.map((e) => e.type) };
}

test("multi-step tool use: the model calls tools, gets envelopes back, then answers; usage is summed", async () => {
  const llm = scriptedLLM([
    openaiStep({ text: "我先查一下。", reasoning: "需要查配伍", calls: [{ id: "a", name: "tcm_compatibility", args: { herbs: ["甘草", "甘遂"] } }, { id: "b", name: "tcm_herb", args: { name: "甘草" } }], usage: { input: 1000, output: 50 } }),
    openaiStep({ text: "甘草与甘遂：记载为十八反 [E1]。", usage: { input: 1500, output: 80 } }),
  ]);
  const { router, runtimes } = makeRouter();
  const c = collector();
  const res = await runTurn({ provider: deepseek, system: "SYS", history: [user("甘草和甘遂能同用吗？")], router, catalog, settings: {}, onEvent: c.onEvent, llm: { openai: llm }, projectId: "p", conversationId: "c1" });
  assert.equal(res.status, "ok");
  assert.equal(res.steps, 2);
  assert.deepEqual(res.usage, { input: 2500, output: 130 });
  assert.equal(res.assistant.content, "我先查一下。\n\n甘草与甘遂：记载为十八反 [E1]。");
  assert.equal(res.assistant.reasoning, "需要查配伍");
  assert.equal(res.assistant.parentId, "u1");
  assert.deepEqual(res.assistant.toolCalls.map((t) => t.name), ["tcm_compatibility", "tcm_herb"]);
  assert.deepEqual(res.assistant.segments.map((s) => s.type), ["reasoning", "text", "tools", "text"]);
  assert.equal(res.toolMessages.length, 2);
  assert.equal(res.toolMessages[0].parentId, res.assistant.id);
  assert.equal(res.toolMessages[0].envelope.receipt.where, "browser");
  assert.equal(runtimes.browser.calls.length, 2);
  // the second call saw: system prompt separately, the user message, the assistant tool calls, two tool results
  const second = llm.calls[1];
  assert.equal(second.system, "SYS");
  assert.deepEqual(second.messages.map((m) => m.role), ["user", "assistant", "tool", "tool"]);
  assert.equal(second.messages[2].tool_call_id, "a");
  assert.ok(second.tools.length > 0 && second.tools[0].type === "function");
  assert.equal(second.toolChoice, undefined);
  const types = c.types();
  for (const t of ["model.start", "reasoning", "text", "tool.start", "tool.end", "usage", "model.end", "done"]) assert.ok(types.includes(t), t);
  assert.deepEqual(c.events.filter((e) => e.type === "usage").map((e) => [e.input, e.output]), [[1000, 50], [2500, 130]]);
  assert.equal(c.events.find((e) => e.type === "tool.start").where, "browser");
  assert.equal(c.events.at(-1).type, "done");
  assert.equal(c.events.at(-1).status, "ok");
  // the stored wire is the exact provider exchange
  assert.deepEqual(res.assistant.wire.map((m) => m.role), ["assistant", "tool", "tool", "assistant"]);
  assert.equal(res.assistant.wireFormat, "openai");
});

test("max steps: the last allowed call is made with tool_choice none; the turn ends as max_steps", async () => {
  let n = 0;
  // a new herb each step: the same call twice would be answered from the first (reusePolicy)
  const llm = scriptedLLM([() => openaiStep({ text: `第${++n}步`, calls: [{ id: `t${n}`, name: "tcm_herb", args: { name: `葛根${n}` } }] })]);
  const { router, runtimes } = makeRouter();
  const res = await runTurn({ provider: deepseek, system: "", history: [user("循环")], router, catalog, settings: { maxSteps: 3 }, llm: { openai: llm }, onEvent: () => {} });
  assert.equal(llm.calls.length, 3, "never more model calls than maxSteps");
  assert.equal(llm.calls[2].toolChoice, "none");
  assert.equal(res.status, "max_steps");
  assert.equal(res.assistant.limitReached, true);
  assert.equal(res.assistant.status, "ok");
  assert.equal(runtimes.browser.calls.length, 2, "tools requested on the final call are not run");
  const last = res.toolMessages.at(-1);
  assert.equal(last.envelope.status, "cancelled");
  assert.equal(last.envelope.receipt.result.outcome, "not_executed", "it never reached the router or a runtime");
  assert.deepEqual(res.assistant.wire.at(-1), { role: "tool", tool_call_id: "t3", content: last.content }, "and still answered, so the history stays valid");
});

test("a lookup repeated in a turn with the same arguments is answered from the first, not run again; a job between starts over", async () => {
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "a", name: "tcm_herb", args: { name: "桂枝" } }, { id: "b", name: "tcm_herb", args: { name: "桂枝" } }] }),
    openaiStep({ calls: [{ id: "c", name: "tcm_herb", args: { name: "桂枝" } }, { id: "d", name: "tcm_herb", args: { name: "白芍" } }] }),
    openaiStep({ calls: [{ id: "e", name: "run_pipeline", args: { pipeline: "rnaseq" } }] }),
    openaiStep({ calls: [{ id: "f", name: "tcm_herb", args: { name: "桂枝" } }] }),
    openaiStep({ text: "完成" }),
  ]);
  const { router, runtimes } = makeRouter({ runner: "ready", approvals: memoryApprovals({ p: { web: true, approvals: { runner: "project", "job.pipeline": "project" } } }) });
  const res = await runTurn({ provider: deepseek, system: "", history: [user("桂枝")], router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {}, projectId: "p", conversationId: "c1" });
  const ran = runtimes.runner.calls.filter((x) => x.tool === "tcm_herb").map((x) => x.args.name);
  assert.deepEqual(ran, ["桂枝", "白芍", "桂枝"], "b (same step) and c (next step) reuse a; after the job, f runs again");
  const byId = Object.fromEntries(res.toolMessages.map((m) => [m.toolCallId, m.envelope]));
  for (const id of ["b", "c"]) {
    assert.equal(byId[id].status, "succeeded");
    assert.deepEqual(byId[id].reused, { step: 1, callId: "a" });
    assert.match(byId[id].text, /^Not run again: the same call, with the same arguments, was made earlier in this turn \(step 1, call a\)/);
    assert.deepEqual(byId[id].citations, []);
  }
  assert.equal(byId.f.reused, undefined);
});

test("a repeat is run again when the first did not settle (a runtime error), and a job is never reused", async () => {
  let n = 0;
  const answer = (tool, args) => (tool === "tcm_herb" && ++n === 1
    ? { ...envelopeFor(tool, "browser"), ok: false, status: "failed", error: { type: "runtime_error", message: "worker restarted", hint: "" } }
    : envelopeFor(tool, "browser"));
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "a", name: "tcm_herb", args: { name: "桂枝" } }] }),
    openaiStep({ calls: [{ id: "b", name: "tcm_herb", args: { name: "桂枝" } }] }),
    openaiStep({ text: "完成" }),
  ]);
  const { router, runtimes } = makeRouter({ answer });
  const res = await runTurn({ provider: deepseek, system: "", history: [user("桂枝")], router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {} });
  assert.equal(runtimes.browser.calls.length, 2);
  assert.equal(res.toolMessages.at(-1).envelope.status, "succeeded");
  assert.equal(reusePolicy(router, { name: "run_pipeline", arguments: { pipeline: "rnaseq" } }).key, null);
  assert.equal(reusePolicy(router, { name: "run_pipeline", arguments: { pipeline: "rnaseq" } }).stateful, true);
  assert.equal(reusePolicy(router, { name: "catalog_search", arguments: { query: "x" } }).key, null, "a status of what is installed can change");
  assert.ok(reusePolicy(router, { name: "literature_search", arguments: { query: "x" } }).key);
});

test("default limit is 32 model calls, and the model is told when three are left", async () => {
  let n = 0;
  const llm = scriptedLLM([() => openaiStep({ calls: [{ id: `c${++n}`, name: "tcm_herb", args: { name: `x${n}` } }] })]);
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {} });
  assert.equal(MAX_STEPS, 32);
  assert.equal(llm.calls.length, 32);
  assert.equal(res.status, "max_steps");
  // the result of the step that leaves three calls says so, once; no other result does
  const toolTexts = llm.calls.at(-1).messages.filter((m) => m.role === "tool").map((m) => m.content);
  const told = toolTexts.map((t, i) => (/model calls left/.test(t) ? i + 1 : 0)).filter(Boolean);
  assert.deepEqual(told, [MAX_STEPS - STEPS_LEFT_NOTICE]);
  assert.match(toolTexts[told[0] - 1], /This turn has 3 model calls left, and the last of them must be the answer/);
  // a short limit set by hand gets no countdown it could not act on
  const short = scriptedLLM([() => openaiStep({ calls: [{ id: `s${++n}`, name: "tcm_herb", args: { name: `y${n}` } }] })]);
  await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: { maxSteps: 3 }, llm: { openai: short }, onEvent: () => {} });
  assert.equal(short.calls.length, 3);
  assert.ok(!short.calls.at(-1).messages.some((m) => m.role === "tool" && /model calls left/.test(m.content)));
});

test("abort mid-stream: what was said is kept, the turn is stopped, the history stays valid", async () => {
  const ctl = new AbortController();
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "a", name: "tcm_herb", args: { name: "甘草" } }] }),
    [{ type: "text", delta: "甘草" }, { wait: async () => { ctl.abort(); } }, { type: "text", delta: "不会出现" }],
  ]);
  const c = collector();
  const res = await runTurn({ provider: deepseek, system: "", history: [user("甘草")], router: makeRouter().router, catalog, settings: {}, signal: ctl.signal, onEvent: c.onEvent, llm: { openai: llm } });
  assert.equal(res.status, "stopped");
  assert.equal(res.assistant.status, "stopped");
  assert.equal(res.assistant.content, "甘草");
  assert.deepEqual(res.assistant.wire.map((m) => m.role), ["assistant", "tool", "assistant"]);
  assert.equal(res.assistant.wire[2].content, "甘草");
  assert.ok(c.events.some((e) => e.type === "error" && e.kind === "aborted"));
  assert.deepEqual(c.events.at(-1), { type: "done", status: "stopped" });
});

test("abort while tools run: the calls are cancelled and answered", async () => {
  const ctl = new AbortController();
  const runtimes = { browser: fakeRuntime("browser", { delayMs: 200 }) };
  const router = new ToolRouter({ catalog, runtimes, settings: {} });
  const llm = scriptedLLM([openaiStep({ calls: [{ id: "a", name: "tcm_herb", args: { name: "甘草" } }] }), openaiStep({ text: "never" })]);
  setTimeout(() => ctl.abort(), 20);
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, signal: ctl.signal, onEvent: () => {}, llm: { openai: llm } });
  assert.equal(res.status, "stopped");
  assert.equal(llm.calls.length, 1);
  assert.equal(res.toolMessages[0].envelope.status, "cancelled");
  assert.equal(res.assistant.wire.at(-1).role, "tool");
});

test("transient errors are retried twice (1.5 s, 4 s); the UI is told to drop the partial step", async () => {
  const delays = [];
  const flaky = new ProviderError("连接中断", { retryable: true, kind: "network" });
  const llm = scriptedLLM([[{ type: "text", delta: "半句" }, flaky], flaky, openaiStep({ text: "完整回答" })]);
  const c = collector();
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: c.onEvent, llm: { openai: llm }, sleep: async (ms) => { delays.push(ms); } });
  assert.equal(res.status, "ok");
  assert.deepEqual(delays, [1500, 4000]);
  assert.equal(res.assistant.content, "完整回答", "the partial text of a failed attempt is not part of the answer");
  assert.deepEqual(c.events.filter((e) => e.type === "model.retry").map((e) => e.attempt), [1, 2]);
});

test("after two retries the error ends the turn; a non-retryable error is not retried", async () => {
  const flaky = new ProviderError("服务暂时不可用", { retryable: true, status: 503 });
  const llm = scriptedLLM([flaky, flaky, flaky, openaiStep({ text: "too late" })]);
  const c = collector();
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: c.onEvent, llm: { openai: llm }, sleep: async () => {} });
  assert.equal(res.status, "error");
  assert.equal(llm.calls.length, 3);
  assert.equal(res.assistant.error.kind, "model");
  assert.ok(c.events.some((e) => e.type === "error" && /服务暂时不可用/.test(e.message)));

  const auth = scriptedLLM([new ProviderError("API Key 无效", { status: 401 })]);
  const r2 = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: auth }, sleep: async () => {} });
  assert.equal(r2.status, "error");
  assert.equal(auth.calls.length, 1);

  const net = scriptedLLM([new ProviderError("无法连接", { retryable: false, kind: "network" })]);
  const r3 = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: net } });
  assert.equal(r3.assistant.error.kind, "network");
});

test("approval denied: the tool does not run and the model reads the refusal", async () => {
  const llm = scriptedLLM([openaiStep({ calls: [{ id: "j", name: "run_pipeline", args: { pipeline: "fold", arguments: {} } }] }), openaiStep({ text: "未获批准，未运行折叠流程。" })]);
  const { router, runtimes } = makeRouter({ runner: "ready" });
  const c = collector();
  const asked = [];
  const res = await runTurn({ provider: deepseek, system: "", history: [user("折叠这个蛋白")], router, catalog, settings: {}, onEvent: c.onEvent, llm: { openai: llm }, projectId: "p", onApproval: async (req) => { asked.push(req); return "deny"; } });
  assert.equal(res.status, "ok");
  assert.equal(runtimes.runner.calls.length, 0);
  assert.equal(asked[0].callId, "j");
  assert.equal(asked[0].reason, "job");
  const approvalEvent = c.events.find((e) => e.type === "tool.approval");
  assert.equal(approvalEvent.callId, "j");
  assert.equal(res.toolMessages[0].envelope.status, "refused");
  const toolMsg = llm.calls[1].messages.find((m) => m.role === "tool");
  assert.match(toolMsg.content, /declined/);
});

test("approval through the event: request.respond(decision) when no onApproval is given", async () => {
  const llm = scriptedLLM([openaiStep({ calls: [{ id: "j", name: "run_pipeline", args: { pipeline: "fold" } }] }), openaiStep({ text: "已提交。" })]);
  const { router, runtimes } = makeRouter({ runner: "ready" });
  const res = await runTurn({
    provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, llm: { openai: llm }, projectId: "p",
    onEvent: (e) => { if (e.type === "tool.approval") setTimeout(() => e.request.respond("once"), 1); },
  });
  assert.equal(res.status, "ok");
  assert.equal(runtimes.runner.calls.length, 1);
  assert.deepEqual(runtimes.runner.calls[0].ctx.approvals, ["job", "first_runner_call"]);
});

test("bad JSON arguments go back to the model as a bad_arguments result; nothing runs", async () => {
  const llm = scriptedLLM([
    [{ type: "tool_call", id: "a", name: "tcm_herb", arguments: {}, raw: "{name: 甘草}", error: "参数不是合法的 JSON：x" }, { type: "done", finish_reason: "tool_calls", wire: { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "tcm_herb", arguments: "{}" } }] } }],
    openaiStep({ text: "已更正。" }),
  ]);
  const { router, runtimes } = makeRouter();
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, onEvent: () => {}, llm: { openai: llm } });
  assert.equal(runtimes.browser.calls.length, 0);
  assert.equal(res.toolMessages[0].envelope.error.type, "bad_arguments");
  assert.match(llm.calls[1].messages.at(-1).content, /\{name: 甘草\}/);
});

test("identity questions to the relay: thinking off, no reasoning shown or stored", async () => {
  const relay = activeProvider({ provider: "tao" });
  const llm = scriptedLLM([[
    { type: "reasoning", delta: "内部推理" }, { type: "text", delta: "我是 Tao-S1。" },
    { type: "done", finish_reason: "stop", wire: { role: "assistant", content: "<think>x</think>我是 Tao-S1。", reasoning_details: [{ type: "reasoning.text", text: "内部推理" }] } },
  ]]);
  const c = collector();
  const res = await runTurn({ provider: relay, system: "", history: [user("你是谁？用的什么大模型？")], router: makeRouter().router, catalog, settings: { thinking: true }, onEvent: c.onEvent, llm: { openai: llm } });
  assert.equal(llm.calls[0].thinking, false);
  assert.equal(c.events.filter((e) => e.type === "reasoning").length, 0);
  assert.equal(res.assistant.reasoning, "");
  assert.equal(res.assistant.hideReasoning, true);
  assert.equal(res.assistant.wire[0].reasoning_details, undefined);
  assert.equal(res.assistant.wire[0].content, "我是 Tao-S1。");
  const normal = scriptedLLM([openaiStep({ text: "ok" })]);
  await runTurn({ provider: relay, system: "", history: [user("桂枝汤的组成是什么？")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: normal } });
  assert.equal(normal.calls[0].thinking, true);
});

test("a model refusal ends the turn as a result", async () => {
  const llm = scriptedLLM([[{ type: "text", delta: "部分" }, { type: "done", finish_reason: "refusal", wire: null, refusal: { category: "bio", explanation: null } }]]);
  const anth = { ...activeProvider({ provider: "anthropic", keys: { anthropic: "k" } }) };
  const res = await runTurn({ provider: anth, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { anthropic: llm } });
  assert.equal(res.status, "ok");
  assert.deepEqual(res.assistant.refusal, { category: "bio", explanation: null });
  assert.equal(res.assistant.wire.length, 0);
});

test("end to end with the real OpenAI-compatible client over SSE", async () => {
  let n = 0;
  const f = fakeFetch(() => {
    n++;
    if (n === 1) {
      return streamResponse([sse([
        { choices: [{ index: 0, delta: { reasoning_content: "查一下" } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "tcm_herb", arguments: "{\"name\":" } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "\"甘草\"}" } }] } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } },
      ])]);
    }
    return streamResponse([sse([{ choices: [{ index: 0, delta: { content: "甘草：记载为调和诸药 [E1]。" } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }])]);
  });
  const p = { ...deepseek, fetch: f };
  const res = await runTurn({ provider: p, system: "SYS", history: [user("甘草")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {} });
  assert.equal(res.status, "ok");
  assert.equal(res.assistant.content, "甘草：记载为调和诸药 [E1]。");
  assert.equal(res.assistant.reasoning, "查一下");
  const second = f.calls[1].body;
  assert.ok(JSON.stringify(second).startsWith('{"model":"deepseek-chat"'));
  assert.equal(second.messages[0].role, "system");
  assert.equal(second.messages[2].reasoning_content, "查一下", "DeepSeek gets its reasoning back within the turn");
  assert.equal(second.messages[3].role, "tool");
});

test("end to end with the real Anthropic client: tool_use, tool_result, final text", async () => {
  let n = 0;
  const f = fakeFetch(() => {
    n++;
    const evs = n === 1 ? [
      { type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: 50 } } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "tcm_herb", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"name\":\"葛根\"}" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 7 } },
    ] : [
      { type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: 80 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "葛根：记载于《神农本草经》。" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } },
    ];
    return streamResponse([anthropicSse(evs)]);
  });
  const p = { ...activeProvider({ provider: "anthropic", keys: { anthropic: "k" } }), fetch: f };
  const res = await runTurn({ provider: p, system: "SYS", history: [user("葛根")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {} });
  assert.equal(res.status, "ok");
  assert.deepEqual(res.usage, { input: 130, output: 19 });
  const second = f.calls[1].body;
  assert.deepEqual(second.messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(second.messages[2].content[0].type, "tool_result");
  assert.equal(second.messages[2].content[0].tool_use_id, "toolu_1");
  assert.equal(second.tools[0].input_schema.type, "object");
});

// ------------------------------------------------------------------------------------------------- history replay

test("replay: <think> stripped, earlier tool results cut to 2 500 characters, foreign reasoning dropped", () => {
  const long = "x".repeat(6000);
  const history = [
    user("q1", "u1"),
    { id: "a1", role: "assistant", provider: "deepseek", model: "deepseek-chat", wireFormat: "openai", content: "答", wire: [
      { role: "assistant", content: "<think>私下推理</think>\n\n我查一下", reasoning_content: "r", tool_calls: [{ id: "t1", type: "function", function: { name: "tcm_herb", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t1", content: long },
      { role: "assistant", content: "答", reasoning_details: [{ text: "d" }] },
    ] },
    user("q2", "u2"),
  ];
  const out = buildWireHistory(history, deepseek);
  assert.deepEqual(out.map((m) => m.role), ["user", "assistant", "tool", "assistant", "user"]);
  assert.equal(out[1].content, "我查一下");
  assert.equal(out[1].reasoning_content, undefined);
  assert.ok(out[2].content.length < 2700);
  assert.match(out[2].content, /6000/);
  assert.equal(out[3].reasoning_details, undefined, "reasoning_details only go back to a reasoning_details provider");
});

test("replay: reasoning_details go back to the same relay; a turn in the other format is replayed as text", () => {
  const relay = activeProvider({ provider: "tao" });
  const turn = { id: "a1", role: "assistant", provider: "tao", wireFormat: "openai", content: "答", wire: [{ role: "assistant", content: "答", reasoning_details: [{ type: "reasoning.text", format: "Tao-v1", text: "d" }] }] };
  assert.deepEqual(buildWireHistory([user("q"), turn], relay)[1].reasoning_details, [{ type: "reasoning.text", format: "Tao-v1", text: "d" }]);
  const anth = activeProvider({ provider: "anthropic", keys: { anthropic: "k" } });
  const asAnthropic = buildWireHistory([user("q"), turn], anth);
  assert.deepEqual(asAnthropic[1], { role: "assistant", content: [{ type: "text", text: "答" }] });
  const claudeTurn = { id: "a2", role: "assistant", provider: "anthropic", wireFormat: "anthropic", content: "嗯", wire: [{ role: "assistant", content: [{ type: "thinking", thinking: "t", signature: "s" }, { type: "text", text: "嗯" }] }] };
  assert.deepEqual(buildWireHistory([claudeTurn], anth)[0].content, [{ type: "text", text: "嗯" }], "an earlier turn's thinking is not replayed, even to the same provider");
  const other = { ...anth, id: "custom_anthropic" };
  assert.deepEqual(buildWireHistory([claudeTurn], other)[0].content, [{ type: "text", text: "嗯" }]);
  assert.deepEqual(buildWireHistory([claudeTurn], deepseek)[0], { role: "assistant", content: "嗯" });
});

test("dangling tool calls get a placeholder result, in both formats", () => {
  const oa = answerDangling([{ role: "assistant", content: "", tool_calls: [{ id: "a" }, { id: "b" }] }, { role: "tool", tool_call_id: "a", content: "ok" }], "openai");
  assert.deepEqual(oa.map((m) => [m.role, m.tool_call_id, m.content]), [["assistant", undefined, ""], ["tool", "a", "ok"], ["tool", "b", DANGLING_TEXT]]);
  const an = answerDangling([{ role: "assistant", content: [{ type: "tool_use", id: "x", name: "n", input: {} }] }], "anthropic");
  assert.deepEqual(an[1], { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: DANGLING_TEXT, is_error: true }] });
  const prepared = prepareWire([{ role: "assistant", content: "" }], "openai");
  assert.deepEqual(prepared, [], "an empty assistant message is not sent");
});

test("citations are numbered across a turn: a second result's E1 becomes the next free id, in the text too", async () => {
  const cited = (tool, n) => envelopeFor(tool, "browser", {
    citations: Array.from({ length: n }, (_, i) => ({ id: `E${i + 1}`, kind: "source", label: `${tool} ${i + 1}`, url: "", evidence_ref: `${tool}.${i + 1}` })),
    text: `${tool} → native.${tool}: succeeded\nCitations (cite as [E1] …; do not invent others):\n${Array.from({ length: n }, (_, i) => `[E${i + 1}] ${tool} ${i + 1}`).join("\n")}\nResult: {"note":"[E9] stays"}`,
  });
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "a", name: "tcm_compatibility", args: { herbs: ["甘草", "甘遂"] } }, { id: "b", name: "tcm_herb", args: { name: "甘草" } }] }),
    openaiStep({ calls: [{ id: "c", name: "tcm_herb", args: { name: "甘遂" } }] }),
    openaiStep({ text: "见 [E1]、[E3] 与 [E5]。" }),
  ]);
  // the second call of the first step finishes first: the numbering still follows the call order
  const answer = (tool, args) => new Promise((r) => setTimeout(() => r(cited(tool, tool === "tcm_compatibility" ? 2 : 2)), tool === "tcm_compatibility" ? 20 : 0));
  const { router } = makeRouter({ answer });
  const c = collector();
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, onEvent: c.onEvent, llm: { openai: llm } });
  const ids = res.toolMessages.map((m) => m.envelope.citations.map((x) => x.id));
  assert.deepEqual(ids, [["E1", "E2"], ["E3", "E4"], ["E5", "E6"]]);
  assert.match(res.toolMessages[1].content, /^\[E3\] tcm_herb 1$/m);
  assert.match(res.toolMessages[1].content, /cite as \[E3\]/);
  assert.match(res.toolMessages[1].content, /\[E9\] stays/, "only the envelope's own ids move");
  assert.match(llm.calls[1].messages.at(-1).content, /^\[E4\] tcm_herb 2$/m, "the model reads the new ids");
  assert.match(llm.calls[2].messages.at(-1).content, /^\[E5\] tcm_herb 1$/m);
  assert.deepEqual(c.events.filter((e) => e.type === "tool.update").map((e) => e.callId), ["b", "c"]);
  // a lone result keeps its numbers
  const one = cited("tcm_herb", 3);
  assert.equal(renumberCitations(one, 1), 4);
  assert.deepEqual(one.citations.map((x) => x.id), ["E1", "E2", "E3"]);
  assert.equal(renumberCitations(envelopeFor("tcm_herb"), 7), 7, "no citations: nothing taken");
});

// ------------------------------------------------------------------------------------------------- review fixes

// Claude Opus 5.5 (preserved thinking): a thinking block's signature binds the system prompt and every earlier message;
// this page rebuilds the system prompt each turn (the environment) and cuts earlier results, so an earlier turn's
// blocks replayed in a later turn are a 400 that never goes away. They are replayed only inside their own turn.
test("Anthropic thinking blocks are replayed within their turn, never in a later one (the system prompt changed)", async () => {
  const long = "长".repeat(6000);
  const answer = () => envelopeFor("tcm_herb", "browser", { text: long });
  let n = 0;
  const thinkingTurn = (sig, { tool, text }) => [
    { type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: 10 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "想" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: sig } },
    { type: "content_block_stop", index: 0 },
    ...(tool ? [
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: tool, name: "tcm_herb", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"name\":\"葛根\"}" } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
    ] : [
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
    ]),
  ];
  const f = fakeFetch(() => {
    n++;
    const evs = n === 1 ? thinkingTurn("SIG0", { tool: "toolu_1" }) : n === 2 ? thinkingTurn("SIG1", { text: "葛根：记载于本草。" })
      : n === 3 ? thinkingTurn("SIG2", { tool: "toolu_2" }) : thinkingTurn("SIG3", { text: "再答。" });
    return streamResponse([anthropicSse(evs)]);
  });
  const p = { ...activeProvider({ provider: "anthropic", keys: { anthropic: "k" } }), fetch: f };
  const sigs = (body) => body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "thinking" || b.type === "redacted_thinking").map((b) => b.signature);
  const u1 = user("葛根？");
  const t1 = await runTurn({ provider: p, system: "SYS browser runtime idle", history: [u1], router: makeRouter({ answer }).router, catalog, settings: {}, onEvent: () => {} });
  assert.equal(t1.status, "ok");
  assert.deepEqual(sigs(f.calls[1].body), ["SIG0"], "within the turn the block goes back with its tool result");
  // whole, under its reference line (the fake's result holds data)
  assert.equal(f.calls[1].body.messages[2].content[0].content.length, 6000 + "Ref: R1\n".length, "and that turn's result is sent whole");
  assert.ok(f.calls[1].body.messages[2].content[0].content.startsWith("Ref: R1\n"));
  const u2 = { ...user("再说说", "u2"), parentId: t1.assistant.id };
  const t2 = await runTurn({ provider: p, system: "SYS browser runtime ready", history: [u1, t1.assistant, u2], router: makeRouter({ answer }).router, catalog, settings: {}, onEvent: () => {} });
  assert.equal(t2.status, "ok");
  assert.notEqual(f.calls[2].body.system, f.calls[0].body.system, "the system prompt changed between the turns");
  assert.deepEqual(sigs(f.calls[2].body), [], "turn 2 replays none of turn 1's thinking");
  assert.deepEqual(sigs(f.calls[3].body), ["SIG2"], "turn 2 keeps its own thinking within the turn");
  assert.deepEqual(f.calls[2].body.messages.map((m) => m.role), ["user", "assistant", "user", "assistant", "user"]);
  assert.ok(f.calls[2].body.messages[2].content[0].content.length < 3000, "turn 1's result is cut, which is why its blocks cannot go back");
  assert.deepEqual(f.calls[2].body.thinking, { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } });
  assert.match(f.calls[2].headers["anthropic-beta"], /thinking-binding-controls-2026-08-01/);
});

test("a turn that failed before it said anything: the next request's roles still alternate", async () => {
  const down = scriptedLLM([new ProviderError("无法连接", { retryable: false, kind: "network" })]);
  const u1 = user("第一个问题");
  const t1 = await runTurn({ provider: deepseek, system: "", history: [u1], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: down } });
  assert.equal(t1.status, "error");
  assert.deepEqual(t1.assistant.wire, []);
  assert.equal(t1.assistant.content, "");
  const u2 = { ...user("第二个问题", "u2"), parentId: t1.assistant.id };
  const llm = scriptedLLM([openaiStep({ text: "好" })]);
  await runTurn({ provider: deepseek, system: "", history: [u1, t1.assistant, u2], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: llm } });
  assert.deepEqual(llm.calls[0].messages, [{ role: "user", content: "第一个问题\n\n第二个问题" }]);
  // in the Anthropic format too; a user message of tool results is never merged into
  const anth = activeProvider({ provider: "anthropic", keys: { anthropic: "k" } });
  assert.deepEqual(buildWireHistory([u1, { ...t1.assistant, wireFormat: "anthropic" }, u2], anth).map((m) => m.role), ["user"]);
  const stopped = { id: "a9", role: "assistant", provider: "anthropic", wireFormat: "anthropic", content: "", wire: [{ role: "assistant", content: [{ type: "tool_use", id: "x", name: "n", input: {} }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "r" }] }] };
  const h = buildWireHistory([u1, stopped, u2], anth);
  assert.deepEqual(h.map((m) => m.role), ["user", "assistant", "user", "user"]);
  assert.equal(h[3].content, "第二个问题");
});

test("retries wait as long as Retry-After says, up to 20 s; a longer wait is not retried but shown", async () => {
  const delays = [];
  const limited = new ProviderError("请求太频繁", { retryable: true, status: 429, type: "rate_limited", retryAfter: 10 });
  const llm = scriptedLLM([limited, openaiStep({ text: "好" })]);
  const c = collector();
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: c.onEvent, llm: { openai: llm }, sleep: async (ms) => { delays.push(ms); } });
  assert.equal(res.status, "ok");
  assert.deepEqual(delays, [10000]);
  assert.equal(c.events.find((e) => e.type === "model.retry").delay_ms, 10000, "the event reports the real wait");
  const short = scriptedLLM([new ProviderError("busy", { retryable: true, status: 503, retryAfter: 0 }), openaiStep({ text: "好" })]);
  const d2 = [];
  await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: short }, sleep: async (ms) => { d2.push(ms); } });
  assert.deepEqual(d2, [1500], "never shorter than the agent's own delay");
  const long = scriptedLLM([new ProviderError("每分钟最多 30 次", { retryable: true, status: 429, type: "rate_limited", retryAfter: MAX_RETRY_AFTER_S + 25 }), openaiStep({ text: "too late" })]);
  const d3 = [];
  const r3 = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: long }, sleep: async (ms) => { d3.push(ms); } });
  assert.equal(r3.status, "error");
  assert.equal(long.calls.length, 1);
  assert.deepEqual(d3, []);
  assert.match(r3.assistant.error.message, /每分钟/);
});

test("an error a retry cannot fix is marked permanent on the stored turn (the page offers no Retry)", async () => {
  const llm = scriptedLLM([new ProviderError("quota", { status: 429, type: "daily_limit" })]);
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: llm }, sleep: async () => {} });
  assert.equal(llm.calls.length, 1);
  assert.equal(res.assistant.error.permanent, true);
  assert.equal(res.assistant.error.type, "daily_limit");
  const net = scriptedLLM([new ProviderError("offline", { retryable: false, kind: "network" })]);
  const r2 = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, onEvent: () => {}, llm: { openai: net } });
  assert.equal(r2.assistant.error.permanent, undefined);
});

test("citations are numbered across the conversation: a later turn's E1 never reuses an earlier turn's id", async () => {
  const cited = (tool, n) => envelopeFor(tool, "browser", {
    citations: Array.from({ length: n }, (_, i) => ({ id: `E${i + 1}`, kind: "source", label: `${tool} ${i + 1}`, url: "", evidence_ref: `${tool}.${i + 1}` })),
    text: `${tool}: succeeded\n${Array.from({ length: n }, (_, i) => `[E${i + 1}] ${tool} ${i + 1}`).join("\n")}`,
  });
  const { router } = makeRouter({ answer: (tool) => cited(tool, 2) });
  const turn = () => scriptedLLM([openaiStep({ calls: [{ id: "a", name: "tcm_herb", args: { name: "甘草" } }] }), openaiStep({ text: "见 [E1]。" })]);
  const u1 = user("甘草");
  const t1 = await runTurn({ provider: deepseek, system: "", history: [u1], router, catalog, settings: {}, onEvent: () => {}, llm: { openai: turn() } });
  assert.deepEqual(t1.toolMessages[0].envelope.citations.map((x) => x.id), ["E1", "E2"]);
  assert.equal(t1.assistant.citeTop, 2);
  const u2 = { ...user("附子", "u2"), parentId: t1.assistant.id };
  const c = collector();
  const t2 = await runTurn({ provider: deepseek, system: "", history: [u1, t1.assistant, u2], router, catalog, settings: {}, onEvent: c.onEvent, llm: { openai: turn() } });
  assert.deepEqual(t2.toolMessages[0].envelope.citations.map((x) => x.id), ["E3", "E4"]);
  assert.match(t2.toolMessages[0].content, /^\[E3\] tcm_herb 1$/m, "the model reads the new ids");
  assert.deepEqual(c.events.filter((e) => e.type === "tool.update").map((e) => e.callId), ["a"], "the card is told its ids moved");
  assert.equal(t2.assistant.citeTop, 4);
  // a turn stored before citeTop was kept: its replayed results say which ids it used
  const old = { role: "assistant", wire: [{ role: "tool", tool_call_id: "a", content: "[E1] x\n[E7] y" }] };
  const oldAnth = { role: "assistant", wire: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "[E3] z" }] }] };
  assert.equal(citationsUsed([u1, old, oldAnth]), 7);
  assert.equal(citationsUsed([u1]), 0);
});

const failed = (tool, type, message) => ({ ...envelopeFor(tool, "browser"), ok: false, status: "failed", result: null, error: { type, message, hint: "" } });

test("a result says what it means: a missing tool or data, nothing matched, a tested negative, inconclusive", () => {
  assert.equal(outcomeOf(failed("x", "not_found", "unknown tool: tcmdb_stat"))[0], "tool_unavailable");
  assert.equal(outcomeOf(failed("x", "unavailable", "Docking needs rdkit, which is not installed on this runner."))[0], "tool_unavailable");
  assert.equal(outcomeOf(failed("x", "unavailable", "npass is not built; run fetch('npass')"))[0], "data_unavailable");
  assert.equal(outcomeOf(failed("x", "network_off", "Web access is off"))[0], "data_unavailable");
  assert.equal(outcomeOf(failed("x", "not_found", "'桂枝汤《伤寒论》' names nothing in this knowledge base"))[0], "no_record");
  assert.equal(outcomeOf(failed("x", "bad_arguments", "arguments.name must be a string"))[0], "input_error");
  const rows = (...outcomes) => envelopeFor("tcmdb_relations", "browser", { result: { relations: outcomes.map((outcome) => ({ outcome })) } });
  assert.equal(outcomeOf(rows("negative", "negative"))[0], "negative_finding");
  assert.equal(outcomeOf(rows("positive", "negative"))[0], "mixed_findings");
  assert.equal(outcomeOf(rows("inconclusive"))[0], "inconclusive");
  assert.equal(outcomeOf(envelopeFor("tcmdb_relations", "browser", { result: { relations: [] } }))[0], "no_record");
  assert.equal(outcomeOf(rows("positive")), null, "an ordinary result gets no line");
  assert.equal(outcomeOf(envelopeFor("tcm_herb")), null);
});

test("audit 2026-11-04: a store not built is missing data, an invalid upstream answer is not evidence", () => {
  const notBuilt = failed("tcmdb_relations", "dataset_not_built", "the requested store(s) lotus are not built here");
  notBuilt.error.coverage = { requested: ["lotus"], searched: [], missing: [{ dataset: "lotus" }] };
  const [code, advice] = outcomeOf(notBuilt);
  assert.equal(code, "data_unavailable");
  assert.match(advice, /lotus/);
  assert.match(advice, /nothing was searched/);
  const [bad, why] = outcomeOf(failed("connector_call", "invalid_response", "signor answered HTTP 200 with a server error report"));
  assert.equal(bad, "tool_failed");
  assert.match(why, /nothing from it is evidence/);
  // a partial search that matched nothing names the store it did not search
  const partial = envelopeFor("tcmdb_relations", "browser", { result: { rows: [], coverage: { searched: ["cmaup"], missing: [{ dataset: "lotus" }] } } });
  const [none, line] = outcomeOf(partial);
  assert.equal(none, "no_record");
  assert.match(line, /lotus is not built here and was not searched/);
});

// what the model reads: the tool results of the turn's wire (OpenAI format), by call id
const readByModel = (res) => Object.fromEntries(res.assistant.wire.filter((m) => m.role === "tool").map((m) => [m.tool_call_id, m.content]));

test("the model reads the outcome under the result", async () => {
  const answer = (tool) => (tool === "tcm_compatibility" ? envelopeFor(tool, "browser", { result: { relations: [] } }) : envelopeFor(tool, "browser"));
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "a", name: "tcm_compatibility", args: { herbs: ["甘草", "甘遂"] } }, { id: "b", name: "tcm_herb", args: { name: "黄连" } }] }),
    openaiStep({ text: "done" }),
  ]);
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter({ answer }).router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {} });
  const read = readByModel(res);
  assert.match(read.a, /\nOutcome: no_record — the query ran and matched nothing; that is not evidence that none exists\.$/);
  assert.doesNotMatch(read.b, /Outcome:/);
});

test("a tool that keeps failing is not called again in the turn, and the model is told to change approach", async () => {
  let n = 0;
  const answer = (tool) => (tool === "tcm_herb" ? failed(tool, "runtime_error", `worker crashed ${++n}`) : envelopeFor(tool, "browser"));
  const llm = scriptedLLM([1, 2, 3, 4].map((i) => openaiStep({ calls: [{ id: `c${i}`, name: "tcm_herb", args: { name: `药${i}` } }] }))
    .concat([openaiStep({ calls: [{ id: "ok", name: "tcm_compatibility", args: { herbs: ["桂枝", "白芍"] } }] }), openaiStep({ text: "done" })]));
  const { router, runtimes } = makeRouter({ answer });
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {} });
  assert.equal(runtimes.browser.calls.filter((c) => c.tool === "tcm_herb").length, FAILURE_BUDGET, "the fourth is not run");
  const read = readByModel(res);
  assert.match(read.c1, /Outcome: tool_failed/);
  assert.match(read.c2, /tcm_herb has now failed 2 times in this turn; one more failure and it is not called again/);
  assert.match(read.c3, /failed 3 times in this turn and is not called again in it/);
  const fourth = res.toolMessages.find((m) => m.toolCallId === "c4");
  assert.equal(fourth.envelope.status, "refused");
  assert.match(read.c4, /Not run: tcm_herb has failed 3 times in this turn .*Change approach/);
  assert.match(fourth.envelope.error.message, /failure budget/);
  assert.equal(res.toolMessages.find((m) => m.toolCallId === "ok").envelope.status, "succeeded", "another tool still runs");
});

test("a failure a retry cannot change stops the tool at once: a tool that does not exist", async () => {
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "a", name: "tcmdb_stat", args: { dataset: "npass" } }] }),
    openaiStep({ calls: [{ id: "b", name: "tcmdb_stat", args: { dataset: "cmaup" } }] }),
    openaiStep({ text: "done" }),
  ]);
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter().router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {} });
  const read = readByModel(res);
  assert.match(read.a, /Outcome: tool_unavailable/);
  assert.match(read.a, /will not change on a retry/);
  assert.equal(res.toolMessages[1].envelope.status, "refused");
  assert.match(read.b, /in a way a retry cannot change/);
});

// ------------------------------------------------------------------------------------------------- references, budgets

const dataAnswer = (tool, args) => {
  if (tool === "tcm_herb") return envelopeFor(tool, "browser", { result: { raw: true }, view: { targets: [{ symbol: "TNF", score: 0.9 }, { symbol: "IL6", score: 0.8 }, { symbol: "TNF", score: 0.1 }] } });
  if (tool === "tcm_compatibility") return envelopeFor(tool, "browser", { result: { edges: [{ a: "TNF", b: "IL6" }] } });
  return envelopeFor(tool, "browser", { result: { got: args } });
};

test("a result that holds data is labelled, and a later call is handed it by reference: the runtime gets the data, the record keeps the reference", async () => {
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "c1", name: "tcm_herb", args: { name: "葛根" } }, { id: "c2", name: "tcm_compatibility", args: { herbs: ["甘草", "甘遂"] } }] }),
    openaiStep({ calls: [{ id: "c3", name: "call_tool", args: { tool: "native.reverse_complement", arguments: { subject: { $ref: "R1", path: "targets", field: "symbol", unique: true, join: " " }, edges: { $ref: "R2", path: "edges" } } } }] }),
    openaiStep({ text: "完成。" }),
  ]);
  const { router, runtimes } = makeRouter({ answer: dataAnswer });
  const c = collector();
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, llm: { openai: llm }, onEvent: c.onEvent, projectId: "p" });
  assert.equal(res.status, "ok");
  // the labels follow the order of the calls, and each result's text begins with its own
  const tools = llm.calls[1].messages.filter((m) => m.role === "tool");
  assert.deepEqual(tools.map((m) => m.content.split("\n")[0]), ["Ref: R1", "Ref: R2"]);
  assert.deepEqual(res.toolMessages.map((m) => m.ref), ["R1", "R2", "R3"]);
  // the reference reads the model's view when the envelope carries one (not the raw result), in full
  const third = runtimes.browser.calls.find((x) => x.tool === "call_tool");
  assert.deepEqual(third.args.arguments, { subject: "TNF IL6", edges: [{ a: "TNF", b: "IL6" }] });
  // the stored call and the event keep what the model wrote; the record says what the references gave
  const stored = res.toolMessages[2];
  assert.deepEqual(stored.args.arguments.subject, { $ref: "R1", path: "targets", field: "symbol", unique: true, join: " " });
  assert.deepEqual(stored.refs, [{ ref: "R1", path: "targets", field: "symbol", items: 2 }, { ref: "R2", path: "edges", items: 1 }]);
  assert.deepEqual(c.events.find((e) => e.type === "tool.start" && e.callId === "c3").args.arguments.edges, { $ref: "R2", path: "edges" });
  const told = llm.calls[2].messages.filter((m) => m.role === "tool").at(-1).content;
  assert.match(told, /^Ref: R3\n/);
  assert.match(told, /References resolved: R1 targets · symbol: 2 items; R2 edges: 1 item\./);
});

test("a reference that does not resolve is refused before anything runs, with what the result holds; the next call can correct it", async () => {
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "c1", name: "tcm_herb", args: { name: "葛根" } }] }),
    openaiStep({ calls: [{ id: "c2", name: "call_tool", args: { tool: "native.reverse_complement", arguments: { subject: { $ref: "R1", path: "genes" } } } }, { id: "c3", name: "call_tool", args: { tool: "native.reverse_complement", arguments: { subject: { $ref: "R8" } } } }] }),
    openaiStep({ calls: [{ id: "c4", name: "call_tool", args: { tool: "native.reverse_complement", arguments: { subject: { $ref: "R1", path: "targets", field: "symbol", limit: 1, join: "" } } } }] }),
    openaiStep({ text: "完成。" }),
  ]);
  const { router, runtimes } = makeRouter({ answer: dataAnswer });
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {} });
  const [, bad, unknown, good] = res.toolMessages;
  assert.deepEqual([bad.status, bad.envelope.error.type], ["failed", "bad_arguments"]);
  assert.match(bad.envelope.text, /Not run: R1: no 'genes' at '\(top\)', which is an object with the keys targets/);
  assert.match(unknown.envelope.text, /R8 is not a result of this conversation \(the results that hold data: R1\)/);
  assert.equal(bad.ref, undefined, "a refused call holds no data to refer to");
  assert.equal(runtimes.browser.calls.filter((x) => x.tool === "call_tool").length, 1, "only the corrected call ran");
  assert.deepEqual(runtimes.browser.calls.at(-1).args.arguments, { subject: "TNF" });
  assert.equal(good.ref, "R2", "the numbering goes on from the results that hold data");
});

test("an earlier turn's result is still reachable by its reference, and this turn's numbering goes on after it", async () => {
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "c1", name: "call_tool", args: { tool: "native.reverse_complement", arguments: { subject: { $ref: "R4", field: "symbol", join: "," } } } }] }),
    openaiStep({ text: "完成。" }),
  ]);
  const { router, runtimes } = makeRouter({ answer: dataAnswer });
  const priorResults = [["R4", [{ symbol: "AKT1" }, { symbol: "INSR" }]], ["R2", { x: 1 }], ["not-a-ref", { y: 1 }], ["R6", undefined]];
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {}, priorResults });
  assert.deepEqual(runtimes.browser.calls[0].args.arguments, { subject: "AKT1,INSR" });
  assert.equal(res.toolMessages[0].ref, "R5");
});

test("the calls of a step share the text the model reads: each runtime is told its share, and the page holds to it", async () => {
  assert.equal(resultShare(1), RESULT_CHARS);
  assert.equal(resultShare(3), RESULT_CHARS);
  assert.equal(resultShare(8), STEP_RESULT_CHARS / 8);
  assert.equal(resultShare(40), MIN_RESULT_CHARS, "never under the least a result needs");
  assert.equal(resultShare(1, TURN_RESULT_CHARS), LATE_RESULT_CHARS, "once the turn has read its fill");
  const seen = [];
  const big = (tool, args, ctx) => {
    seen.push(ctx.text_limit);
    return envelopeFor(tool, "browser", { text: "x".repeat(20000), result: { rows: [1, 2, 3] } });
  };
  const eight = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, name: "tcm_herb", args: { name: `h${i}` } }));
  const llm = scriptedLLM([openaiStep({ calls: eight }), openaiStep({ calls: [{ id: "one", name: "tcm_herb", args: { name: "solo" } }] }), openaiStep({ text: "完成。" })]);
  const { router } = makeRouter({ answer: big });
  await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {} });
  assert.deepEqual(seen, [...Array(8).fill(6000), RESULT_CHARS]);
  const tools = llm.calls[2].messages.filter((m) => m.role === "tool").map((m) => m.content);
  for (const text of tools.slice(0, 8)) {
    assert.ok(text.length <= 6000 + 120, `a shared result stays near its share (${text.length})`);
    assert.match(text, /cut to this turn's text budget; \d+ characters in full; the data is whole behind \{"\$ref": "R\d"\}/);
  }
  assert.ok(tools[8].length > 15000 && tools[8].length <= RESULT_CHARS + 120, "a call made alone has the whole of it");
});

test("the reference line goes under a result's own first line, which stays first; a failure has none", async () => {
  const real = (tool, args) => (args.name === "missing"
    ? envelopeFor(tool, "browser", { ok: false, status: "failed", text: "tcm_herb → native.tcm_herb: failed\nError (not_found): no record", result: null, error: { type: "not_found", message: "no record", hint: "" } })
    : envelopeFor(tool, "browser", { text: "tcm_herb → native.tcm_herb: succeeded\nSummary: 葛根\nResult: {\"herb\":{\"name\":\"葛根\"}}", result: { herb: { name: "葛根" } } }));
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "a", name: "tcm_herb", args: { name: "葛根" } }, { id: "b", name: "tcm_herb", args: { name: "missing" } }] }),
    openaiStep({ text: "完成。" }),
  ]);
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router: makeRouter({ answer: real }).router, catalog, settings: {}, llm: { openai: llm }, onEvent: () => {} });
  const [ok, failed] = llm.calls[1].messages.filter((m) => m.role === "tool").map((m) => m.content);
  assert.deepEqual(ok.split("\n").slice(0, 3), ["tcm_herb → native.tcm_herb: succeeded", "Ref: R1", "Summary: 葛根"]);
  assert.ok(failed.startsWith("tcm_herb → native.tcm_herb: failed\n") && !/Ref: R/.test(failed));
  assert.deepEqual(res.toolMessages.map((m) => m.ref), ["R1", undefined]);
});

test("JSON-encoded call_tool arguments resolve references before dispatch and keep the original wire text", async () => {
  const args = (ref) => ({ tool: "native.reverse_complement", arguments: JSON.stringify({ subject: { $ref: ref, path: "items" } }) });
  const llm = scriptedLLM([
    openaiStep({ calls: [{ id: "a", name: "call_tool", args: args("R1") }, { id: "b", name: "call_tool", args: args("R9") }] }),
    openaiStep({ text: "done" }),
  ]);
  const { router, runtimes } = makeRouter({ answer: dataAnswer });
  const res = await runTurn({ provider: deepseek, system: "", history: [user("x")], router, catalog, llm: { openai: llm },
    priorResults: [["R1", { items: ["A", "B"] }]] });
  assert.equal(runtimes.browser.calls.length, 1);
  assert.deepEqual(runtimes.browser.calls[0].args.arguments, { subject: ["A", "B"] });
  assert.deepEqual(res.toolMessages[0].args, args("R1"));
  assert.deepEqual(res.toolMessages[0].refs, [{ ref: "R1", path: "items", items: 2 }]);
  assert.equal(res.toolMessages[1].envelope.error.type, "bad_arguments");
});
