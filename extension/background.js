import { CONFIG } from "./config.js";

const STORAGE_KEYS = {
  lastEventId: "lastEventId",
  injectedUrls: "injectedUrls",
  status: "status"
};

const REALTIME_TOPIC = "realtime:public:history_events";
const JOIN_REF = "1";
let socket = null;
let reconnectTimer = null;
let heartbeatTimer = null;
let reference = 0;

async function updateStatus(changes) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.status]: {
      ...(await getStatus()),
      ...changes,
      updatedAt: Date.now()
    }
  });
}

async function getStatus() {
  const result = await chrome.storage.local.get(STORAGE_KEYS.status);
  return result[STORAGE_KEYS.status] || {
    connection: "connecting",
    lastError: "",
    lastSentAt: 0,
    lastReceivedAt: 0,
    lastUrl: ""
  };
}

function supabaseHeaders() {
  return {
    apikey: CONFIG.supabasePublishableKey,
    Authorization: `Bearer ${CONFIG.supabasePublishableKey}`,
    "Content-Type": "application/json"
  };
}

function realtimeUrl() {
  const url = new URL(CONFIG.supabaseUrl.replace(/^http/, "ws") + "/realtime/v1/websocket");
  url.searchParams.set("apikey", CONFIG.supabasePublishableKey);
  url.searchParams.set("vsn", "1.0.0");
  return url.toString();
}

async function getLastEventId() {
  const result = await chrome.storage.local.get(STORAGE_KEYS.lastEventId);
  return Number(result[STORAGE_KEYS.lastEventId] || 0);
}

async function rememberLastEventId(eventId) {
  await chrome.storage.local.set({ [STORAGE_KEYS.lastEventId]: Number(eventId) });
}

async function markUrlAsInjected(url) {
  const result = await chrome.storage.session.get(STORAGE_KEYS.injectedUrls);
  const now = Date.now();
  const markers = (result[STORAGE_KEYS.injectedUrls] || []).filter(
    (marker) => marker.expiresAt > now
  );
  markers.push({ url, expiresAt: now + CONFIG.injectionMarkerTtlMs });
  await chrome.storage.session.set({ [STORAGE_KEYS.injectedUrls]: markers });
}

async function consumeInjectionMarker(url) {
  const result = await chrome.storage.session.get(STORAGE_KEYS.injectedUrls);
  const now = Date.now();
  const markers = (result[STORAGE_KEYS.injectedUrls] || []).filter(
    (marker) => marker.expiresAt > now
  );
  const markerIndex = markers.findIndex((marker) => marker.url === url);
  if (markerIndex === -1) {
    await chrome.storage.session.set({ [STORAGE_KEYS.injectedUrls]: markers });
    return false;
  }
  markers.splice(markerIndex, 1);
  await chrome.storage.session.set({ [STORAGE_KEYS.injectedUrls]: markers });
  return true;
}

async function sendVisitedPage(historyItem) {
  const response = await fetch(`${CONFIG.supabaseUrl}/rest/v1/history_events`, {
    method: "POST",
    headers: {
      ...supabaseHeaders(),
      Prefer: "return=minimal"
    },
    body: JSON.stringify({
      device_id: CONFIG.deviceId,
      url: historyItem.url,
      title: historyItem.title || "",
      visited_at: Math.round(historyItem.lastVisitTime || Date.now())
    })
  });
  if (!response.ok) {
    throw new Error(`Supabase insert returned HTTP ${response.status}`);
  }
  await updateStatus({
    lastSentAt: Date.now(),
    lastUrl: historyItem.url,
    lastError: ""
  });
}

async function injectRemoteVisit(event) {
  const eventId = Number(event.id);
  const lastEventId = await getLastEventId();
  if (!event.url || event.device_id === CONFIG.deviceId || eventId <= lastEventId) {
    return;
  }

  // A marca precisa ser gravada antes de addUrl(): o Chrome pode disparar
  // onVisited imediatamente depois da inserção, e esse evento seria um eco.
  await markUrlAsInjected(event.url);
  await chrome.history.addUrl({ url: event.url });
  await rememberLastEventId(eventId);
  await updateStatus({
    lastReceivedAt: Date.now(),
    lastUrl: event.url,
    lastError: ""
  });
}

