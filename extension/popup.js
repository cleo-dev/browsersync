const STATUS_KEY = "status";
const CONFIG_URL = "config.js";

const elements = {
  device: document.querySelector("#device"),
  connectionDot: document.querySelector("#connection-dot"),
  connectionLabel: document.querySelector("#connection-label"),
  sent: document.querySelector("#sent"),
  received: document.querySelector("#received"),
  url: document.querySelector("#url"),
  error: document.querySelector("#error"),
  sync: document.querySelector("#sync")
};

const labels = {
  connected: "Conectado ao Supabase",
  connecting: "Conectando...",
  disconnected: "Desconectado. Tentando reconectar",
  error: "Erro de conexão"
};

function formatDate(timestamp, emptyLabel) {
  return timestamp ? new Date(timestamp).toLocaleString() : emptyLabel;
}

async function loadStatus() {
  const [config, stored] = await Promise.all([
    import(`./${CONFIG_URL}`),
    chrome.storage.local.get(STATUS_KEY)
  ]);
  const status = stored[STATUS_KEY] || { connection: "connecting" };
  const connection = status.connection || "connecting";

  elements.device.textContent = `${config.CONFIG.deviceId} • Supabase`;
  elements.connectionLabel.textContent = labels[connection] || labels.error;
  elements.connectionDot.className = `dot ${connection}`;
  elements.sent.textContent = formatDate(status.lastSentAt, "Ainda não há envios");
  elements.received.textContent = formatDate(status.lastReceivedAt, "Ainda não há recebimentos");
  elements.url.textContent = status.lastUrl || "Nenhuma página sincronizada";
  elements.error.textContent = status.lastError || "";
  elements.error.hidden = !status.lastError;
}

document.querySelector("#refresh").addEventListener("click", loadStatus);
elements.sync.addEventListener("click", async () => {
  elements.sync.disabled = true;
  elements.sync.textContent = "Sincronizando...";
  try {
    const response = await chrome.runtime.sendMessage({ type: "manualSync" });
    if (!response?.ok) {
      throw new Error(response?.error || "Não foi possível sincronizar");
    }
    await loadStatus();
    elements.sync.textContent = "Sincronizado";
  } catch (error) {
    elements.error.textContent = error.message;
    elements.error.hidden = false;
    elements.sync.textContent = "Tentar novamente";
  } finally {
    setTimeout(() => {
      elements.sync.disabled = false;
      if (elements.sync.textContent === "Sincronizado") {
        elements.sync.textContent = "Sincronizar agora";
      }
    }, 1200);
  }
});
loadStatus().catch((error) => {
  elements.connectionLabel.textContent = "Não foi possível ler o status";
  elements.connectionDot.className = "dot error";
  elements.error.textContent = error.message;
  elements.error.hidden = false;
});
