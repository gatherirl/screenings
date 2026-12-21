// Satellite Screenings — serve an image shared with an artifact.
// GET /api/artifact-image?id=<artifact id> → the image bytes
import { getStore } from "@netlify/blobs";

export const config = { path: "/api/artifact-image" };

const IMAGE_STORE_NAME = "satellite-artifact-images";

export default async (req) => {
  if (req.method !== "GET") {
    return new Response("Method not allowed", { status: 405 });
  }

  const match = /[?&]id=([^&]+)/.exec(req.url || "");
  if (!match) return new Response("Missing id", { status: 400 });
  const id = decodeURIComponent(match[1]);

  try {
    const store = getStore({ name: IMAGE_STORE_NAME, consistency: "strong" });
    const data = await store.get(id);
    if (!data || typeof data !== "string") return new Response("Not found", { status: 404 });

    const parts = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(data);
    if (!parts) return new Response("Not found", { status: 404 });

    const bytes = Buffer.from(parts[2], "base64");
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": parts[1],
        "cache-control": "public, max-age=31536000, immutable"
      }
    });
  } catch (err) {
    return new Response("Could not load image", { status: 500 });
  }
};
