// Satellite Screenings — "What bolder future is emerging?" API
// GET    /api/artifacts       → list (metadata only, no image data or manageKey)
// POST   /api/artifacts       → create one (requires a manageKey)
// PATCH  /api/artifacts?id=…  → edit your item (header x-manage-key must match)
// DELETE /api/artifacts?id=…  → delete your item + its image (x-manage-key must match)
import { getStore } from "@netlify/blobs";

export const config = { path: "/api/artifacts" };

const KINDS = new Set(["art", "idea", "theme"]);
const STORE_NAME = "satellite-artifacts";
const IMAGE_STORE_NAME = "satellite-artifact-images";
const IMAGE_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
const MAX_IMAGE_CHARS = 900000; // ~675 KB decoded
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

function validImage(value) {
  return typeof value === "string" && value.length <= MAX_IMAGE_CHARS && IMAGE_RE.test(value);
}

function cleanArtifact(body) {
  if (!body || typeof body !== "object") return null;

  const eventId = str(body.eventId, 80);
  const kind = typeof body.kind === "string" ? body.kind : "";
  if (!eventId || !KINDS.has(kind)) return null;

  const text = str(body.text, 400);

  let image = "";
  if (body.image != null && body.image !== "") {
    if (!validImage(body.image)) return null;
    image = body.image;
  }

  // A shared item needs either words or a picture.
  if (!text && !image) return null;

  const link = str(body.link, 300);

  return {
    id: crypto.randomUUID(),
    eventId,
    kind,
    text,
    link: /^https?:\/\//i.test(link) ? link : "",
    author: str(body.author, 60),
    hasImage: Boolean(image),
    createdAt: new Date().toISOString(),
    image
  };
}

function publicArtifact(artifact) {
  const { image, manageKey, ...rest } = artifact;
  return { ...rest, hasImage: Boolean(image) || rest.hasImage === true };
}

export default async (req) => {
  const store = getStore({ name: STORE_NAME, consistency: "strong" });
  const imageStore = getStore({ name: IMAGE_STORE_NAME, consistency: "strong" });

  if (req.method === "GET") {
    try {
      const { blobs } = await store.list();
      const items = await Promise.all(
        blobs.map((b) => store.get(b.key, { type: "json" }).catch(() => null))
      );
      const list = items
        .filter((a) => a && typeof a === "object" && typeof a.id === "string" && typeof a.eventId === "string")
        .map(publicArtifact)
        .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
      return json(list);
    } catch (err) {
      return json({ error: "Could not read artifacts." }, 500);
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
    const artifact = cleanArtifact(body);
    if (!artifact) {
      return json({ error: "Missing or invalid fields (eventId, kind, text/image)." }, 400);
    }
    try {
      const { image, ...meta } = artifact;
      meta.manageKey = manageKey;
      meta.updatedAt = meta.createdAt;
      if (image) await imageStore.set(meta.id, image);
      await store.setJSON(meta.id, meta);
      return json(publicArtifact(artifact), 201);
    } catch (err) {
      return json({ error: "Could not save artifact." }, 500);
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
      return json({ error: "Could not read artifact." }, 500);
    }
    if (!existing || typeof existing !== "object") return json({ error: "Not found." }, 404);
    if (existing.manageKey !== key) {
      return json({ error: "You can only change an item from the browser that shared it." }, 403);
    }

    if (req.method === "DELETE") {
      try {
        await store.delete(id);
        await imageStore.delete(id).catch(() => {});
        return new Response(null, { status: 204 });
      } catch (err) {
        return json({ error: "Could not delete artifact." }, 500);
      }
    }

    let body;
    try {
      body = await req.json();
    } catch (err) {
      return json({ error: "Invalid JSON body." }, 400);
    }
    if (!body || typeof body !== "object") return json({ error: "Invalid body." }, 400);

    const kind = typeof body.kind === "string" ? body.kind : existing.kind;
    if (!KINDS.has(kind)) return json({ error: "Invalid kind." }, 400);
    const text = str(body.text, 400);
    const link = str(body.link, 300);
    const author = str(body.author, 60);

    let hasImage = existing.hasImage === true;
    let newImage = "";
    if (typeof body.image === "string" && body.image !== "") {
      if (!validImage(body.image)) return json({ error: "Invalid image." }, 400);
      newImage = body.image;
      hasImage = true;
    } else if (body.removeImage === true) {
      hasImage = false;
    }

    if (!text && !hasImage) {
      return json({ error: "An item needs words or a picture." }, 400);
    }

    try {
      const updated = {
        ...existing,
        kind,
        text,
        link: /^https?:\/\//i.test(link) ? link : "",
        author,
        hasImage,
        updatedAt: new Date().toISOString()
      };
      if (newImage) await imageStore.set(id, newImage);
      else if (!hasImage) await imageStore.delete(id).catch(() => {});
      await store.setJSON(id, updated);
      return json(publicArtifact(updated));
    } catch (err) {
      return json({ error: "Could not save artifact." }, 500);
    }
  }

  return json({ error: "Method not allowed." }, 405);
};
