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
  const DEFAULT_HINT = "Type an address and press Find, or press Pick on map to drop the pin yourself.";

  const state = {
    events: [],
    artifacts: [], // "what bolder future is emerging" items shared from community events
    artifactsByEvent: new Map(), // eventId -> [artifact]
    filters: { venues: true, community: true },
    venueMarkers: [], // [{ n, marker }]
    eventMarkers: new Map(), // id -> { marker, event }
    openEventId: null, // popup currently open, so live refreshes can reopen it
    picked: null, // { lng, lat } from geocoder or map click
    pickMode: false,
    tempPin: null,
    map: null,
    mapReady: false,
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

  function upsertEvent(ev) {
    const idx = state.events.findIndex(function (x) { return x.id === ev.id; });
    if (idx === -1) state.events.push(ev);
    else state.events[idx] = ev;
  }

  async function persistEvent(ev) {
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ev)
      });
      if (res.ok) {
        const saved = await res.json().catch(function () { return null; });
        return { event: (saved && saved.id) ? saved : ev, remote: true };
      }
    } catch (err) {
      /* static preview, offline, or no function deployed */
    }
    saveLocal(ev);
    return { event: ev, remote: false };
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

  async function persistArtifact(artifact) {
    try {
      const res = await fetch(API_ARTIFACTS, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(artifact)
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
      return { artifact: slim, remote: false };
    }
    return { artifact: artifact, remote: false };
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

    const eventSeen = new Map();
    remoteEvents.forEach(function (ev) { eventSeen.set(ev.id, ev); });
    readLocal().forEach(function (ev) { if (!eventSeen.has(ev.id)) eventSeen.set(ev.id, ev); });
    const mergedEvents = Array.from(eventSeen.values());

    const artifactSeen = new Map();
    remoteArtifacts.forEach(function (a) { artifactSeen.set(a.id, a); });
    readLocalArtifacts().forEach(function (a) { if (!artifactSeen.has(a.id)) artifactSeen.set(a.id, a); });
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
    });

    map.on("click", function (e) {
      if (!state.pickMode) return;
      setPickMode(false);
      setPicked([e.lngLat.lng, e.lngLat.lat], false);
      updateAddressHint("Pin placed where you clicked. Press Pick on map to move it.");
      openDialog(currentKind());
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

  function setPickMode(on) {
    state.pickMode = !!on;
    document.body.classList.toggle("picking", !!on);
    const hint = $("#mapHint");
    hint.hidden = !on;
    if (on) {
      hint.textContent = "Click anywhere on the map to place your pin \u2014 or click here to cancel.";
      hint.style.cursor = "pointer";
    }
  }

  function openDialog(kind) {
    if (state.pickMode) setPickMode(false);
    if (kind && KINDS[kind]) {
      const radio = form.querySelector('input[name="kind"][value="' + kind + '"]');
      if (radio) radio.checked = true;
    }
    updateKindFields();
    showFormError("");
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    window.setTimeout(function () {
      const titleEl = $("#title");
      if (titleEl && dialog.open) titleEl.focus();
    }, 30);
  }

  function closeDialog() {
    if (typeof dialog.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
  }

  function updateAddressHint(msg) {
    $("#addressHint").textContent = msg || DEFAULT_HINT;
  }

  function resetFormState() {
    updateAddressHint(DEFAULT_HINT);
    clearPicked();
    updateKindFields();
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

  async function geocodeAddress(raw) {
    const q = /boulder/i.test(raw) ? raw : raw + ", Boulder, Colorado";
    const res = await fetch(
      "https://nominatim.openstreetmap.org/search?format=json&limit=1&q=" + encodeURIComponent(q),
      { headers: { Accept: "application/json" } }
    );
    if (!res.ok) throw new Error("Geocoder responded " + res.status);
    const results = await res.json();
    if (!Array.isArray(results) || !results.length) return null;
    const lat = parseFloat(results[0].lat);
    const lng = parseFloat(results[0].lon);
    if (!isFinite(lat) || !isFinite(lng)) return null;
    return { lat: lat, lng: lng };
  }

  async function findAddress() {
    const input = $("#address");
    const raw = input.value.trim();
    if (!raw) {
      updateAddressHint("Type a street address first.");
      input.focus();
      return;
    }
    updateAddressHint("Searching\u2026");
    try {
      const found = await geocodeAddress(raw);
      if (!found) {
        updateAddressHint("Couldn't find that address. Add a street number, or use Pick on map.");
        return;
      }
      setPicked([found.lng, found.lat], true);
      updateAddressHint("Pin placed at " + found.lat.toFixed(4) + ", " + found.lng.toFixed(4) + ". Press Find again or Pick on map to adjust.");
    } catch (err) {
      updateAddressHint("Address search failed. Use Pick on map instead.");
    }
  }

  function startPickOnMap() {
    setPickMode(true);
    if (dialog.open) dialog.close();
  }

  function cancelPick() {
    if (!state.pickMode) return;
    setPickMode(false);
    openDialog(currentKind());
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

    const id = newId();
    const placeName = $("#placeName").value.trim();
    const addressInput = $("#address").value.trim();

    // No pin yet? If an address was typed, try finding it before giving up.
    if (!state.picked && addressInput) {
      try {
        const found = await geocodeAddress(addressInput);
        if (found) setPicked([found.lng, found.lat], false);
      } catch (err) {
        /* fall through to the placement message below */
      }
    }
    if (!state.picked) {
      showFormError("Place your pin: type an address and press Find, or press Pick on map.");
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
      const result = await persistEvent(ev);
      upsertEvent(result.event);
      renderEventMarkers();
      form.reset();
      resetFormState();
      closeDialog();
      flyToEvent(result.event, true);
      toast(result.remote
        ? "Added to the map \u2014 thank you!"
        : "Added to the map \u2014 saved in this browser.");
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
  let artifactImageData = ""; // compressed data URL of the chosen image, if any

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
    if (artifactImageData) {
      if (img) img.src = artifactImageData;
      preview.hidden = false;
    } else {
      if (img) img.removeAttribute("src");
      preview.hidden = true;
    }
  }

  function clearArtifactImage() {
    artifactImageData = "";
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

  function openArtifactDialog(eventId) {
    const ev = state.events.find(function (x) { return x.id === eventId; });
    if (!ev) return;
    artifactEventId = eventId;
    $("#artifactFor").textContent = "For: " + ev.title + (ev.venue ? " \u00B7 " + ev.venue : "");
    $("#artifactText").value = "";
    $("#artifactLink").value = "";
    $("#artifactAuthor").value = "";
    clearArtifactImage();
    const defaultKind = artifactForm.querySelector('input[name="artifactKind"][value="idea"]');
    if (defaultKind) defaultKind.checked = true;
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
    clearArtifactImage();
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

    if (!text && !image) {
      showArtifactError("Add a description, an image, or both.");
      $("#artifactText").focus();
      return;
    }
    if (link && !safeUrl(link)) {
      showArtifactError("The link should start with http:// or https://.");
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

    const submitBtn = artifactForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const result = await persistArtifact(artifact);
      if (!state.artifacts.some(function (a) { return a.id === result.artifact.id; })) {
        state.artifacts.push(result.artifact);
      }
      rebuildArtifactIndex();
      renderEventMarkers();
      closeArtifactDialog();
      toast(result.remote
        ? "Shared on the map \u2014 thank you!"
        : "Shared on the map \u2014 saved in this browser.");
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
    $("#pickOnMap").addEventListener("click", startPickOnMap);
    $("#mapHint").addEventListener("click", cancelPick);

    $("#address").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        findAddress();
      }
    });

    $("#dialogClose").addEventListener("click", closeDialog);
    $("#cancelBtn").addEventListener("click", closeDialog);
    dialog.addEventListener("click", function (e) {
      if (e.target === dialog) closeDialog();
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.pickMode) cancelPick();
    });

    // Popup buttons are re-created with each popup, so listen once at the document.
    document.addEventListener("click", function (e) {
      const trigger = e.target && e.target.closest ? e.target.closest("[data-add-artifact]") : null;
      if (!trigger) return;
      openArtifactDialog(trigger.getAttribute("data-add-artifact"));
    });

    artifactForm.addEventListener("submit", onArtifactSubmit);

    $("#artifactImage").addEventListener("change", function (e) {
      const file = e.target && e.target.files && e.target.files[0];
      if (!file) return;
      if (file.type && !/^image\//.test(file.type)) {
        showArtifactError("Please choose an image file (photo or drawing).");
        clearArtifactImage();
        return;
      }
      showArtifactError("");
      shrinkImage(file, function (dataUrl) {
        if (!dataUrl) {
          showArtifactError("That image could not be prepared. Try a smaller one.");
          clearArtifactImage();
          return;
        }
        artifactImageData = dataUrl;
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

  function init() {
    buildFormTopics();
    bindEvents();
    initMap();
    syncFromServer().then(function () {
      if (state.live) startLiveUpdates();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
