// The local runner client (CONTRACTS §4): `tcmstudio serve` on 127.0.0.1, the user's own CPU or GPU. Every /api/*
// call but /api/health carries the pairing token (X-TCM-Token, or ?token= for EventSource and file links).
//
// An https page that calls 127.0.0.1 makes Chrome (142+) ask for the Local Network Access permission ("apps on this
// device"). The first, user-initiated connect waits for that answer (start({interactive:true})); background probes
// time out quickly and never run before the user has paired once. Failures are described in words the user can act
// on: the runner is not running, the browser blocked local access, the page origin is not allowed, the token.
//
// Following jobs. The runner speaks HTTP/1.1, and a browser opens at most six connections to one host, across all its
// tabs. A job's event stream holds one of them for as long as the job runs, so one stream per job card would starve
// every other request (tool calls, cancel, the status probe) once six jobs were open. Here every followed job is
// followed by one shared poll of GET /api/jobs/{id}, one job at a time, which reports its state changes and its end;
// at most `maxJobStreams` running jobs (one by default) also hold an event stream, for their live log.

import { Emitter } from "../core/events.js";
import { t } from "../core/i18n.js";
import { baseReceipt } from "../core/receipt.js";
import { canonicalJson, fetchWithTimeout, fromBase64Url, isLoopbackUrl, sha256Hex, trimSlash } from "../core/util.js";

export const DEFAULT_RUNNER_URL = "http://127.0.0.1:8765";
const DEFAULT_ORIGINS = ["https://science.impf.ai"];
const FINISHED = new Set(["succeeded", "failed", "cancelled"]);

export class RunnerError extends Error {
  constructor(message, { code = "error", status = 0, type = "" } = {}) {
    super(message);
    this.name = "RunnerError";
    this.code = code;
    this.status = status;
    this.type = type;
  }
}

export class RunnerRuntime {
  /**
   * opts: {url, token, fetch, EventSource, XMLHttpRequest, probeTimeoutMs, interactiveTimeoutMs, callTimeoutMs,
   * maxJobStreams (job event streams held at once, default 1), jobPollMs (default 2500), permissions
   * (navigator.permissions), location}.
   */
  constructor(opts = {}) {
    this.kind = "runner";
    this.url = trimSlash(opts.url || DEFAULT_RUNNER_URL);
    this.token = opts.token || "";
    this.status = "idle";
    this.error = null;
    this._info = null;
    this._fetch = opts.fetch || ((...a) => globalThis.fetch(...a));
    this._EventSource = opts.EventSource || globalThis.EventSource;
    this._XHR = opts.XMLHttpRequest || globalThis.XMLHttpRequest;
    this._permissions = opts.permissions ?? globalThis.navigator?.permissions;
    this._location = opts.location ?? globalThis.location;
    this.probeTimeoutMs = opts.probeTimeoutMs ?? 3000;
    this.interactiveTimeoutMs = opts.interactiveTimeoutMs ?? 60000;
    this.callTimeoutMs = opts.callTimeoutMs ?? 0;
    this.maxJobStreams = Math.max(0, opts.maxJobStreams ?? 1);
    this.jobPollMs = opts.jobPollMs ?? 2500;
    this.jobPollTimeoutMs = opts.jobPollTimeoutMs ?? 10000;
    this._bus = new Emitter();
    this._streams = new Set();
    this._followers = new Set();
    this._pollTimer = null;
    this._polling = false;
    const self = this;

    this.jobs = {
      submit: ({ kind, params = {}, project_id, submission_id } = {}) =>
        self.#json("/api/jobs", { method: "POST", body: { kind, params, ...(project_id ? { project_id } : {}), ...(submission_id ? { submission_id } : {}) } }),
      get: (id) => self.#json(`/api/jobs/${encodeURIComponent(id)}`),
      list: ({ project_id, state } = {}) => {
        const q = new URLSearchParams();
        if (project_id) q.set("project_id", project_id);
        if (state) q.set("state", state);
        const qs = q.toString();
        return self.#json(`/api/jobs${qs ? `?${qs}` : ""}`);
      },
      cancel: (id) => self.#json(`/api/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }),
      files: (id) => self.#json(`/api/jobs/${encodeURIComponent(id)}/files`),
      /**
       * Follow a job's events (state|log|progress|stages|artefact|done|error); onEvent({type, data}). Returns close(). The
       * shared poll reports state (the job, when it changed) and done (the finished job); log lines come only to a
       * job that holds one of the few event streams.
       */
      events: (id, onEvent) => self.#events(id, onEvent),
    };

    this.settings = {
      get: () => self.#json("/api/settings"),
      put: (s) => self.#json("/api/settings", { method: "PUT", body: s }),
    };

    /**
     * The runner's registered datasets and their acquisitions (CONTRACTS §4 /api/datasets). An acquisition names a
     * registered dataset key and nothing else: the runner downloads the reviewed files into its own data directory as
     * a tcmdb.fetch job (never through the page or the bounded /api/sources gateway), and no field confirms a file
     * above the size gate. cancel is DELETE (409 once the acquisition has finished).
     */
    const ds = (key) => `/api/datasets/${encodeURIComponent(key)}`;
    const acq = (id) => `/api/datasets/acquisitions/${encodeURIComponent(id)}`;
    this.datasets = {
      list: () => self.#json("/api/datasets"),
      manifest: (key) => self.#json(`${ds(key)}/manifest`),
      readiness: (key) => self.#json(`${ds(key)}/readiness`),
      acquire: ({ dataset, include_optional, project_id, submission_id } = {}) =>
        self.#json("/api/datasets/acquisitions", { method: "POST", body: { dataset, ...(include_optional ? { include_optional: true } : {}), ...(project_id ? { project_id } : {}), ...(submission_id ? { submission_id } : {}) } }),
      acquisitions: ({ project_id, state } = {}) => {
        const q = new URLSearchParams();
        if (project_id) q.set("project_id", project_id);
        if (state) q.set("state", state);
        const qs = q.toString();
        return self.#json(`/api/datasets/acquisitions${qs ? `?${qs}` : ""}`);
      },
      get: (id) => self.#json(acq(id)),
      cancel: (id) => self.#json(acq(id), { method: "DELETE" }),
    };
  }

