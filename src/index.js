import { USERS } from "./users.js";

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const PUBLIC_USER_ID = "public";

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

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

async function getAuthenticatedUser(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  if (!token || !token.includes(".")) return null;

  const [payloadB64, sigB64] = token.split(".");
  const secret = env.ADMIN_TOKEN_SECRET || "change-this-secret-in-production";
  const expected = await signToken(payloadB64, secret);
  if (expected !== `${payloadB64}.${sigB64}`) return null;

  try {
    const parsed = JSON.parse(atob(payloadB64));
    if (!parsed.userId || Date.now() >= parsed.exp) return null;
    const validUser = USERS.find((u) => u.id === parsed.userId);
    if (!validUser) return null;
    return {
      userId: validUser.id,
      username: validUser.username,
      displayName: validUser.displayName || validUser.username,
    };
  } catch {
    return null;
  }
}

/**
 * Clones the default 'public' sites and issues into a user's private workspace
 * the first time they log in (if they have 0 sites).
 */
async function ensureUserSeeded(db, userId) {
  if (!userId || userId === PUBLIC_USER_ID) return;

  const existing = await db
    .prepare("SELECT COUNT(*) as cnt FROM sites WHERE user_id = ?")
    .bind(userId)
    .first();

  if ((existing?.cnt || 0) > 0) return;

  const { results: templateSites } = await db
    .prepare("SELECT * FROM sites WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC")
    .bind(PUBLIC_USER_ID)
    .all();

  if (!templateSites || templateSites.length === 0) return;

  const { results: templateIssues } = await db
    .prepare(
      `SELECT i.* FROM issues i
       INNER JOIN sites s ON i.site_id = s.id
       WHERE s.user_id = ?
       ORDER BY i.created_at ASC`
    )
    .bind(PUBLIC_USER_ID)
    .all();

  const issuesByOldSite = new Map();
  for (const iss of templateIssues || []) {
    const list = issuesByOldSite.get(iss.site_id) || [];
    list.push(iss);
    issuesByOldSite.set(iss.site_id, list);
  }

  const statements = [];
  for (const site of templateSites) {
    const newSiteId = `site-${userId}-${crypto.randomUUID()}`;
    statements.push(
      db
        .prepare(
          `INSERT INTO sites (id, user_id, name, pic, status, progress, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          newSiteId,
          userId,
          site.name,
          site.pic,
          site.status,
          site.progress,
          site.sort_order,
          site.created_at
        )
    );

    const siteIssues = issuesByOldSite.get(site.id) || [];
    for (const iss of siteIssues) {
      const newIssueId = `iss-${userId}-${crypto.randomUUID()}`;
      statements.push(
        db
          .prepare(
            `INSERT INTO issues (id, site_id, title, action, severity, due_date, resolved, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            newIssueId,
            newSiteId,
            iss.title,
            iss.action,
            iss.severity,
            iss.due_date,
            iss.resolved,
            iss.created_at
          )
      );
    }
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }
}

