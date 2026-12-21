// Satellite Screenings — community events API
// GET  /api/events  → list of public community events (email stripped)
// POST /api/events  → validate and store one event in Netlify Blobs
import { getStore } from "@netlify/blobs";

export const config = { path: "/api/events" };

const KINDS = new Set(["screening", "dialogue", "art"]);
const STORE_NAME = "satellite-events";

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

function cleanEvent(body) {
  if (!body || typeof body !== "object") return null;
  const kind = typeof body.kind === "string" ? body.kind : "";
  if (!KINDS.has(kind)) return null;

  const title = str(body.title, 140);
  const host = str(body.host, 80);
  if (!title || !host) return null;

  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;

  const date = str(body.date, 10);
  const link = str(body.link, 300);

  return {
    id: crypto.randomUUID(),
    kind,
    title,
    host,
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
    format: kind === "art" ? str(body.format, 60) : "",
    createdAt: new Date().toISOString(),
    // Kept for hosts to be contacted; never returned by GET.
    email: str(body.email, 160)
  };
}

function publicEvent(event) {
  const { email, ...rest } = event;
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
    const event = cleanEvent(body);
    if (!event) {
      return json({ error: "Missing or invalid fields (kind, title, host, lat, lng)." }, 400);
    }
    try {
      await store.setJSON(event.id, event);
      return json(publicEvent(event), 201);
    } catch (err) {
      return json({ error: "Could not save event." }, 500);
    }
  }

  return json({ error: "Method not allowed." }, 405);
};