async function recoverMissedEvents() {
  const lastEventId = await getLastEventId();
  const url = new URL(`${CONFIG.supabaseUrl}/rest/v1/history_events`);
  url.searchParams.set("select", "id,device_id,url,title,visited_at");
  url.searchParams.set("id", `gt.${lastEventId}`);
  url.searchParams.set("device_id", `neq.${CONFIG.deviceId}`);
  url.searchParams.set("order", "id.asc");
  const response = await fetch(url, { headers: supabaseHeaders() });
  if (!response.ok) {
    throw new Error(`Supabase recovery returned HTTP ${response.status}`);
  }
  for (const event of await response.json()) {
    await injectRemoteVisit(event);
  }
  await updateStatus({ connection: "connected", lastError: "" });
}

function sendRealtimeMessage(event, payload = {}, topic = REALTIME_TOPIC) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return;
  }
  socket.send(JSON.stringify({
    topic,
    event,
    payload,
    ref: String(++reference),
    ...(topic === REALTIME_TOPIC ? { join_ref: JOIN_REF } : {})
  }));
}

function stopHeartbeat() {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    sendRealtimeMessage("heartbeat", {}, "phoenix");
  }, CONFIG.heartbeatIntervalMs);
}

async function handleRealtimeMessage(message) {
  const data = JSON.parse(message.data);
  if (
    (data.event === "system" || data.event === "phx_reply") &&
    data.payload?.status === "ok"
  ) {
    await updateStatus({ connection: "connected", lastError: "" });
    await recoverMissedEvents();
    return;
  }
  if (data.event !== "postgres_changes") {
    return;
  }
  const record = data.payload?.data?.record;
  if (record) {
    await injectRemoteVisit(record);
  }
}

async function connect() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  await updateStatus({ connection: "connecting" });
  socket = new WebSocket(realtimeUrl());
  socket.addEventListener("open", () => {
    sendRealtimeMessage("phx_join", {
      config: {
        broadcast: { self: false },
        presence: { key: CONFIG.deviceId },
        postgres_changes: [{ event: "INSERT", schema: "public", table: "history_events" }]
      },
      access_token: CONFIG.supabasePublishableKey
    }, REALTIME_TOPIC);
    startHeartbeat();
  });
  socket.addEventListener("message", (message) => {
    handleRealtimeMessage(message).catch((error) => {
      console.error("Could not process Supabase Realtime event", error);
      updateStatus({ connection: "error", lastError: error.message });
    });
  });
  socket.addEventListener("close", scheduleReconnect);
  socket.addEventListener("error", () => socket.close());
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "manualSync") {
    return false;
  }
  recoverMissedEvents()
    .then(() => sendResponse({ ok: true }))
    .catch((error) => {
      updateStatus({ connection: "error", lastError: error.message });
      sendResponse({ ok: false, error: error.message });
    });
  return true;
});

function scheduleReconnect() {
  stopHeartbeat();
  socket = null;
  updateStatus({ connection: "disconnected" });
  if (reconnectTimer === null) {
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch((error) => console.error("Could not reconnect", error));
    }, CONFIG.reconnectDelayMs);
  }
}

chrome.history.onVisited.addListener(async (historyItem) => {
  if (!historyItem.url || await consumeInjectionMarker(historyItem.url)) {
    return;
  }
  try {
    await sendVisitedPage(historyItem);
  } catch (error) {
    console.error("Could not send visited page to Supabase", error);
    updateStatus({ connection: "error", lastError: error.message });
  }
});

connect().catch((error) => {
  console.error("Could not connect to Supabase Realtime", error);
  updateStatus({ connection: "error", lastError: error.message });
  scheduleReconnect();
});