async function getBootstrapData(db, userId) {
  const targetUserId = userId || PUBLIC_USER_ID;

  const { results: siteRows } = await db
    .prepare("SELECT * FROM sites WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC")
    .bind(targetUserId)
    .all();

  const { results: issueRows } = await db
    .prepare(
      `SELECT i.* FROM issues i
       INNER JOIN sites s ON i.site_id = s.id
       WHERE s.user_id = ?
       ORDER BY i.created_at ASC`
    )
    .bind(targetUserId)
    .all();

  const issuesBySite = new Map();
  for (const row of issueRows || []) {
    const list = issuesBySite.get(row.site_id) || [];
    list.push({
      id: row.id,
      title: row.title,
      action: row.action,
      severity: row.severity,
      dueDate: row.due_date,
      resolved: Boolean(row.resolved),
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
      status: issue.resolved ? "resolved" : "pending",
    })),
  }));

  return { sites };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (!path.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    try {
      // Login endpoint (Username + Password from users.js)
      if (path === "/api/auth/login" && method === "POST") {
        const body = await request.json().catch(() => ({}));
        const usernameInput = String(body.username || "").trim().toLowerCase();
        const passwordInput = String(body.password || "");

        const matchedUser = USERS.find(
          (u) => u.username.toLowerCase() === usernameInput && u.password === passwordInput
        );

        if (!matchedUser) {
          return jsonResponse({ error: "Invalid username or password" }, 401);
        }

        // Seed default sites & issues on first login if empty
        await ensureUserSeeded(env.DB, matchedUser.id);

        const secret = env.ADMIN_TOKEN_SECRET || "change-this-secret-in-production";
        const payloadB64 = btoa(
          JSON.stringify({
            userId: matchedUser.id,
            username: matchedUser.username,
            exp: Date.now() + TOKEN_TTL_MS,
          })
        );
        const token = await signToken(payloadB64, secret);

        return jsonResponse({
          token,
          user: {
            id: matchedUser.id,
            username: matchedUser.username,
            displayName: matchedUser.displayName || matchedUser.username,
          },
        });
      }

      // Bootstrap data: returns private user data if logged in, or 'public' read-only data if visitor
      if (path === "/api/bootstrap" && method === "GET") {
        const authUser = await getAuthenticatedUser(request, env);
        if (authUser) {
          await ensureUserSeeded(env.DB, authUser.userId);
          const data = await getBootstrapData(env.DB, authUser.userId);
          return jsonResponse({ ...data, user: authUser });
        }
        const data = await getBootstrapData(env.DB, PUBLIC_USER_ID);
        return jsonResponse({ ...data, user: null });
      }

      // All write/mutation routes require an authenticated user
      const authUser = await getAuthenticatedUser(request, env);
      if (!authUser) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }

      // Create site (scoped to authUser.userId)
      if (path === "/api/sites" && method === "POST") {
        const b = await request.json();
        const id = b.id || `site-${authUser.userId}-${crypto.randomUUID()}`;
        const name = String(b.name || "").trim();
        const pic = String(b.pic || b.subtitle || b.location || b.zone || "").trim();
        const status = ["on_track", "attention", "critical"].includes(b.status)
          ? b.status
          : "on_track";
        const progress = Math.max(0, Math.min(100, Number(b.progress) || 0));

        if (!name || !pic) {
          return jsonResponse({ error: "Site name and PIC are required" }, 400);
        }

        await env.DB.prepare(
          `INSERT INTO sites (id, user_id, name, pic, status, progress, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            id,
            authUser.userId,
            name,
            pic,
            status,
            progress,
            Date.now(),
            new Date().toISOString()
          )
          .run();

        return jsonResponse({ id, name, pic, status, progress, issues: [] }, 201);
      }

      // Update or delete site (verified against authUser.userId)
      const siteMatch = path.match(/^\/api\/sites\/([^/]+)$/);
      if (siteMatch) {
        const siteId = decodeURIComponent(siteMatch[1]);
        const current = await env.DB.prepare(
          "SELECT * FROM sites WHERE id = ? AND user_id = ?"
        )
          .bind(siteId, authUser.userId)
          .first();

        if (!current) return jsonResponse({ error: "Site not found" }, 404);

        if (method === "PATCH" || method === "PUT") {
          const b = await request.json();
          const name = b.name !== undefined ? String(b.name).trim() : current.name;
          const pic =
            b.pic !== undefined
              ? String(b.pic).trim()
              : b.subtitle !== undefined
              ? String(b.subtitle).trim()
              : b.location !== undefined
              ? String(b.location).trim()
              : b.zone !== undefined
              ? String(b.zone).trim()
              : current.pic;
          const status =
            b.status && ["on_track", "attention", "critical"].includes(b.status)
              ? b.status
              : current.status;
          const progress =
            b.progress !== undefined
              ? Math.max(0, Math.min(100, Number(b.progress) || 0))
              : current.progress;

          await env.DB.prepare(
            "UPDATE sites SET name = ?, pic = ?, status = ?, progress = ? WHERE id = ? AND user_id = ?"
          )
            .bind(name, pic, status, progress, siteId, authUser.userId)
            .run();

          return jsonResponse({ ok: true });
        }

        if (method === "DELETE") {
          await env.DB.prepare("DELETE FROM issues WHERE site_id = ?").bind(siteId).run();
          await env.DB.prepare("DELETE FROM sites WHERE id = ? AND user_id = ?")
            .bind(siteId, authUser.userId)
            .run();
          return jsonResponse({ ok: true });
        }
      }

      // Create issue under a site (verified against authUser.userId)
      const siteIssuesMatch = path.match(/^\/api\/sites\/([^/]+)\/issues$/);
      if (siteIssuesMatch && method === "POST") {
        const siteId = decodeURIComponent(siteIssuesMatch[1]);
        const siteOwner = await env.DB.prepare(
          "SELECT id FROM sites WHERE id = ? AND user_id = ?"
        )
          .bind(siteId, authUser.userId)
          .first();

        if (!siteOwner) return jsonResponse({ error: "Site not found" }, 404);

        const b = await request.json();
        const id = b.id || `iss-${authUser.userId}-${crypto.randomUUID()}`;
        const title = String(b.title || "").trim();
        const action = String(b.action || "").trim();
        const severity = ["critical", "attention", "normal"].includes(b.severity)
          ? b.severity
          : "normal";
        const dueDate = String(b.dueDate || b.due_date || "").trim();
        const resolved = b.resolved ? 1 : 0;

        if (!title || !action) {
          return jsonResponse({ error: "Issue and action are required" }, 400);
        }

        await env.DB.prepare(
          `INSERT INTO issues (id, site_id, title, action, severity, due_date, resolved, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            id,
            siteId,
            title,
            action,
            severity,
            dueDate,
            resolved,
            new Date().toISOString()
          )
          .run();

        return jsonResponse(
          { id, siteId, title, action, severity, dueDate, resolved: Boolean(resolved) },
          201
        );
      }

      // Update or delete issue (verified against authUser.userId via sites join)
      const issueMatch = path.match(/^\/api\/issues\/([^/]+)$/);
      if (issueMatch) {
        const issueId = decodeURIComponent(issueMatch[1]);
        const current = await env.DB.prepare(
          `SELECT i.* FROM issues i
           INNER JOIN sites s ON i.site_id = s.id
           WHERE i.id = ? AND s.user_id = ?`
        )
          .bind(issueId, authUser.userId)
          .first();

        if (!current) return jsonResponse({ error: "Issue not found" }, 404);

        if (method === "PATCH" || method === "PUT") {
          const b = await request.json();
          const title =
            b.title !== undefined
              ? String(b.title).trim()
              : b.issue !== undefined
              ? String(b.issue).trim()
              : current.title;
          const action = b.action !== undefined ? String(b.action).trim() : current.action;
          const severity =
            b.severity && ["critical", "attention", "normal"].includes(b.severity)
              ? b.severity
              : b.dot === "red"
              ? "critical"
              : b.dot === "green"
              ? "normal"
              : b.dot
              ? "attention"
              : current.severity;
          const dueDate =
            b.dueDate !== undefined
              ? String(b.dueDate).trim()
              : b.due_date !== undefined
              ? String(b.due_date).trim()
              : b.date !== undefined
              ? String(b.date).trim()
              : current.due_date;
          const resolved =
            b.resolved !== undefined
              ? (b.resolved ? 1 : 0)
              : b.status !== undefined
              ? ["resolved", "done"].includes(String(b.status).toLowerCase())
                ? 1
                : 0
              : current.resolved;

          await env.DB.prepare(
            `UPDATE issues
             SET title = ?, action = ?, severity = ?, due_date = ?, resolved = ?
             WHERE id = ?`
          )
            .bind(title, action, severity, dueDate, resolved, issueId)
            .run();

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
  },
};