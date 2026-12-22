/* Satellite Screenings — map interactions, add-your-own form, and persistence.
 * Works as a static site: events and their "what bolder future is emerging" items are
 * saved to localStorage, and when deployed on Netlify also posted to
 * /api/events and /api/artifacts (Netlify Blobs) so everyone sees them live.
 */
(function () {
  "use strict";

  const DATA = window.SATELLITE_DATA;
  if (!DATA) {
    console.error("venues.js did not load");
    return;
  }
  const { topics, venues } = DATA;

  const KINDS = {
    screening: { label: "Screening", icon: "\u25B6", heading: "Offer free screenings" },
    dialogue: { label: "Dialogue", icon: "\u25C9", heading: "Host a dialogue" },
    art: { label: "Public art", icon: "\u2726", heading: "Stage public art" }
  };

  const ARTIFACT_KINDS = {
    art: { label: "Art piece" },
    idea: { label: "Idea" },
    theme: { label: "Theme" }
  };

  const STORAGE_KEY = "satellite-screenings:events:v1";
  const ARTIFACT_STORAGE_KEY = "satellite-screenings:artifacts:v1";
  const KEYS_STORAGE_KEY = "satellite-screenings:manage-keys:v1";
  const API_URL = "/api/events";
  const API_ARTIFACTS = "/api/artifacts";
  const LIVE_REFRESH_MS = 15000;
  const COLORS = {
    gold: "#c49a45",
    goldDark: "#8a6a22",
    goldInk: "#7a5a1a",
    teal: "#1a7a74",
    tealDark: "#0f5f5a",
    pinInner: "#fbf6e7"
  };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const DEFAULT_HINT = "Enter a place name or an address \u2014 at least one is required. A venue name's street address is filled in for you.";

  const state = {
    events: [],
    artifacts: [], // "what bolder future is emerging" items shared from community events
    artifactsByEvent: new Map(), // eventId -> [artifact]
    localEventIds: new Set(), // events that exist only in this browser's storage
    localArtifactIds: new Set(), // artifacts that exist only in this browser's storage
    filters: { venues: true, community: true },
    venueMarkers: [], // [{ n, marker }]
    eventMarkers: new Map(), // id -> { marker, event }
    openEventId: null, // popup currently open, so live refreshes can reopen it
    picked: null, // { lng, lat } found by the address / place search
    tempPin: null,
    map: null,
    mapReady: false,
    pendingManageTarget: "", // edit-link id waiting for the map to finish loading
    autoFit: true, // keep the venue overview fitted to the frame until the visitor explores
    live: false, // true when the API answered
    liveTimer: null,
    sig: "" // signature of the last rendered events + artifacts
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /* ------------------------------------------------------------- helpers */

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(value) {
    const s = String(value || "").trim();
    if (!s) return "";
    try {
      const u = new URL(s);
      return (u.protocol === "http:" || u.protocol === "https:") ? u.href : "";
    } catch (err) {
      return "";
    }
  }

  function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "ev-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function isValidEvent(ev) {
    return !!ev && typeof ev === "object" &&
      typeof ev.id === "string" && ev.id.length > 0 &&
      Object.prototype.hasOwnProperty.call(KINDS, ev.kind) &&
      typeof ev.title === "string" && ev.title.length > 0 &&
      typeof ev.lat === "number" && isFinite(ev.lat) &&
      typeof ev.lng === "number" && isFinite(ev.lng);
  }

  function isValidArtifact(a) {
    return !!a && typeof a === "object" &&
      typeof a.id === "string" && a.id.length > 0 &&
      typeof a.eventId === "string" && a.eventId.length > 0 &&
      Object.prototype.hasOwnProperty.call(ARTIFACT_KINDS, a.kind) &&
      ((typeof a.text === "string" && a.text.length > 0) || a.hasImage === true || (typeof a.image === "string" && a.image.length > 0));
  }

  /* ----------------------------------------------- who added this? (edit keys) */

  // When someone adds an event or a "what's emerging" item, this browser keeps a
  // private manage key for it. The server stores the key but never sends it back,
  // so only this browser can later edit or delete what it added.
  function newManageKey() {
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      return Array.from(bytes, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    }
    return "key-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
  }

  function readKeys() {
    try {
      const raw = window.localStorage.getItem(KEYS_STORAGE_KEY);
      const obj = raw ? JSON.parse(raw) : {};
      return (obj && typeof obj === "object") ? obj : {};
    } catch (err) {
      return {};
    }
  }

  function writeKeys(keys) {
    try {
      window.localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(keys));
    } catch (err) {
      /* storage unavailable */
    }
  }

  function rememberKey(id, key) {
    if (!id || !key) return;
    const keys = readKeys();
    keys[id] = key;
    writeKeys(keys);
  }

  function forgetKey(id) {
    const keys = readKeys();
    delete keys[id];
    writeKeys(keys);
  }

  function keyFor(id) {
    return readKeys()[id] || "";
  }

  // A secret link that lets the creator manage an addition from another device.
  // The key sits after the # so it is never sent to the server or in referrers.
  function manageLinkFor(id) {
    const key = keyFor(id);
    if (!key) return "";
    const loc = window.location || {};
    return (loc.origin || "") + (loc.pathname || "/") + "#manage=" + encodeURIComponent(id + "~" + key);
  }

  function copyManageLink(id) {
    const link = manageLinkFor(id);
    if (!link) return;
    if (window.navigator && window.navigator.clipboard && typeof window.navigator.clipboard.writeText === "function") {
      window.navigator.clipboard.writeText(link).then(function () {
        toast("Edit link copied \u2014 open it on another device to edit or delete this.");
      }, function () {
        if (typeof window.prompt === "function") window.prompt("Copy this edit link:", link);
      });
    } else if (typeof window.prompt === "function") {
      window.prompt("Copy this edit link:", link);
    }
  }

  // Reads #manage=<id>~<key> from the address bar, remembers the key in this
  // browser, and cleans the secret out of the URL. Returns the id to open.
  function consumeManageLink() {
    const loc = window.location || {};
    const hash = loc.hash || "";
    const m = /[#&]manage=([^&]+)/.exec(hash);
    if (!m) return "";
    let token = "";
    try { token = decodeURIComponent(m[1]); } catch (err) { token = ""; }
    const at = token.indexOf("~");
    if (at === -1) return "";
    const id = token.slice(0, at);
    const key = token.slice(at + 1);
    if (!id || !/^[A-Za-z0-9_-]{8,80}$/.test(key)) return "";
    rememberKey(id, key);
    try {
      if (window.history && typeof window.history.replaceState === "function") {
        window.history.replaceState(null, "", (loc.pathname || "/") + (loc.search || ""));
      }
    } catch (err) {
      /* ignore */
    }
    return id;
  }

  // You can manage an item if this browser holds its key, or if it only exists
  // in this browser (local-only additions are always yours to change).
  function canManageEvent(id) {
    return !!keyFor(id) || state.localEventIds.has(id);
  }

  function canManageArtifact(id) {
    return !!keyFor(id) || state.localArtifactIds.has(id);
  }

  function eventById(id) {
    return state.events.find(function (x) { return x.id === id; }) || null;
  }

  function artifactById(id) {
    return state.artifacts.find(function (a) { return a.id === id; }) || null;
  }

  function formatWhen(date, time) {
    let out = "";
    if (date) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
      if (m) {
        const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
        out = DAYS[d.getUTCDay()] + ", " + MONTHS[d.getUTCMonth()] + " " + d.getUTCDate() + ", " + d.getUTCFullYear();
      } else {
        out = String(date);
      }
    }
    if (time) out = out ? out + " \u00B7 " + time : time;
    return out;
  }

  /* ------------------------------------------------------ venue geometry */

  // Venues sharing an address (The Dairy: 2, 9, 10, 15) are fanned out on a
  // small circle so their pins do not sit on top of each other.
  let cachedPositions = null;
  function venuePositions() {
    if (cachedPositions) return cachedPositions;
    const groups = new Map();
    venues.forEach(function (v) {
      const key = v.lat.toFixed(4) + "," + v.lng.toFixed(4);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v);
    });
    const out = new Map();
    groups.forEach(function (list) {
      if (list.length === 1) {
        const v = list[0];
        out.set(v.n, [v.lng, v.lat]);
      } else {
        const r = 0.00028;
        list.forEach(function (v, i) {
          const a = (2 * Math.PI * i) / list.length - Math.PI / 2;
          out.set(v.n, [v.lng + Math.cos(a) * r * 1.25, v.lat + Math.sin(a) * r]);
        });
      }
    });
    cachedPositions = out;
    return out;
  }

  // Small deterministic nudge so a community pin sits beside, not on top of,
  // the gold venue pin (or another community pin at the same place).
  function jitterFor(id) {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const a = ((h >>> 0) % 360) * (Math.PI / 180);
    const r = 0.00035;
    return [Math.cos(a) * r * 1.3, Math.sin(a) * r];
  }

  /* ---------------------------------------------------------------- pins */

  function pinSvg(kind, inner) {
    const isVenue = kind === "venue";
    const fill = isVenue ? COLORS.gold : COLORS.teal;
    const stroke = isVenue ? COLORS.goldDark : COLORS.tealDark;
    return (
      '<svg width="30" height="40" viewBox="0 0 30 40" aria-hidden="true" focusable="false">' +
      '<path d="M15 1.5C8.1 1.5 2.5 7.1 2.5 14c0 9.6 12.5 24.4 12.5 24.4S27.5 23.6 27.5 14C27.5 7.1 21.9 1.5 15 1.5Z" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.4"/>' +
      '<circle cx="15" cy="14" r="9.2" fill="' + COLORS.pinInner + '"/>' +
      inner +
      "</svg>"
    );
  }

  function venueInner(n) {
    const size = n >= 10 ? 10.5 : 11.5;
    return '<text x="15" y="18" text-anchor="middle" font-size="' + size + '" font-weight="700" font-family="Inter, system-ui, sans-serif" fill="' + COLORS.goldInk + '">' + n + "</text>";
  }

  function glyphInner(glyph) {
    return '<text x="15" y="18.5" text-anchor="middle" font-size="12" font-weight="600" font-family="Inter, system-ui, sans-serif" fill="' + COLORS.tealDark + '">' + glyph + "</text>";
  }

  function makeMarker(kind, inner, lngLat, ariaLabel, popupHtml, badgeCount) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "pin";
    el.setAttribute("aria-label", ariaLabel);
    el.innerHTML = pinSvg(kind, inner);
    if (badgeCount) {
      const badge = document.createElement("span");
      badge.className = "pin-badge";
      badge.textContent = badgeCount > 9 ? "9+" : String(badgeCount);
      el.appendChild(badge);
    }
    const marker = new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat(lngLat);
    if (popupHtml) {
      marker.setPopup(new maplibregl.Popup({ offset: [0, -40], maxWidth: "290px" }).setHTML(popupHtml));
    }
    return marker;
  }

  function openMarkerPopup(marker) {
    const popup = marker.getPopup();
    if (popup && !popup.isOpen()) marker.togglePopup();
  }

  /* -------------------------------------------------------------- popups */

  function venuePopupHtml(v) {
    return (
      '<span class="popup-badge badge-gold">Sundance 2027 venue</span>' +
      "<h3>" + v.n + ". " + escapeHtml(v.name) + "</h3>" +
      '<p class="popup-address">' + escapeHtml(v.address) + "</p>" +
      (v.approximate ? '<p class="popup-meta">Approximate location within the CU Boulder theatre complex.</p>' : "")
    );
  }

  function eventPopupHtml(ev) {
    const kind = KINDS[ev.kind] || KINDS.screening;
    const parts = ['<span class="popup-badge badge-teal">' + escapeHtml(kind.label) + "</span>"];
    parts.push("<h3>" + escapeHtml(ev.title) + "</h3>");

    const meta = [];
    if (ev.host) meta.push("Hosted by " + escapeHtml(ev.host));
    const when = formatWhen(ev.date, ev.time);
    if (when) meta.push(escapeHtml(when));
    if (ev.facilitator) meta.push("Facilitator requested");
    if (ev.format) meta.push(escapeHtml(ev.format));
    if (meta.length) parts.push('<p class="popup-meta">' + meta.join(" \u00B7 ") + "</p>");

    const place = [ev.venue, ev.address].filter(Boolean).map(escapeHtml).join(" \u2014 ");
    if (place) parts.push('<p class="popup-address">' + place + "</p>");

    if (Array.isArray(ev.topics) && ev.topics.length) {
      parts.push('<p class="popup-topics">' + ev.topics.map(escapeHtml).join(" \u00B7 ") + "</p>");
    }
    if (ev.description) {
      parts.push('<p class="popup-desc">' + escapeHtml(ev.description) + "</p>");
    }
    const url = safeUrl(ev.link);
    if (url) {
      parts.push('<p class="popup-meta"><a class="popup-link" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">More info</a></p>');
    }

    // "What bolder future is emerging?" — artifacts shared live from this gathering.
    const artifacts = state.artifactsByEvent.get(ev.id) || [];
    parts.push(
      '<div class="popup-artifacts">' +
        '<p class="popup-artifacts-title">What bolder future is emerging?' + (artifacts.length ? " (" + artifacts.length + ")" : "") + "</p>" +
        (artifacts.length
          ? '<ul class="artifact-list">' + artifacts.map(artifactListItem).join("") + "</ul>"
          : '<p class="artifact-empty">Nothing shared yet. What\'s emerging here?</p>') +
        '<button type="button" class="popup-add-artifact" data-add-artifact="' + escapeHtml(ev.id) + '">+ Share what\'s emerging</button>' +
      "</div>"
    );

    if (canManageEvent(ev.id)) {
      parts.push(
        '<div class="popup-manage">' +
          '<button type="button" class="popup-manage-btn" data-edit-event="' + escapeHtml(ev.id) + '">Edit event</button>' +
          '<button type="button" class="popup-manage-btn" data-delete-event="' + escapeHtml(ev.id) + '">Delete event</button>' +
          (keyFor(ev.id) && !state.localEventIds.has(ev.id)
            ? '<button type="button" class="popup-manage-btn" data-copy-manage="' + escapeHtml(ev.id) + '">Copy edit link</button>'
            : "") +
        "</div>"
      );
    }
    return parts.join("");
  }

  function artifactImageSrc(a) {
    if (typeof a.image === "string" && a.image) return a.image;
    if (a.hasImage === true) return "/api/artifact-image?id=" + encodeURIComponent(a.id);
    return "";
  }

  function artifactListItem(a) {
    const kind = ARTIFACT_KINDS[a.kind] || ARTIFACT_KINDS.idea;
    const url = safeUrl(a.link);
    const img = artifactImageSrc(a);
    return (
      '<li class="artifact">' +
        '<span class="artifact-kind">' + escapeHtml(kind.label) + "</span>" +
        (a.text ? '<span class="artifact-text">' + escapeHtml(a.text) + "</span>" : "") +
        (a.author ? '<span class="artifact-by">\u2014 ' + escapeHtml(a.author) + "</span>" : "") +
        (url ? ' <a class="popup-link" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">View</a>' : "") +
        (img
          ? '<a class="artifact-img-link" href="' + escapeHtml(img) + '" target="_blank" rel="noopener noreferrer"><img class="artifact-img" src="' + escapeHtml(img) + '" alt="Image shared from this event" loading="lazy" /></a>'
          : "") +
        (canManageArtifact(a.id)
          ? '<span class="artifact-manage">' +
              '<button type="button" class="artifact-link-btn" data-edit-artifact="' + escapeHtml(a.id) + '">Edit</button>' +
              '<button type="button" class="artifact-link-btn" data-delete-artifact="' + escapeHtml(a.id) + '">Remove</button>' +
              (keyFor(a.id) && !state.localArtifactIds.has(a.id)
                ? '<button type="button" class="artifact-link-btn" data-copy-manage="' + escapeHtml(a.id) + '">Copy edit link</button>'
                : "") +
            "</span>"
          : "") +
      "</li>"
    );
  }

  /* ------------------------------------------------------------- markers */

  function renderVenueMarkers() {
    state.venueMarkers.forEach(function (entry) { entry.marker.remove(); });
    state.venueMarkers = [];
    if (!state.map || !state.mapReady || !state.filters.venues) return;
    const pos = venuePositions();
    venues.forEach(function (v) {
      const ll = pos.get(v.n);
      const marker = makeMarker(
        "venue",
        venueInner(v.n),
        ll,
        "Sundance venue " + v.n + ": " + v.name,
        venuePopupHtml(v)
      );
      marker.addTo(state.map);
      state.venueMarkers.push({ n: v.n, marker: marker });
    });
  }

  function eventPassesFilter() {
    return state.filters.community;
  }

  function renderEventMarkers() {
    const reopenId = state.openEventId;
    state.eventMarkers.forEach(function (entry) { entry.marker.remove(); });
    state.eventMarkers = new Map();
    if (!state.map || !state.mapReady) return;
    state.events.forEach(function (ev) {
      if (!eventPassesFilter(ev)) return;
      const kind = KINDS[ev.kind] || KINDS.screening;
      const artifactCount = (state.artifactsByEvent.get(ev.id) || []).length;
      const label = kind.label + ": " + ev.title +
        (artifactCount ? " (" + artifactCount + " shared" + (artifactCount === 1 ? "" : "s") + ")" : "");
      const marker = makeMarker(
        "event",
        glyphInner(kind.icon),
        [ev.lng, ev.lat],
        label,
        eventPopupHtml(ev),
        artifactCount
      );
      const popup = marker.getPopup();
      if (popup && typeof popup.on === "function") {
        popup.on("open", function () { state.openEventId = ev.id; });
        popup.on("close", function () { if (state.openEventId === ev.id) state.openEventId = null; });
      }
      marker.addTo(state.map);
      state.eventMarkers.set(ev.id, { marker: marker, event: ev });
    });
    if (reopenId) {
      const entry = state.eventMarkers.get(reopenId);
      if (entry) openMarkerPopup(entry.marker);
    }
  }

  /* ------------------------------------------------------------ actions */

  function flyToEvent(ev, openPopup) {
    if (!state.map) return;
    state.autoFit = false;
    state.map.flyTo({ center: [ev.lng, ev.lat], zoom: 15.6, essential: true });
    const entry = state.eventMarkers.get(ev.id);
    if (entry && openPopup) openMarkerPopup(entry.marker);
  }

  /* ---------------------------------------------------------- persistence */

  function readLocal() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter(isValidEvent) : [];
    } catch (err) {
      return [];
    }
  }

  function saveLocal(ev) {
    try {
      const existing = readLocal().filter(function (x) { return x.id !== ev.id; });
      existing.push(ev);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
    } catch (err) {
      /* storage unavailable (private mode or file://) — event still shows for this visit */
    }
  }

  function updateLocalEvent(ev) {
    try {
      const list = readLocal().map(function (x) { return x.id === ev.id ? ev : x; });
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch (err) {
      /* storage unavailable */
    }
  }

  function removeLocalEvent(id) {
    try {
      const list = readLocal().filter(function (x) { return x.id !== id; });
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch (err) {
      /* storage unavailable */
    }
  }

  function upsertEvent(ev) {
    const idx = state.events.findIndex(function (x) { return x.id === ev.id; });
    if (idx === -1) state.events.push(ev);
    else state.events[idx] = ev;
  }

  async function persistEvent(ev, manageKey) {
    const payload = Object.assign({}, ev, { manageKey: manageKey });
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const saved = await res.json().catch(function () { return null; });
        return { event: (saved && saved.id) ? saved : ev, remote: true };
      }
    } catch (err) {
      /* static preview, offline, or no function deployed */
    }
    saveLocal(ev);
    state.localEventIds.add(ev.id);
    return { event: ev, remote: false };
  }

  async function persistEventEdit(id, fields) {
    const key = keyFor(id);
    const isLocal = state.localEventIds.has(id);
    if (key) {
      try {
        const res = await fetch(API_URL + "?id=" + encodeURIComponent(id), {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "x-manage-key": key },
          body: JSON.stringify(fields)
        });
        if (res.ok) {
          const saved = await res.json().catch(function () { return null; });
          const current = eventById(id) || {};
          const event = (saved && saved.id) ? saved : Object.assign({}, current, fields);
          if (isLocal) updateLocalEvent(event);
          return { ok: true, event: event, remote: true };
        }
        if (!isLocal) {
          return { ok: false, message: "Couldn't save changes \u2014 this event can only be edited from the browser that added it." };
        }
      } catch (err) {
        if (!isLocal) return { ok: false, message: "Couldn't save changes right now. Please try again." };
      }
    }
    if (!isLocal) return { ok: false, message: "You can only edit an event from the browser that added it." };
    const current = eventById(id);
    if (!current) return { ok: false, message: "That event is no longer on the map." };
    const event = Object.assign({}, current, fields, { updatedAt: new Date().toISOString() });
    updateLocalEvent(event);
    return { ok: true, event: event, remote: false };
  }

  async function deleteEventById(id) {
    const ev = eventById(id);
    if (!ev || !canManageEvent(id)) return;
    if (typeof window.confirm === "function" && !window.confirm("Delete \"" + ev.title + "\" from the map? This can't be undone.")) return;
    const key = keyFor(id);
    const isLocal = state.localEventIds.has(id);
    let remoteOk = false;
    if (key) {
      try {
        const res = await fetch(API_URL + "?id=" + encodeURIComponent(id), {
          method: "DELETE",
          headers: { "x-manage-key": key }
        });
        if (res.ok || res.status === 404) remoteOk = true;
      } catch (err) {
        /* offline */
      }
    }
    if (!remoteOk && !isLocal) {
      toast("Couldn't delete that right now. Please try again.");
      return;
    }
    removeLocalEvent(id);
    state.localEventIds.delete(id);
    forgetKey(id);
    state.events = state.events.filter(function (x) { return x.id !== id; });
    if (state.openEventId === id) state.openEventId = null;
    renderEventMarkers();
    toast("Deleted from the map.");
  }

  /* ------------------------------------------------------------- artifacts */

  function readLocalArtifacts() {
    try {
      const raw = window.localStorage.getItem(ARTIFACT_STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter(isValidArtifact) : [];
    } catch (err) {
      return [];
    }
  }

  function saveLocalArtifact(a) {
    try {
      const existing = readLocalArtifacts().filter(function (x) { return x.id !== a.id; });
      existing.push(a);
      window.localStorage.setItem(ARTIFACT_STORAGE_KEY, JSON.stringify(existing));
      return true;
    } catch (err) {
      return false; /* storage unavailable or full */
    }
  }

  function updateLocalArtifact(a) {
    try {
      const list = readLocalArtifacts().map(function (x) { return x.id === a.id ? a : x; });
      window.localStorage.setItem(ARTIFACT_STORAGE_KEY, JSON.stringify(list));
    } catch (err) {
      /* storage unavailable */
    }
  }

  function removeLocalArtifact(id) {
    try {
      const list = readLocalArtifacts().filter(function (x) { return x.id !== id; });
      window.localStorage.setItem(ARTIFACT_STORAGE_KEY, JSON.stringify(list));
    } catch (err) {
      /* storage unavailable */
    }
  }

  function rebuildArtifactIndex() {
    const index = new Map();
    state.artifacts.forEach(function (a) {
      if (!index.has(a.eventId)) index.set(a.eventId, []);
      index.get(a.eventId).push(a);
    });
    index.forEach(function (list) {
      list.sort(function (x, y) { return String(x.createdAt || "").localeCompare(String(y.createdAt || "")); });
    });
    state.artifactsByEvent = index;
  }

  async function persistArtifact(artifact, manageKey) {
    const payload = Object.assign({}, artifact, { manageKey: manageKey });
    try {
      const res = await fetch(API_ARTIFACTS, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const saved = await res.json().catch(function () { return null; });
        return { artifact: (saved && saved.id) ? saved : artifact, remote: true };
      }
    } catch (err) {
      /* static preview, offline, or no function deployed */
    }
    if (!saveLocalArtifact(artifact) && artifact.image) {
      // Browser storage is full: keep the words, drop the picture rather than fail.
      const slim = Object.assign({}, artifact, { hasImage: false });
      delete slim.image;
      saveLocalArtifact(slim);
      state.localArtifactIds.add(slim.id);
      return { artifact: slim, remote: false };
    }
    state.localArtifactIds.add(artifact.id);
    return { artifact: artifact, remote: false };
  }

  async function persistArtifactEdit(id, fields) {
    const key = keyFor(id);
    const isLocal = state.localArtifactIds.has(id);
    if (key) {
      try {
        const res = await fetch(API_ARTIFACTS + "?id=" + encodeURIComponent(id), {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "x-manage-key": key },
          body: JSON.stringify(fields)
        });
        if (res.ok) {
          const saved = await res.json().catch(function () { return null; });
          const current = artifactById(id) || {};
          const artifact = (saved && saved.id) ? saved : Object.assign({}, current, fields);
          if (isLocal) updateLocalArtifact(artifact);
          return { ok: true, artifact: artifact, remote: true };
        }
        if (!isLocal) {
          return { ok: false, message: "Couldn't save changes \u2014 this item can only be edited from the browser that shared it." };
        }
      } catch (err) {
        if (!isLocal) return { ok: false, message: "Couldn't save changes right now. Please try again." };
      }
    }
    if (!isLocal) return { ok: false, message: "You can only edit an item from the browser that shared it." };
    const current = artifactById(id);
    if (!current) return { ok: false, message: "That item is no longer on the map." };
    const artifact = Object.assign({}, current, { kind: fields.kind, text: fields.text, link: fields.link, author: fields.author });
    if (fields.image) {
      artifact.image = fields.image;
      artifact.hasImage = true;
    } else if (fields.removeImage) {
      delete artifact.image;
      artifact.hasImage = false;
    }
    artifact.updatedAt = new Date().toISOString();
    updateLocalArtifact(artifact);
    return { ok: true, artifact: artifact, remote: false };
  }

  async function deleteArtifactById(id) {
    const a = artifactById(id);
    if (!a || !canManageArtifact(id)) return;
    if (typeof window.confirm === "function" && !window.confirm("Remove this item from the map? This can't be undone.")) return;
    const key = keyFor(id);
    const isLocal = state.localArtifactIds.has(id);
    let remoteOk = false;
    if (key) {
      try {
        const res = await fetch(API_ARTIFACTS + "?id=" + encodeURIComponent(id), {
          method: "DELETE",
          headers: { "x-manage-key": key }
        });
        if (res.ok || res.status === 404) remoteOk = true;
      } catch (err) {
        /* offline */
      }
    }
    if (!remoteOk && !isLocal) {
      toast("Couldn't remove that right now. Please try again.");
      return;
    }
    removeLocalArtifact(id);
    state.localArtifactIds.delete(id);
    forgetKey(id);
    state.artifacts = state.artifacts.filter(function (x) { return x.id !== id; });
    rebuildArtifactIndex();
    renderEventMarkers();
    toast("Removed from the map.");
  }

  /* ----------------------------------------------------------- live sync */

  async function fetchRemoteList(url, validator) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) return null;
      const data = await res.json();
      return Array.isArray(data) ? data.filter(validator) : null;
    } catch (err) {
      return null; // static preview, offline, or function not deployed
    }
  }

  // Load events + artifacts from the API, merge with anything saved locally,
  // and re-render only when something changed. Runs on load, every few seconds
  // while the map is open, and when the tab becomes visible again.
  async function syncFromServer() {
    const results = await Promise.all([
      fetchRemoteList(API_URL, isValidEvent),
      fetchRemoteList(API_ARTIFACTS, isValidArtifact)
    ]);
    const remoteEvents = results[0] || [];
    const remoteArtifacts = results[1] || [];
    state.live = results[0] !== null || results[1] !== null;

    const localEvents = readLocal();
    const localArtifacts = readLocalArtifacts();
    state.localEventIds = new Set(localEvents.map(function (ev) { return ev.id; }));
    state.localArtifactIds = new Set(localArtifacts.map(function (a) { return a.id; }));

    const eventSeen = new Map();
    remoteEvents.forEach(function (ev) { eventSeen.set(ev.id, ev); });
    localEvents.forEach(function (ev) { if (!eventSeen.has(ev.id)) eventSeen.set(ev.id, ev); });
    const mergedEvents = Array.from(eventSeen.values());

    const artifactSeen = new Map();
    remoteArtifacts.forEach(function (a) { artifactSeen.set(a.id, a); });
    localArtifacts.forEach(function (a) { if (!artifactSeen.has(a.id)) artifactSeen.set(a.id, a); });
    const mergedArtifacts = Array.from(artifactSeen.values());

    const sig = JSON.stringify([
      mergedEvents.map(function (e) { return e.id; }).sort(),
      mergedArtifacts.map(function (a) { return a.id; }).sort()
    ]);
    if (sig === state.sig) return;
    state.sig = sig;

    state.events = mergedEvents;
    state.artifacts = mergedArtifacts;
    rebuildArtifactIndex();
    renderEventMarkers();
  }

  function startLiveUpdates() {
    if (state.liveTimer || typeof window.setInterval !== "function") return;
    state.liveTimer = window.setInterval(function () {
      if (document.visibilityState === "hidden") return;
      syncFromServer();
    }, LIVE_REFRESH_MS);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "hidden") syncFromServer();
    });
  }

  /* ---------------------------------------------------------------- toast */

  let toastTimer = null;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { el.classList.remove("show"); }, 3200);
  }

  /* ----------------------------------------------------------------- map */

  function initMap() {
    if (typeof maplibregl === "undefined") {
      $("#map").innerHTML =
        '<div style="padding:2rem;text-align:center;color:#5d6761">The map could not load. Check your internet connection and reload.</div>';
      return;
    }
    const map = new maplibregl.Map({
      container: "map",
      style: "style.json",
      center: [-105.2695, 40.0125],
      zoom: 13.4,
      minZoom: 11.5,
      maxZoom: 17,
      attributionControl: false
    });
    state.map = map;

    // Keep the map flat and north-up, like a printed map.
    map.dragRotate.disable();
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

    map.on("load", function () {
      state.mapReady = true;
      renderVenueMarkers();
      renderEventMarkers();
      fitToVenues();
      if (state.pendingManageTarget) {
        const pending = state.pendingManageTarget;
        state.pendingManageTarget = "";
        openManagedTarget(pending);
      }
    });

    // If the map frame is expanded or compressed (e.g. a split-screen panel),
    // re-fit the venue overview until the visitor moves the map themselves.
    map.on("dragstart", function () { state.autoFit = false; });
    map.on("touchstart", function () { state.autoFit = false; });
    map.getCanvas().addEventListener("wheel", function () { state.autoFit = false; }, { passive: true });
    map.getCanvas().addEventListener("dblclick", function () { state.autoFit = false; });
    $$(".maplibregl-ctrl-zoom-in, .maplibregl-ctrl-zoom-out").forEach(function (btn) {
      btn.addEventListener("click", function () { state.autoFit = false; });
    });

    if (typeof ResizeObserver !== "undefined") {
      let resizeTimer = null;
      const observer = new ResizeObserver(function () {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(function () {
          if (!state.map || !state.mapReady) return;
          state.map.resize();
          if (state.autoFit) fitToVenues();
        }, 180);
      });
      observer.observe($("#map"));
    }
  }

  function fitToVenues() {
    if (!state.map) return;
    const pos = venuePositions();
    const bounds = new maplibregl.LngLatBounds();
    venues.forEach(function (v) { bounds.extend(pos.get(v.n)); });
    state.map.fitBounds(bounds, {
      padding: { top: 40, right: 40, bottom: 80, left: 40 },
      maxZoom: 14.6,
      duration: 0
    });
  }

  function renderTempPin() {
    if (state.tempPin) {
      state.tempPin.remove();
      state.tempPin = null;
    }
    if (!state.map || !state.mapReady || !state.picked) return;
    const kind = KINDS[currentKind()] || KINDS.screening;
    const marker = makeMarker(
      "event",
      glyphInner(kind.icon),
      [state.picked.lng, state.picked.lat],
      "Your pin"
    );
    marker.addTo(state.map);
    state.tempPin = marker;
  }

  function setPicked(ll, fly) {
    state.picked = { lng: ll[0], lat: ll[1] };
    renderTempPin();
    if (fly && state.map) {
      state.autoFit = false;
      state.map.flyTo({ center: ll, zoom: 15.6, essential: true });
    }
  }

  function clearPicked() {
    state.picked = null;
    if (state.tempPin) {
      state.tempPin.remove();
      state.tempPin = null;
    }
  }

  /* --------------------------------------------------------------- dialog */

  const dialog = $("#addDialog");
  const form = $("#addForm");
  let editingEventId = null; // set while editing an event this browser added
  let lastLocationField = ""; // "place" or "address": the field the host edited last
  let addressAutoFilled = ""; // street address filled in from a place-name lookup
  let activeLookup = 0; // lets a newer lookup cancel an older one

  function currentKind() {
    const checked = form.querySelector('input[name="kind"]:checked');
    return checked ? checked.value : "screening";
  }

  function updateKindFields() {
    const kind = currentKind();
    $$(".conditional", form).forEach(function (el) {
      el.hidden = el.getAttribute("data-for") !== kind;
    });
  }

  function showFormError(msg) {
    const el = $("#formError");
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function openDialog(kind, editingEvent) {
    editingEventId = editingEvent ? editingEvent.id : null;

    const titleEl = $("#title");
    const submitBtn = form.querySelector('button[type="submit"]');
    const kicker = $("#dialogKicker");
    const dialogTitle = $("#dialogTitle");
    const findBtn = $("#findAddress");

    if (editingEvent) {
      // Editing: pre-fill from the event; the pin stays where it is.
      const evKind = KINDS[editingEvent.kind] ? editingEvent.kind : "screening";
      const radio = form.querySelector('input[name="kind"][value="' + evKind + '"]');
      if (radio) radio.checked = true;
      titleEl.value = editingEvent.title || "";
      $("#host").value = editingEvent.host || "";
      $("#date").value = editingEvent.date || "";
      $("#time").value = editingEvent.time || "";
      $("#description").value = editingEvent.description || "";
      $("#link").value = editingEvent.link || "";
      $("#email").value = "";
      $("#placeName").value = editingEvent.venue || "";
      $("#address").value = editingEvent.address || "";
      $("#facilitator").checked = !!editingEvent.facilitator;
      const fmt = $("#artFormat");
      if (fmt && editingEvent.format) fmt.value = editingEvent.format;
      const chosen = Array.isArray(editingEvent.topics) ? editingEvent.topics : [];
      $$('input[name="topics"]', $("#formTopics")).forEach(function (input) {
        input.checked = chosen.indexOf(input.value) !== -1;
      });
      state.picked = { lng: editingEvent.lng, lat: editingEvent.lat };
      if (findBtn) findBtn.hidden = true;
      updateAddressHint("Location stays where it is on the map. To move the pin, delete this event and add it again.");
      if (kicker) kicker.textContent = "Edit your addition";
      if (dialogTitle) dialogTitle.textContent = "Edit event";
      if (submitBtn) submitBtn.textContent = "Save changes";
    } else {
      if (findBtn) findBtn.hidden = false;
      if (kicker) kicker.textContent = "January 2027, orbiting Sundance";
      if (dialogTitle) dialogTitle.textContent = "Add to the map";
      if (submitBtn) submitBtn.textContent = "Add to the map";
      if (kind && KINDS[kind]) {
        const radio = form.querySelector('input[name="kind"][value="' + kind + '"]');
        if (radio) radio.checked = true;
      }
    }
    updateKindFields();
    showFormError("");
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    window.setTimeout(function () {
      if (titleEl && dialog.open) titleEl.focus();
    }, 30);
  }

  function closeDialog() {
    if (typeof dialog.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
    if (editingEventId) {
      editingEventId = null;
      resetFormState();
      const kicker = $("#dialogKicker");
      const dialogTitle = $("#dialogTitle");
      const submitBtn = form.querySelector('button[type="submit"]');
      const findBtn = $("#findAddress");
      if (kicker) kicker.textContent = "January 2027, orbiting Sundance";
      if (dialogTitle) dialogTitle.textContent = "Add to the map";
      if (submitBtn) submitBtn.textContent = "Add to the map";
      if (findBtn) findBtn.hidden = false;
    }
  }

  function updateAddressHint(msg) {
    $("#addressHint").textContent = msg || DEFAULT_HINT;
  }

  function resetFormState() {
    updateAddressHint(DEFAULT_HINT);
    clearPicked();
    updateKindFields();
    lastLocationField = "";
    addressAutoFilled = "";
    activeLookup++;
  }

  function buildFormTopics() {
    const wrap = $("#formTopics");
    wrap.innerHTML = "";
    topics.forEach(function (topic) {
      const label = document.createElement("label");
      label.className = "chip";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = "topics";
      input.value = topic;
      const span = document.createElement("span");
      span.textContent = topic;
      label.appendChild(input);
      label.appendChild(span);
      wrap.appendChild(label);
    });
  }

  // Turn a Nominatim result into a short street address, e.g.
  // "1720 Pleasant Street, Boulder, CO 80309".
  function formatFoundAddress(result) {
    const a = result && result.address;
    if (!a || typeof a !== "object") return "";
    const street = [a.house_number, a.road].filter(Boolean).join(" ");
    const city = a.city || a.town || a.village || a.hamlet || "";
    const iso = String(a["ISO3166-2-lvl4"] || "");
    const state = /^US-[A-Z]{2}$/.test(iso) ? iso.slice(3) : (a.state || "");
    const stateLine = [state, a.postcode].filter(Boolean).join(" ");
    const locality = [city, stateLine].filter(Boolean).join(", ");
    return [street, locality].filter(Boolean).join(", ");
  }

  async function geocodeAddress(raw) {
    const q = /boulder/i.test(raw) ? raw : raw + ", Boulder, Colorado";
    const res = await fetch(
      "https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=1&q=" + encodeURIComponent(q),
      { headers: { Accept: "application/json" } }
    );
    if (!res.ok) throw new Error("Geocoder responded " + res.status);
    const results = await res.json();
    if (!Array.isArray(results) || !results.length) return null;
    const first = results[0];
    const lat = parseFloat(first.lat);
    const lng = parseFloat(first.lon);
    if (!isFinite(lat) || !isFinite(lng)) return null;
    return { lat: lat, lng: lng, address: formatFoundAddress(first) };
  }

  // The pin is found from the field the host edited last. A venue name typed in
  // Place name is looked up when the address box is empty (or still holds an
  // address we filled in earlier) so its street address can be filled in too.
  function locationQuery() {
    const address = $("#address").value.trim();
    const place = $("#placeName").value.trim();
    if (lastLocationField === "place" && place) {
      if (!address || address === addressAutoFilled) return { q: place, usedPlace: true };
    }
    if (address) return { q: address, usedPlace: false };
    if (place) return { q: place, usedPlace: true };
    return { q: "", usedPlace: false };
  }

  async function findAddress() {
    const addressInput = $("#address");
    const placeInput = $("#placeName");
    const query = locationQuery();
    if (!query.q) {
      updateAddressHint("Enter a place name or an address first.");
      if (addressInput.value.trim()) addressInput.focus();
      else placeInput.focus();
      return;
    }
    const token = ++activeLookup;
    updateAddressHint("Searching\u2026");
    try {
      const found = await geocodeAddress(query.q);
      if (token !== activeLookup || !dialog.open) return;
      if (!found) {
        updateAddressHint("Couldn't find that location. Try a full street address, like 1234 Pearl St, Boulder.");
        return;
      }
      // Searching by venue name also fills in the street address.
      if (found.address && (query.usedPlace || !addressInput.value.trim())) {
        addressInput.value = found.address;
        addressAutoFilled = found.address;
      }
      setPicked([found.lng, found.lat], true);
      const shown = found.address ? found.address : found.lat.toFixed(4) + ", " + found.lng.toFixed(4);
      updateAddressHint("Pin placed at " + shown + ". Change the place or address and press Find to move it.");
    } catch (err) {
      if (token !== activeLookup || !dialog.open) return;
      updateAddressHint("Address search failed. Check your connection and press Find again.");
    }
  }

  async function onSubmit(e) {
    e.preventDefault();
    showFormError("");

    const kind = currentKind();
    const title = $("#title").value.trim();
    const host = $("#host").value.trim();
    const date = $("#date").value;
    const time = $("#time").value.trim();
    const description = $("#description").value.trim();
    const link = $("#link").value.trim();
    const email = $("#email").value.trim();
    const checkedTopics = $$('input[name="topics"]:checked', $("#formTopics")).map(function (i) { return i.value; });

    if (!title) { showFormError("Please add a title."); $("#title").focus(); return; }
    if (!host) { showFormError("Please say who is hosting."); $("#host").focus(); return; }
    if (date && (date < "2027-01-01" || date > "2027-02-15")) {
      showFormError("Dates should fall between January 1 and February 15, 2027.");
      return;
    }
    if (link && !safeUrl(link)) {
      showFormError("The link should start with http:// or https://.");
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showFormError("That email address doesn't look right.");
      return;
    }

    const placeName = $("#placeName").value.trim();
    let addressInput = $("#address").value.trim();
    if (!placeName && !addressInput) {
      showFormError("Please enter a place name or an address so we know where to put your pin.");
      $("#placeName").focus();
      return;
    }

    // Editing an event this browser added: save the changed words; the pin stays put.
    if (editingEventId) {
      const fields = {
        kind: kind,
        title: title,
        host: host,
        topics: checkedTopics,
        date: date || "",
        time: time,
        venue: placeName,
        address: addressInput || "Boulder, Colorado",
        description: description,
        link: link,
        facilitator: kind === "dialogue" ? !!$("#facilitator").checked : false,
        format: kind === "art" ? $("#artFormat").value : ""
      };
      const editBtn = form.querySelector('button[type="submit"]');
      if (editBtn) editBtn.disabled = true;
      try {
        const result = await persistEventEdit(editingEventId, fields);
        if (!result.ok) {
          showFormError(result.message || "Couldn't save changes.");
          return;
        }
        upsertEvent(result.event);
        renderEventMarkers();
        form.reset();
        closeDialog(); // also clears edit mode and restores the dialog labels
        toast(result.remote ? "Saved your changes." : "Saved \u2014 updated in this browser.");
      } catch (err) {
        showFormError("Couldn't save changes right now. Please try again.");
      } finally {
        if (editBtn) editBtn.disabled = false;
      }
      return;
    }

    const id = newId();

    // The place or address has to resolve to a map location before we add the pin.
    if (!state.picked) {
      const query = locationQuery();
      try {
        const found = await geocodeAddress(query.q || addressInput || placeName);
        if (found) {
          // A venue name also brings its street address into the address box.
          if (found.address && (query.usedPlace || !addressInput)) {
            addressInput = found.address;
            $("#address").value = found.address;
            addressAutoFilled = found.address;
          }
          setPicked([found.lng, found.lat], false);
        }
      } catch (err) {
        /* fall through to the placement message below */
      }
    }
    if (!state.picked) {
      showFormError("We couldn't find that location. Try a full street address, like 1234 Pearl St, Boulder.");
      return;
    }

    // Community events are pinned wherever the host chose. A small deterministic
    // nudge keeps two events at the same address from stacking on one another.
    const j = jitterFor(id);
    const lng = state.picked.lng + j[0];
    const lat = state.picked.lat + j[1];
    const venueName = placeName;
    const address = addressInput || "Boulder, Colorado";

    const ev = {
      id: id,
      kind: kind,
      title: title,
      host: host,
      topics: checkedTopics,
      date: date || "",
      time: time,
      venue: venueName,
      address: address,
      lat: lat,
      lng: lng,
      description: description,
      link: link,
      email: email,
      facilitator: kind === "dialogue" ? !!$("#facilitator").checked : false,
      format: kind === "art" ? $("#artFormat").value : "",
      createdAt: new Date().toISOString()
    };

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const manageKey = newManageKey();
      const result = await persistEvent(ev, manageKey);
      rememberKey(result.event.id, manageKey);
      upsertEvent(result.event);
      renderEventMarkers();
      form.reset();
      resetFormState();
      closeDialog();
      flyToEvent(result.event, true);
      toast(result.remote
        ? "Added to the map \u2014 you can edit or delete it from this browser."
        : "Added to the map \u2014 you can edit or delete it here in this browser.");
    } catch (err) {
      showFormError("Couldn't save that just now. Please try again.");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  /* ------------------------------------------------------- artifact dialog */

  const artifactDialog = $("#artifactDialog");
  const artifactForm = $("#artifactForm");
  let artifactEventId = null;
  let editingArtifactId = null; // set while editing an item this browser shared
  let artifactImageData = ""; // compressed data URL of a newly chosen image, if any
  let artifactExistingImage = ""; // src of the stored image while editing
  let artifactImageRemoved = false; // true when the stored image was removed while editing

  const MAX_IMAGE_SIDE = 1100;
  const MAX_IMAGE_CHARS = 800000; // keep uploads under the server's 900k limit

  function showArtifactError(msg) {
    const el = $("#artifactError");
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function updateArtifactPreview() {
    const preview = $("#artifactPreview");
    const img = $("#artifactPreviewImg");
    const src = artifactImageData || (!artifactImageRemoved ? artifactExistingImage : "");
    if (src) {
      if (img) img.src = src;
      preview.hidden = false;
    } else {
      if (img) img.removeAttribute("src");
      preview.hidden = true;
    }
  }

  function clearArtifactImage() {
    artifactImageData = "";
    if (artifactExistingImage) artifactImageRemoved = true;
    const input = $("#artifactImage");
    if (input) {
      try { input.value = ""; } catch (err) { /* ignore */ }
    }
    updateArtifactPreview();
  }

  function resetArtifactImageState() {
    artifactImageData = "";
    artifactExistingImage = "";
    artifactImageRemoved = false;
    const input = $("#artifactImage");
    if (input) {
      try { input.value = ""; } catch (err) { /* ignore */ }
    }
    updateArtifactPreview();
  }

  // Shrink a picked photo or drawing in the browser: max 1100px on the long side,
  // JPEG, stepping quality/size down until it fits the upload budget.
  function shrinkImage(file, done) {
    const reader = new FileReader();
    reader.onerror = function () { done(null); };
    reader.onload = function () {
      const img = new Image();
      img.onerror = function () { done(null); };
      img.onload = function () {
        try {
          const w0 = img.naturalWidth || img.width;
          const h0 = img.naturalHeight || img.height;
          if (!w0 || !h0) { done(null); return; }
          let side = Math.min(1, MAX_IMAGE_SIDE / Math.max(w0, h0));
          let quality = 0.78;
          let dataUrl = "";
          for (let attempt = 0; attempt < 6; attempt++) {
            const w = Math.max(1, Math.round(w0 * side));
            const h = Math.max(1, Math.round(h0 * side));
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            dataUrl = canvas.toDataURL("image/jpeg", quality);
            if (dataUrl.length <= MAX_IMAGE_CHARS) break;
            quality = Math.max(0.45, quality - 0.12);
            side *= 0.8;
          }
          done(dataUrl.length <= MAX_IMAGE_CHARS ? dataUrl : null);
        } catch (err) {
          done(null);
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function openArtifactDialog(eventId, artifact) {
    const ev = state.events.find(function (x) { return x.id === eventId; });
    if (!ev) return;
    artifactEventId = eventId;
    editingArtifactId = artifact ? artifact.id : null;
    $("#artifactFor").textContent = "For: " + ev.title + (ev.venue ? " \u00B7 " + ev.venue : "");
    resetArtifactImageState();
    let chosenKind = "idea";
    $("#artifactText").value = artifact ? (artifact.text || "") : "";
    $("#artifactLink").value = artifact ? (artifact.link || "") : "";
    $("#artifactAuthor").value = artifact ? (artifact.author || "") : "";
    if (artifact) {
      chosenKind = ARTIFACT_KINDS[artifact.kind] ? artifact.kind : "idea";
      artifactExistingImage = artifactImageSrc(artifact);
      updateArtifactPreview();
    }
    const radio = artifactForm.querySelector('input[name="artifactKind"][value="' + chosenKind + '"]');
    if (radio) radio.checked = true;
    const submitBtn = artifactForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.textContent = artifact ? "Save changes" : "Share on the map";
    showArtifactError("");
    if (!artifactDialog.open) {
      if (typeof artifactDialog.showModal === "function") artifactDialog.showModal();
      else artifactDialog.setAttribute("open", "");
    }
    window.setTimeout(function () {
      const textEl = $("#artifactText");
      if (textEl && artifactDialog.open) textEl.focus();
    }, 30);
  }

  function closeArtifactDialog() {
    if (typeof artifactDialog.close === "function") {
      if (artifactDialog.open) artifactDialog.close();
    } else {
      artifactDialog.removeAttribute("open");
    }
    editingArtifactId = null;
    resetArtifactImageState();
  }

  async function onArtifactSubmit(e) {
    e.preventDefault();
    showArtifactError("");
    if (!artifactEventId) {
      showArtifactError("That event is no longer on the map.");
      return;
    }
    const kindEl = artifactForm.querySelector('input[name="artifactKind"]:checked');
    const kind = (kindEl && ARTIFACT_KINDS[kindEl.value]) ? kindEl.value : "idea";
    const text = $("#artifactText").value.trim();
    const link = $("#artifactLink").value.trim();
    const author = $("#artifactAuthor").value.trim();
    const image = artifactImageData;
    const existingKept = Boolean(artifactExistingImage) && !artifactImageRemoved;

    if (!text && !image && !existingKept) {
      showArtifactError("Add a description, an image, or both.");
      $("#artifactText").focus();
      return;
    }
    if (link && !safeUrl(link)) {
      showArtifactError("The link should start with http:// or https://.");
      return;
    }

    const submitBtn = artifactForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      if (editingArtifactId) {
        const fields = { kind: kind, text: text, link: link, author: author };
        if (image) fields.image = image;
        else if (artifactImageRemoved && artifactExistingImage) fields.removeImage = true;
        const result = await persistArtifactEdit(editingArtifactId, fields);
        if (!result.ok) {
          showArtifactError(result.message || "Couldn't save changes.");
          return;
        }
        const idx = state.artifacts.findIndex(function (a) { return a.id === result.artifact.id; });
        if (idx === -1) state.artifacts.push(result.artifact);
        else state.artifacts[idx] = result.artifact;
        rebuildArtifactIndex();
        renderEventMarkers();
        closeArtifactDialog();
        toast(result.remote ? "Saved your changes." : "Saved \u2014 updated in this browser.");
        return;
      }

      const artifact = {
        id: newId(),
        eventId: artifactEventId,
        kind: kind,
        text: text,
        link: link,
        author: author,
        image: image,
        hasImage: Boolean(image),
        createdAt: new Date().toISOString()
      };
      const manageKey = newManageKey();
      const result = await persistArtifact(artifact, manageKey);
      rememberKey(result.artifact.id, manageKey);
      if (!state.artifacts.some(function (a) { return a.id === result.artifact.id; })) {
        state.artifacts.push(result.artifact);
      }
      rebuildArtifactIndex();
      renderEventMarkers();
      closeArtifactDialog();
      toast(result.remote
        ? "Shared on the map \u2014 you can edit or remove it from this browser."
        : "Shared on the map \u2014 you can edit or remove it here in this browser.");
    } catch (err) {
      showArtifactError("Couldn't save that just now. Please try again.");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  /* --------------------------------------------------------------- wiring */

  function bindEvents() {
    const addButton = $("#addButton");
    if (addButton) {
      addButton.addEventListener("click", function () { openDialog(); });
    }

    $$('.legend-item[data-layer]').forEach(function (btn) {
      btn.addEventListener("click", function () {
        const layer = btn.getAttribute("data-layer");
        state.filters[layer] = !state.filters[layer];
        btn.setAttribute("aria-pressed", state.filters[layer] ? "true" : "false");
        if (layer === "venues") {
          renderVenueMarkers();
        } else {
          renderEventMarkers();
        }
      });
    });

    form.addEventListener("submit", onSubmit);
    form.addEventListener("change", function (e) {
      if (e.target && e.target.name === "kind") updateKindFields();
    });

    $("#findAddress").addEventListener("click", findAddress);

    $("#address").addEventListener("input", function () {
      lastLocationField = "address";
      if ($("#address").value.trim() !== addressAutoFilled) addressAutoFilled = "";
      if (state.picked) {
        clearPicked();
        updateAddressHint("Press Find to put the pin at the new address.");
      }
    });
    $("#placeName").addEventListener("input", function () {
      lastLocationField = "place";
      if (state.picked) {
        clearPicked();
        updateAddressHint("Press Find to put the pin at the new place.");
      }
    });
    // Leaving the Place name field with a venue typed looks it up right away
    // and fills in its address (unless the host already typed their own address).
    $("#placeName").addEventListener("change", function () {
      lastLocationField = "place";
      const place = $("#placeName").value.trim();
      if (!place) return;
      const address = $("#address").value.trim();
      if (!address || address === addressAutoFilled) findAddress();
    });
    $("#address").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        lastLocationField = "address";
        findAddress();
      }
    });
    $("#placeName").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        lastLocationField = "place";
        findAddress();
      }
    });

    $("#dialogClose").addEventListener("click", closeDialog);
    $("#cancelBtn").addEventListener("click", closeDialog);
    dialog.addEventListener("click", function (e) {
      if (e.target === dialog) closeDialog();
    });

    // Popup buttons are re-created with each popup, so listen once at the document.
    document.addEventListener("click", function (e) {
      if (!e.target || typeof e.target.closest !== "function") return;

      const addTrigger = e.target.closest("[data-add-artifact]");
      if (addTrigger) {
        openArtifactDialog(addTrigger.getAttribute("data-add-artifact"));
        return;
      }

      const copyTrigger = e.target.closest("[data-copy-manage]");
      if (copyTrigger) {
        copyManageLink(copyTrigger.getAttribute("data-copy-manage"));
        return;
      }

      const editArt = e.target.closest("[data-edit-artifact]");
      if (editArt) {
        const a = artifactById(editArt.getAttribute("data-edit-artifact"));
        if (a) openArtifactDialog(a.eventId, a);
        return;
      }

      const delArt = e.target.closest("[data-delete-artifact]");
      if (delArt) {
        deleteArtifactById(delArt.getAttribute("data-delete-artifact"));
        return;
      }

      const editEv = e.target.closest("[data-edit-event]");
      if (editEv) {
        const ev = eventById(editEv.getAttribute("data-edit-event"));
        if (ev) openDialog(null, ev);
        return;
      }

      const delEv = e.target.closest("[data-delete-event]");
      if (delEv) {
        deleteEventById(delEv.getAttribute("data-delete-event"));
      }
    });

    artifactForm.addEventListener("submit", onArtifactSubmit);

    $("#artifactImage").addEventListener("change", function (e) {
      const file = e.target && e.target.files && e.target.files[0];
      if (!file) return;
      const input = $("#artifactImage");
      if (file.type && !/^image\//.test(file.type)) {
        showArtifactError("Please choose an image file (photo or drawing).");
        if (input) { try { input.value = ""; } catch (err) { /* ignore */ } }
        return;
      }
      showArtifactError("");
      shrinkImage(file, function (dataUrl) {
        if (!dataUrl) {
          showArtifactError("That image could not be prepared. Try a smaller one.");
          if (input) { try { input.value = ""; } catch (err) { /* ignore */ } }
          return;
        }
        artifactImageData = dataUrl;
        artifactImageRemoved = false;
        updateArtifactPreview();
      });
    });
    $("#artifactImageClear").addEventListener("click", clearArtifactImage);

    $("#artifactClose").addEventListener("click", closeArtifactDialog);
    $("#artifactCancel").addEventListener("click", closeArtifactDialog);
    artifactDialog.addEventListener("click", function (e) {
      if (e.target === artifactDialog) closeArtifactDialog();
    });
  }

  function openManagedTarget(id) {
    if (!id) return;
    // The server can answer before the map has finished loading; wait for it.
    if (!state.map || !state.mapReady) {
      state.pendingManageTarget = id;
      return;
    }
    const ev = eventById(id);
    if (ev) {
      flyToEvent(ev, true);
      toast("You can now edit or delete this event from this browser.");
      return;
    }
    const art = artifactById(id);
    if (art) {
      const parent = eventById(art.eventId);
      if (parent) {
        flyToEvent(parent, true);
        toast("You can now edit or remove this addition from this browser.");
      }
      return;
    }
    toast("That edit link doesn't match anything on the map anymore.");
  }

  function init() {
    buildFormTopics();
    bindEvents();
    initMap();
    const manageTarget = consumeManageLink();
    syncFromServer().then(function () {
      if (state.live) startLiveUpdates();
      openManagedTarget(manageTarget);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
