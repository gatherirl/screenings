// Satellite Screenings — "What bolder future is emerging?" API
// Art pieces, ideas, and themes shared from a community event in real time,
// optionally with an image. Images are stored in their own Blobs store and
// served by /api/artifact-image so list polling stays small.
// GET  /api/artifacts  → list of artifacts (metadata only, no image data)
// POST /api/artifacts  → validate and store one artifact (+ optional image)
import { getStore } from "@netlify/blobs";

export const config = { path: "/api/artifacts" };

const KINDS = new Set(["art", "idea", "theme"]);
const STORE_NAME = "satellite-artifacts";
const IMAGE_STORE_NAME = "satellite-artifact-images";
const IMAGE_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
const MAX_IMAGE_CHARS = 900000; // ~675 KB decoded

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

function cleanArtifact(body) {
  if (!body || typeof body !== "object") return null;

  const eventId = str(body.eventId, 80);
  const kind = typeof body.kind === "string" ? body.kind : "";
  if (!eventId || !KINDS.has(kind)) return null;

  const text = str(body.text, 400);

  let image = "";
  if (body.image != null && body.image !== "") {
    if (typeof body.image !== "string" || body.image.length > MAX_IMAGE_CHARS || !IMAGE_RE.test(body.image)) {
      return null;
    }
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
  const { image, ...rest } = artifact;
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
    const artifact = cleanArtifact(body);
    if (!artifact) {
      return json({ error: "Missing or invalid fields (eventId, kind, text/image)." }, 400);
    }
    try {
      const { image, ...meta } = artifact;
      if (image) await imageStore.set(meta.id, image);
      await store.setJSON(meta.id, meta);
      return json(publicArtifact(artifact), 201);
    } catch (err) {
      return json({ error: "Could not save artifact." }, 500);
    }
  }

  return json({ error: "Method not allowed." }, 405);
};
