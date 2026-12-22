// Satellite Screenings — community events API
// GET    /api/events           → list of public events (email + manageKey stripped)
// POST   /api/events           → create one event (requires a manageKey)
// PATCH  /api/events?id=…      → edit your event (header x-manage-key must match)
// DELETE /api/events?id=…      → delete your event (header x-manage-key must match)
import { getStore } from "@netlify/blobs";

export const config = { path: "/api/events" };

const KINDS = new Set(["screening", "dialogue", "art"]);
const STORE_NAME = "satellite-events";
const KEY_RE = /^[A-Za-z0-9_-]{8,80}$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function str(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function queryId(url) {
  const m = /[?&]id=([^&]+)/.exec(url || "");
  return m ? decodeURIComponent(m[1]) : "";
}

function headerKey(req) {
  const h = req && req.headers;
  if (!h) return "";
  if (typeof h.get === "function") return h.get("x-manage-key") || "";
  return h["x-manage-key"] || "";
}

function cleanKey(value) {
  return typeof value === "string" && KEY_RE.test(value) ? value : "";
}

// Validate the editable fields. `base` is the stored event when editing, so a
// PATCH that omits lat/lng (the pin stays put) keeps the original coordinates.
function readEventFields(body, base) {
  if (!body || typeof body !== "object") return null;
  const kind = typeof body.kind === "string" ? body.kind : (base ? base.kind : "");
  if (!KINDS.has(kind)) return null;

  const title = str(body.title, 140);
  const host = str(body.host, 80);
  if (!title || !host) return null;

  const lat = body.lat === undefined && base ? base.lat : Number(body.lat);
  const lng = body.lng === undefined && base ? base.lng : Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;

  const date = str(body.date, 10);
  const link = str(body.link, 300);
  // Editing never sends the email field back, so a PATCH keeps the stored one.
  const email = body.email === undefined && base ? (base.email || "") : str(body.email, 160);

  return {
    kind,
    title,
    host,
    email,
    topics: Array.isArray(body.topics)
      ? body.topics
          .filter((t) => typeof t === "string")
          .map((t) => t.trim().slice(0, 60))
          .filter(Boolean)
          .slice(0, 9)
      : [],
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
    time: str(body.time, 24),
    venue: str(body.venue, 120),
    address: str(body.address, 160),
    lat,
    lng,
    description: str(body.description, 600),
    link: /^https?:\/\//i.test(link) ? link : "",
    facilitator: kind === "dialogue" && body.facilitator === true,
    format: kind === "art" ? str(body.format, 60) : ""
  };
}

function publicEvent(event) {
  const { manageKey, email, ...rest } = event;
  return rest;
}

export default async (req) => {
  const store = getStore({ name: STORE_NAME, consistency: "strong" });

  if (req.method === "GET") {
    try {
      const { blobs } = await store.list();
      const items = await Promise.all(
        blobs.map((b) => store.get(b.key, { type: "json" }).catch(() => null))
      );
      const list = items
        .filter((e) => e && typeof e === "object" && typeof e.id === "string")
        .map(publicEvent)
        .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
      return json(list);
    } catch (err) {
      return json({ error: "Could not read events." }, 500);
    }
  }

  if (req.method === "POST") {
    let body;
    try {
      body = await req.json();
    } catch (err) {
      return json({ error: "Invalid JSON body." }, 400);
    }
    const manageKey = cleanKey(body && body.manageKey);
    if (!manageKey) {
      return json({ error: "Missing manageKey." }, 400);
    }
    const fields = readEventFields(body, null);
    if (!fields) {
      return json({ error: "Missing or invalid fields (kind, title, host, lat, lng)." }, 400);
    }
    try {
      const now = new Date().toISOString();
      const event = { id: crypto.randomUUID(), ...fields, createdAt: now, updatedAt: now, manageKey };
      await store.setJSON(event.id, event);
      return json(publicEvent(event), 201);
    } catch (err) {
      return json({ error: "Could not save event." }, 500);
    }
  }

  if (req.method === "PATCH" || req.method === "DELETE") {
    const id = queryId(req.url);
    const key = headerKey(req);
    if (!id || !key) return json({ error: "Missing id or manage key." }, 400);

    let existing;
    try {
      existing = await store.get(id, { type: "json" });
    } catch (err) {
      return json({ error: "Could not read event." }, 500);
    }
    if (!existing || typeof existing !== "object") return json({ error: "Not found." }, 404);
    if (existing.manageKey !== key) {
      return json({ error: "You can only change an event from the browser that added it." }, 403);
    }

    if (req.method === "DELETE") {
      try {
        await store.delete(id);
        return new Response(null, { status: 204 });
      } catch (err) {
        return json({ error: "Could not delete event." }, 500);
      }
    }

    let body;
    try {
      body = await req.json();
    } catch (err) {
      return json({ error: "Invalid JSON body." }, 400);
    }
    const fields = readEventFields(body, existing);
    if (!fields) {
      return json({ error: "Missing or invalid fields (kind, title, host)." }, 400);
    }
    try {
      const updated = { ...existing, ...fields, updatedAt: new Date().toISOString() };
      await store.setJSON(id, updated);
      return json(publicEvent(updated));
    } catch (err) {
      return json({ error: "Could not save event." }, 500);
    }
  }

  return json({ error: "Method not allowed." }, 405);
};
