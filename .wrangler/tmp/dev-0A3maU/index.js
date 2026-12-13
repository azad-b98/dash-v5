var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/index.js
var DEFAULT_ADMIN_PASS = "fmv";
var TOKEN_TTL_MS = 1e3 * 60 * 60 * 24;
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}
__name(jsonResponse, "jsonResponse");
async function signToken(payloadB64, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payloadB64));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return `${payloadB64}.${sigB64}`;
}
__name(signToken, "signToken");
async function verifyToken(token, secret) {
  if (!token || !token.includes(".")) return false;
  const [payloadB64, sigB64] = token.split(".");
  const expected = await signToken(payloadB64, secret);
  if (expected !== `${payloadB64}.${sigB64}`) return false;
  try {
    const parsed = JSON.parse(atob(payloadB64));
    return parsed.role === "admin" && Date.now() < parsed.exp;
  } catch {
    return false;
  }
}
__name(verifyToken, "verifyToken");
async function isAuthorized(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const token = auth.slice(7).trim();
  const secret = env.ADMIN_TOKEN_SECRET || "change-this-secret-in-production";
  return verifyToken(token, secret);
}
__name(isAuthorized, "isAuthorized");
async function getBootstrapData(db) {
  const { results: siteRows } = await db.prepare("SELECT * FROM sites ORDER BY sort_order ASC, created_at ASC").all();
  const { results: issueRows } = await db.prepare("SELECT * FROM issues ORDER BY created_at ASC").all();
  const issuesBySite = /* @__PURE__ */ new Map();
  for (const row of issueRows || []) {
    const list = issuesBySite.get(row.site_id) || [];
    list.push({
      id: row.id,
      title: row.title,
      action: row.action,
      severity: row.severity,
      dueDate: row.due_date,
      resolved: Boolean(row.resolved)
    });
    issuesBySite.set(row.site_id, list);
  }
  const sites = (siteRows || []).map((s) => ({
    id: s.id,
    name: s.name,
    pic: s.pic,
    subtitle: s.pic,
    status: s.status,
    progress: Number(s.progress) || 0,
    issues: (issuesBySite.get(s.id) || []).map((issue) => ({
      ...issue,
      issue: issue.title,
      date: issue.dueDate,
      dot: issue.severity === "critical" ? "red" : issue.resolved ? "green" : "amber",
      status: issue.resolved ? "resolved" : "pending"
    }))
  }));
  return { sites };
}
__name(getBootstrapData, "getBootstrapData");
var src_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    if (!path.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    try {
      if (path === "/api/auth/login" && method === "POST") {
        const body = await request.json().catch(() => ({}));
        const expectedPass = env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASS;
        if (body.password !== expectedPass) {
          return jsonResponse({ error: "Invalid admin password" }, 401);
        }
        const secret = env.ADMIN_TOKEN_SECRET || "change-this-secret-in-production";
        const payloadB64 = btoa(
          JSON.stringify({ role: "admin", exp: Date.now() + TOKEN_TTL_MS })
        );
        const token = await signToken(payloadB64, secret);
        return jsonResponse({ token });
      }
      if (path === "/api/bootstrap" && method === "GET") {
        const data = await getBootstrapData(env.DB);
        return jsonResponse(data);
      }
      const authed = await isAuthorized(request, env);
      if (!authed) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      if (path === "/api/sites" && method === "POST") {
        const b = await request.json();
        const id = b.id || `site-${crypto.randomUUID()}`;
        const name = String(b.name || "").trim();
        const pic = String(b.pic || b.subtitle || b.location || b.zone || "").trim();
        const status = ["on_track", "attention", "critical"].includes(b.status) ? b.status : "on_track";
        const progress = Math.max(0, Math.min(100, Number(b.progress) || 0));
        if (!name || !pic) {
          return jsonResponse({ error: "Site name and PIC are required" }, 400);
        }
        await env.DB.prepare(
          `INSERT INTO sites (id, name, pic, status, progress, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, name, pic, status, progress, Date.now(), (/* @__PURE__ */ new Date()).toISOString()).run();
        return jsonResponse({ id, name, pic, status, progress, issues: [] }, 201);
      }
      const siteMatch = path.match(/^\/api\/sites\/([^/]+)$/);
      if (siteMatch) {
        const siteId = decodeURIComponent(siteMatch[1]);
        if (method === "PATCH" || method === "PUT") {
          const b = await request.json();
          const current = await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(siteId).first();
          if (!current) return jsonResponse({ error: "Site not found" }, 404);
          const name = b.name !== void 0 ? String(b.name).trim() : current.name;
          const pic = b.pic !== void 0 ? String(b.pic).trim() : b.subtitle !== void 0 ? String(b.subtitle).trim() : b.location !== void 0 ? String(b.location).trim() : b.zone !== void 0 ? String(b.zone).trim() : current.pic;
          const status = b.status && ["on_track", "attention", "critical"].includes(b.status) ? b.status : current.status;
          const progress = b.progress !== void 0 ? Math.max(0, Math.min(100, Number(b.progress) || 0)) : current.progress;
          await env.DB.prepare(
            "UPDATE sites SET name = ?, pic = ?, status = ?, progress = ? WHERE id = ?"
          ).bind(name, pic, status, progress, siteId).run();
          return jsonResponse({ ok: true });
        }
        if (method === "DELETE") {
          await env.DB.prepare("DELETE FROM issues WHERE site_id = ?").bind(siteId).run();
          await env.DB.prepare("DELETE FROM sites WHERE id = ?").bind(siteId).run();
          return jsonResponse({ ok: true });
        }
      }
      const siteIssuesMatch = path.match(/^\/api\/sites\/([^/]+)\/issues$/);
      if (siteIssuesMatch && method === "POST") {
        const siteId = decodeURIComponent(siteIssuesMatch[1]);
        const b = await request.json();
        const id = b.id || `iss-${crypto.randomUUID()}`;
        const title = String(b.title || "").trim();
        const action = String(b.action || "").trim();
        const severity = ["critical", "attention", "normal"].includes(b.severity) ? b.severity : "normal";
        const dueDate = String(b.dueDate || b.due_date || "").trim();
        const resolved = b.resolved ? 1 : 0;
        if (!title || !action) {
          return jsonResponse({ error: "Issue and action are required" }, 400);
        }
        await env.DB.prepare(
          `INSERT INTO issues (id, site_id, title, action, severity, due_date, resolved, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id,
          siteId,
          title,
          action,
          severity,
          dueDate,
          resolved,
          (/* @__PURE__ */ new Date()).toISOString()
        ).run();
        return jsonResponse(
          { id, siteId, title, action, severity, dueDate, resolved: Boolean(resolved) },
          201
        );
      }
      const issueMatch = path.match(/^\/api\/issues\/([^/]+)$/);
      if (issueMatch) {
        const issueId = decodeURIComponent(issueMatch[1]);
        if (method === "PATCH" || method === "PUT") {
          const b = await request.json();
          const current = await env.DB.prepare("SELECT * FROM issues WHERE id = ?").bind(issueId).first();
          if (!current) return jsonResponse({ error: "Issue not found" }, 404);
          const title = b.title !== void 0 ? String(b.title).trim() : b.issue !== void 0 ? String(b.issue).trim() : current.title;
          const action = b.action !== void 0 ? String(b.action).trim() : current.action;
          const severity = b.severity && ["critical", "attention", "normal"].includes(b.severity) ? b.severity : b.dot === "red" ? "critical" : b.dot === "green" ? "normal" : b.dot ? "attention" : current.severity;
          const dueDate = b.dueDate !== void 0 ? String(b.dueDate).trim() : b.due_date !== void 0 ? String(b.due_date).trim() : b.date !== void 0 ? String(b.date).trim() : current.due_date;
          const resolved = b.resolved !== void 0 ? b.resolved ? 1 : 0 : b.status !== void 0 ? ["resolved", "done"].includes(String(b.status).toLowerCase()) ? 1 : 0 : current.resolved;
          await env.DB.prepare(
            `UPDATE issues
             SET title = ?, action = ?, severity = ?, due_date = ?, resolved = ?
             WHERE id = ?`
          ).bind(title, action, severity, dueDate, resolved, issueId).run();
          return jsonResponse({ ok: true });
        }
        if (method === "DELETE") {
          await env.DB.prepare("DELETE FROM issues WHERE id = ?").bind(issueId).run();
          return jsonResponse({ ok: true });
        }
      }
      return jsonResponse({ error: "Not found" }, 404);
    } catch (err) {
      return jsonResponse({ error: err.message || "Server error" }, 500);
    }
  }
};

// ../../../Users/User/AppData/Local/npm-cache/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../../../Users/User/AppData/Local/npm-cache/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-HAO7le/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = src_default;

// ../../../Users/User/AppData/Local/npm-cache/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-HAO7le/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=index.js.map