  get label() {
    let host = this.url;
    try { host = new URL(this.url).host; } catch { /* keep the raw url */ }
    // a runner on another machine is never called the local one
    return `${t(isLoopbackUrl(this.url) ? "core.runner.label" : "core.runner.label_remote")} @${host}`;
  }

  onStatus(fn) {
    return this._bus.on("status", fn);
  }

  #set(status, extra = {}) {
    this.status = status;
    this.error = extra.error || (["ready", "connecting", "idle"].includes(status) ? null : this.error);
    this._bus.emit("status", { status, error: this.error, info: this._info, message: extra.message || this.error?.message || "" });
  }

  /** Set the runner's address and token (from a pairing link or the compute panel). */
  pair(url, token) {
    const u = trimSlash(url || this.url);
    if (!/^https?:\/\//i.test(u)) throw new RunnerError(t("core.runner.not_running", { url: u }), { code: "bad_url" });
    this.url = u;
    this.token = String(token || "");
    this._info = null;
    this.error = null;
    this.#set("idle");
    return this;
  }

  /**
   * Connect: GET /api/health (no token), then /api/info with it. `interactive` (a button press) waits long enough for
   * the browser's permission prompt; a background probe gives up after a few seconds. Resolves with the info.
   */
  async start({ interactive = false } = {}) {
    this.#set("connecting");
    const timeout = interactive ? this.interactiveTimeoutMs : this.probeTimeoutMs;
    let health;
    try {
      const r = await fetchWithTimeout(this._fetch, `${this.url}/api/health`, { headers: { Accept: "application/json" } }, timeout);
      health = await r.json().catch(() => ({}));
      if (!r.ok || health.name !== "tcmstudio") {
        throw new RunnerError(t(runnerKey("core.runner.not_running", this.url), { url: this.url }), { code: "not_runner", status: r.status });
      }
    } catch (err) {
      const e = err instanceof RunnerError ? err : await this.describe(err);
      this.#set(e.code === "lna_denied" || e.code === "mixed_content" || e.code === "cors" ? "error" : "offline", { error: e });
      throw e;
    }
    if (health.token_required && !this.token) {
      const e = new RunnerError(t("core.runner.token"), { code: "token", status: 401 });
      this.#set("error", { error: e });
      throw e;
    }
    try {
      this._info = await this.#json("/api/info", { timeout, keepStatus: true });
    } catch (err) {
      this.#set(err.code === "token" ? "error" : "offline", { error: err });
      throw err;
    }
    this.#set("ready");
    return this._info;
  }

  stop() {
    for (const close of [...this._streams]) close();
    this._streams.clear();
    if (this._pollTimer) { clearTimeout(this._pollTimer); this._pollTimer = null; }
    this.#set("idle");
  }

  async info() {
    if (!this._info) this._info = await this.#json("/api/info");
    return this._info;
  }

  catalog() { return this.#json("/api/catalog"); }
  device() { return this.#json("/api/devices"); }
  kinds() { return this.#json("/api/kinds"); }
  uploads() { return this.#json("/api/uploads"); }
  localModels() { return this.#json("/api/llm/local"); }

  /**
   * POST /api/call → the envelope. Never throws: a runner that cannot be reached or answers with an error gives a
   * failed envelope (error.type "unavailable" or "runtime_error") with the reason, made here (receipt.where "runner",
   * the runtime it stands for; decided_by "runner-client"). Its outcome is not_executed only when the call provably
   * never reached the dispatcher: the browser would not send it (mixed content, the local-network permission, an
   * origin the runner does not allow) or the runner turned it away with a 4xx before calling anything (token, origin,
   * size, a malformed body). A timeout or a dropped connection can come after the runner took the call, and a 5xx
   * after it began: whether it ran is not known, so those are failed, and not called "not run".
   */
  async call(tool, args = {}, ctx = {}) {
    const context = {};
    if (ctx.project_id ?? ctx.projectId) context.project_id = ctx.project_id ?? ctx.projectId;
    if (ctx.conversation_id ?? ctx.conversationId) context.conversation_id = ctx.conversation_id ?? ctx.conversationId;
    if (ctx.approvals?.length) context.approvals = ctx.approvals;
    if (Number.isInteger(ctx.text_limit)) context.text_limit = ctx.text_limit;
    const started = Date.now();
    try {
      const env = await this.#json("/api/call", { method: "POST", body: { tool, arguments: args, context }, signal: ctx.signal, timeout: this.callTimeoutMs });
      if (env && typeof env === "object") {
        env.receipt = { where: "runner", ...(env.receipt || {}) };
        return env;
      }
      throw new RunnerError("the runner returned no envelope", { code: "bad_reply" });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      const unavailable = ["not_running", "lna_denied", "mixed_content", "cors", "timeout", "token"].includes(err.code);
      const local = isLoopbackUrl(this.url);
      const which = local ? "local" : "remote";
      const turnedAway = err.status >= 400 && err.status < 500;
      const notSent = ["mixed_content", "lna_denied", "cors"].includes(err.code);
      const text = notSent ? `Not run: the ${which} runner could not be reached (${err.message}).`
        : turnedAway ? `Not run: the ${which} runner refused the request before running it (${err.message}).`
          : unavailable ? `The call to the ${which} runner did not complete (${err.message}). Whether the runner started it is not known; there is no result.`
            : `The ${which} runner returned an error (${err.message}); there is no result.`;
      let input_sha256 = null;
      try { input_sha256 = await sha256Hex(canonicalJson(args || {})); } catch { input_sha256 = null; }
      let host = this.url;
      try { host = new URL(this.url).host; } catch { /* keep the raw url */ }
      return {
        ok: false, tool, via: tool, status: "failed", duration_ms: Date.now() - started,
        summary: err.message, text,
        result: null, citations: [],
        governance: { kind: "system", released: null, artifact: null, verdict: null, claims: [], evidence: [], refusals: [], labels: [], licences: [], limitations: [], outputs: [] },
        receipt: baseReceipt({
          where: "runner", runtime: "studio-runner-client", decided_by: "runner-client", input_sha256,
          started_at: new Date(started).toISOString().replace(/\.\d{3}Z$/, "Z"), outcome: notSent || turnedAway ? "not_executed" : "failed",
        }),
        job: null, approval: null,
        error: {
          type: unavailable ? "unavailable" : "runtime_error", message: err.message,
          hint: unavailable ? (local ? "connect the local runner" : `check that the remote runner at ${host} is running and reachable, then connect it again`) : "",
        },
      };
    }
  }

  /** A link to a job's output file (the token rides in the query: links and <a download> cannot set headers). */
  fileUrl(jobId, path) {
    const p = String(path || "").split("/").filter(Boolean).map(encodeURIComponent).join("/");
    const u = `${this.url}/api/jobs/${encodeURIComponent(jobId)}/files/${p}`;
    return this.token ? `${u}?token=${encodeURIComponent(this.token)}` : u;
  }

  /**
   * Upload a File or Blob (raw body, streamed by the browser) with progress: onProgress({loaded, total, fraction}).
   * The name goes in X-Filename, percent-encoded UTF-8 (HTTP headers cannot carry Chinese as is).
   */
  upload(file, { onProgress, signal, name, projectId } = {}) {
    const XHR = this._XHR;
    if (!XHR) return Promise.reject(new RunnerError("uploads need XMLHttpRequest", { code: "unsupported" }));
    return new Promise((resolve, reject) => {
      const xhr = new XHR();
      xhr.open("POST", `${this.url}/api/uploads`);
      xhr.setRequestHeader("X-Filename", encodeURIComponent(name || file.name || "upload.bin"));
      if (projectId) xhr.setRequestHeader("X-Project-Id", projectId);
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      if (this.token) xhr.setRequestHeader("X-TCM-Token", this.token);
      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = (e) => onProgress({ loaded: e.loaded, total: e.total || file.size || 0, fraction: e.total ? e.loaded / e.total : null });
      }
      xhr.onload = () => {
        let body = null;
        try { body = JSON.parse(xhr.responseText || "null"); } catch { body = null; }
        if (xhr.status >= 200 && xhr.status < 300 && body) { onProgress?.({ loaded: file.size || 0, total: file.size || 0, fraction: 1 }); resolve(body); }
        else reject(httpError(xhr.status, body, xhr.responseText, this.url));
      };
      xhr.onerror = () => reject(new RunnerError(t(runnerKey("core.runner.not_running", this.url), { url: this.url }), { code: "not_running" }));
      xhr.onabort = () => reject(abortError());
      if (signal) {
        if (signal.aborted) { reject(abortError()); return; }
        signal.addEventListener("abort", () => xhr.abort(), { once: true });
      }
      xhr.send(file);
    });
  }

  /** Turn a failed fetch into the reason the user can act on (async: it may ask the Permissions API). */
  async describe(err) {
    return describeConnectError(err, { url: this.url, location: this._location, permission: await lnaPermission(this._permissions) });
  }

  async #json(path, { method = "GET", body, signal, timeout = 0, keepStatus = false } = {}) {
    const headers = { Accept: "application/json" };
    if (this.token) headers["X-TCM-Token"] = this.token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let r;
    try {
      r = await fetchWithTimeout(this._fetch, `${this.url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal }, timeout);
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      const e = await this.describe(err);
      if (!keepStatus && this.status === "ready") this.#set("offline", { error: e });
      throw e;
    }
    const text = await r.text().catch(() => "");
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch { j = null; }
    if (!r.ok) {
      const e = httpError(r.status, j, text, this.url);
      if (e.code === "token" && !keepStatus) this.#set("error", { error: e });
      throw e;
    }
    return j;
  }

  #events(id, onEvent) {
    const f = { id: String(id), onEvent, es: null, sig: null, state: null, closed: false };
    f.close = () => {
      if (f.closed) return;
      f.closed = true;
      if (f.es) { try { f.es.close(); } catch { /* closed */ } f.es = null; }
      this._followers.delete(f);
      this._streams.delete(f.close);
      // a stream slot may have come free for a job the poll follows
      if (this.#waiting().length) this.#schedulePoll(true);
    };
    this._followers.add(f);
    this._streams.add(f.close);
    if (this._EventSource && this.#streamCount() < this.maxJobStreams) this.#stream(f);
    this.#schedulePoll(true);
    return f.close;
  }

  #deliver(f, type, data) {
    if (f.closed) return;
    try { f.onEvent({ type, data }); } catch (err) { (globalThis.reportError || console.error)(err); }
  }

  #streamCount() {
    let n = 0;
    for (const f of this._followers) if (f.es) n++;
    return n;
  }

  /** Followed jobs without a stream: the ones a freed stream can go to. */
  #waiting() {
    return [...this._followers].filter((f) => !f.closed && !f.es);
  }

  #open() {
    return [...this._followers].filter((f) => !f.closed);
  }

  /** Follow one job by its event stream (its live log). */
  #stream(f) {
    const ES = this._EventSource;
    const url = `${this.url}/api/jobs/${encodeURIComponent(f.id)}/events${this.token ? `?token=${encodeURIComponent(this.token)}` : ""}`;
    const es = new ES(url);
    f.es = es;
    const deliver = (type) => (e) => {
      if (f.es !== es) return;
      let data = null;
      try { data = JSON.parse(e.data); } catch { data = e.data ?? null; }
      this.#deliver(f, type, data);
      if (type === "done") f.close();
    };
    for (const type of ["state", "log", "progress", "stages", "artefact", "done"]) es.addEventListener(type, deliver(type));
    es.onmessage = deliver("message");
    es.onerror = () => {
      // EventSource reconnects by itself; tell the caller only when it gave up
      if (es.readyState === 2 && f.es === es && !f.closed) {
        this.#deliver(f, "error", { message: t(runnerKey("core.runner.not_running", this.url), { url: this.url }) });
        f.close();
      }
    };
  }

  #schedulePoll(soon = false) {
    if (this._pollTimer || this._polling || !this.#open().length) return;
    this._pollTimer = setTimeout(() => {
      this._pollTimer = null;
      this.#poll();
    }, soon ? 0 : this.jobPollMs);
  }

  /**
   * One round of the shared poll: every followed job, one request at a time. A job on a stream is polled too, so its
   * card follows its state even when a proxy (or the runner) holds the stream's events back.
   */
  async #poll() {
    this._polling = true;
    try {
      for (const f of this.#open()) {
        if (f.closed) continue;
        let job;
        try {
          job = await this.#json(`/api/jobs/${encodeURIComponent(f.id)}`, { timeout: this.jobPollTimeoutMs, keepStatus: true });
        } catch (err) {
          if (err?.status === 404) { this.#deliver(f, "error", { message: err.message }); f.close(); }
          continue; // not reachable now: the next round tries again, as an event stream would reconnect
        }
        if (f.closed || !job || typeof job !== "object") continue;
        f.state = job.state || f.state;
        if (FINISHED.has(job.state)) {
          this.#deliver(f, "done", job);
          f.close();
          continue;
        }
        const sig = JSON.stringify(job);
        if (sig !== f.sig) {
          f.sig = sig;
          this.#deliver(f, "state", job);
        }
      }
      // a free stream slot goes to a running job, whose log is worth following live
      if (this._EventSource) {
        for (const f of this.#waiting()) {
          if (this.#streamCount() >= this.maxJobStreams) break;
          if (f.state === "running") this.#stream(f);
        }
      }
    } finally {
      this._polling = false;
      this.#schedulePoll();
    }
  }
}

function abortError() {
  try { return new DOMException("aborted", "AbortError"); } catch { const e = new Error("aborted"); e.name = "AbortError"; return e; }
}

/** The string for a runner at this address: a runner on another machine has its own wording, never 本机 / local. */
function runnerKey(key, url) {
  return isLoopbackUrl(url) ? key : `${key}_remote`;
}

function httpError(status, body, text, url = DEFAULT_RUNNER_URL) {
  const e = body?.error;
  const message = (typeof e === "string" ? e : e?.message) || body?.message || String(text || "").slice(0, 300) || `HTTP ${status}`;
  const type = (typeof e === "object" && e?.type) || "";
  if (status === 401 || (status === 403 && /token/i.test(`${type} ${message}`))) {
    return new RunnerError(t("core.runner.token"), { code: "token", status, type });
  }
  if (status === 403) return new RunnerError(message, { code: "forbidden", status, type });
  return new RunnerError(t(runnerKey("core.runner.http", url), { status, message }), { code: "http", status, type });
}

// ------------------------------------------------------------------------------------------------- pairing

/**
 * Read '#pair=<base64url(JSON{url,token})>'. Only a loopback runner is accepted from a link: a link that pointed the
 * page at someone else's machine would send it your tool calls and model keys.
 */
export function parsePairFragment(hash) {
  const m = /(?:^#|[#&])pair=([A-Za-z0-9_\-=]+)/.exec(String(hash || ""));
  if (!m) return null;
  let obj;
  try { obj = JSON.parse(fromBase64Url(m[1])); } catch { return null; }
  if (!obj || typeof obj !== "object") return null;
  const url = trimSlash(obj.url || "");
  const token = typeof obj.token === "string" ? obj.token : "";
  if (!/^https?:\/\//i.test(url) || !isLoopbackUrl(url)) return null;
  return { url, token };
}

/** Take a pairing from the page URL and remove the fragment, so the token is not left in history or bookmarks. */
export function takePairing({ location = globalThis.location, history = globalThis.history } = {}) {
  if (!location?.hash || !location.hash.includes("pair=")) return null;
  const pairing = parsePairFragment(location.hash);
  try {
    const rest = location.hash.replace(/(^#|&)pair=[^&]*/, "").replace(/^#&/, "#");
    const clean = `${location.pathname || "/"}${location.search || ""}${rest && rest !== "#" ? rest : ""}`;
    history?.replaceState?.(history.state ?? null, "", clean);
  } catch { /* cannot rewrite the URL: the pairing still works */ }
  return pairing;
}

/** Chrome's Local Network Access permission for this site: "granted" | "denied" | "prompt" | "unknown". */
export async function lnaPermission(permissions = globalThis.navigator?.permissions) {
  if (!permissions?.query) return "unknown";
  for (const name of ["loopback-network", "local-network-access", "local-network"]) {
    try {
      const st = await permissions.query({ name });
      if (st?.state) return st.state;
    } catch { /* not a permission this browser knows */ }
  }
  return "unknown";
}

/**
 * Why a fetch to the runner failed, as {code, message}: mixed_content (an https page and an http address on another
 * machine), lna_denied (the browser's local-access permission is off), timeout, cors (this page's origin is not one
 * the runner allows by default), or not_running.
 */
export function describeConnectError(err, { url = DEFAULT_RUNNER_URL, location = globalThis.location, permission = "unknown" } = {}) {
  const pageProto = location?.protocol || "";
  const origin = location?.origin || "";
  let target;
  try { target = new URL(url); } catch { target = null; }
  if (pageProto === "https:" && target?.protocol === "http:" && !isLoopbackUrl(url)) {
    return new RunnerError(t("core.runner.mixed_content"), { code: "mixed_content" });
  }
  if (permission === "denied") return new RunnerError(t("core.runner.lna_denied"), { code: "lna_denied" });
  if (err?.name === "TimeoutError") return new RunnerError(t(runnerKey("core.runner.timeout", url), { url }), { code: "timeout" });
  const known = !origin || origin === "null" || DEFAULT_ORIGINS.includes(origin) || isLoopbackUrl(origin) || (target && origin === target.origin);
  if (!known) return new RunnerError(`${t(runnerKey("core.runner.not_running", url), { url })} ${t("core.runner.cors", { origin })}`, { code: "cors" });
  return new RunnerError(t(runnerKey("core.runner.not_running", url), { url }), { code: "not_running" });
}

/** The sentence to show before the first connect from an https page, which triggers the browser's prompt. */
export function lnaNotice(url = DEFAULT_RUNNER_URL, location = globalThis.location) {
  return location?.protocol === "https:" && isLoopbackUrl(url) ? t("core.runner.lna_prompt") : "";
}
