const statusArea = document.getElementById("statusArea");
const alertsArea = document.getElementById("alertsArea");
const opportunitiesBody = document.getElementById("opportunitiesBody");
const updatedAt = document.getElementById("updatedAt");
const startButton = document.getElementById("startButton");
const stopButton = document.getElementById("stopButton");

const seenAlerts = new Set();
let refreshTimer = null;

startButton.addEventListener("click", async () => {
  await fetch("/api/scanner/start", { method: "POST" });
  await refreshAll();
});

stopButton.addEventListener("click", async () => {
  await fetch("/api/scanner/stop", { method: "POST" });
  await refreshAll();
});

async function refreshAll() {
  const [statusResponse, opportunitiesResponse] = await Promise.all([
    fetch("/api/scanner/status"),
    fetch("/api/opportunities"),
  ]);

  const status = await statusResponse.json();
  const opportunitiesPayload = await opportunitiesResponse.json();

  renderStatus(status);
  renderOpportunities(opportunitiesPayload.items || []);
  renderAlerts(status.latestAlerts || []);
  updatedAt.textContent = `Atualizado em ${new Date().toLocaleTimeString("pt-BR")}`;
  syncRefreshInterval(status);
}

function renderStatus(status) {
  const items = [
    { label: "Scanner", value: status.running ? "Rodando" : "Parado", tone: status.running ? "good" : "neutral" },
    { label: "Colecoes analisadas", value: status.collectionsAnalyzed ?? 0, tone: "accent" },
    { label: "Colecoes processadas", value: status.collectionsProcessed ?? 0, tone: "accent" },
    { label: "Oportunidades", value: status.opportunitiesFound ?? 0, tone: "accent" },
    { label: "Fonte", value: status.dataSource || "-", tone: "neutral" },
    { label: "Fase", value: translateScanPhase(status.scanPhase), tone: status.scanPhase === "error" ? "danger" : "neutral" },
    { label: "Intervalo", value: `${status.scanIntervalSeconds}s`, tone: "neutral" },
    { label: "Lucro minimo", value: `${status.minProfitPercent}% / ${formatCurrency(status.minProfitBrl || 0)}`, tone: "neutral" },
    { label: "Taxa", value: `${(status.marketFee * 100).toFixed(0)}%`, tone: "neutral" },
    { label: "Ultimo scan", value: status.lastScanAt ? new Date(status.lastScanAt).toLocaleString("pt-BR") : "-", tone: "neutral" },
    { label: "Ultimo sucesso", value: status.lastSuccessAt ? new Date(status.lastSuccessAt).toLocaleString("pt-BR") : "-", tone: "neutral" },
    { label: "Erro", value: status.lastError || "Nenhum", tone: status.lastError ? "danger" : "neutral" },
  ];

  statusArea.innerHTML = items
    .map(
      (item) => `
        <article class="status-card status-card--${item.tone}">
          <span class="status-label">${item.label}</span>
          <strong class="status-value">${escapeHtml(item.value)}</strong>
        </article>
      `
    )
    .join("");
}

function renderOpportunities(items) {
  if (!items.length) {
    opportunitiesBody.innerHTML = `<tr><td colspan="8" class="empty">Nenhuma oportunidade com lucro minimo encontrada.</td></tr>`;
    return;
  }

  opportunitiesBody.innerHTML = items
    .map((item) => {
      const inputs = item.inputs
        .map((entry) => `<span class="inline-chip inline-chip--neutral">${entry.count}x ${escapeHtml(entry.name)}</span>`)
        .join("");
      const outputs = item.possibleOutputs
        .map((entry) => {
          const tone = getMoneyTone(entry.profitValue);
          return `
            <span class="inline-chip inline-chip--${tone}">
              ${escapeHtml(entry.name)} (${formatCurrency(entry.netSaleValue)})
            </span>
          `;
        })
        .join("");
      const profitTone = getMoneyTone(item.expectedProfit);
      const roiTone = getRoiTone(item.roiPercent);
      const chanceTone = getChanceTone(item.profitChancePercent);
      const wearTone = getWearTone(item.wear);

      return `
        <tr>
          <td>
            <div class="cell-stack">
              <strong class="cell-title">${escapeHtml(item.collection)}</strong>
              <span class="cell-subtitle">${escapeHtml(item.sourceRarity)} -> ${escapeHtml(item.targetRarity)}</span>
            </div>
          </td>
          <td><span class="pill pill--${wearTone}">${escapeHtml(item.wear)}</span></td>
          <td><strong class="metric metric--neutral">${formatCurrency(item.totalCost)}</strong></td>
          <td><strong class="metric metric--${profitTone}">${formatCurrency(item.expectedProfit)}</strong></td>
          <td><span class="pill pill--${roiTone}">${item.roiPercent.toFixed(2)}%</span></td>
          <td><span class="pill pill--${chanceTone}">${item.profitChancePercent.toFixed(2)}%</span></td>
          <td><div class="chips-wrap">${inputs}</div></td>
          <td><div class="chips-wrap">${outputs}</div></td>
        </tr>
      `;
    })
    .join("");
}

function renderAlerts(alerts) {
  const newAlerts = [];

  for (const alertItem of alerts) {
    if (!seenAlerts.has(alertItem.id)) {
      seenAlerts.add(alertItem.id);
      newAlerts.push(alertItem);
    }
  }

  if (!newAlerts.length) {
    alertsArea.innerHTML = `
      <article class="alert-card alert-card-empty">
        Nenhum alerta novo por enquanto.
      </article>
    `;
    return;
  }

  alertsArea.innerHTML = newAlerts
    .map(
      (alertItem) => `
        <article class="alert-card">
          <span class="alert-label">Oportunidade encontrada</span>
          <pre>${escapeHtml(alertItem.message)}</pre>
        </article>
      `
    )
    .join("");
}

function formatCurrency(value) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

function getMoneyTone(value) {
  if (value >= 2) {
    return "good";
  }
  if (value >= 0.5) {
    return "warning";
  }
  if (value > 0) {
    return "accent";
  }
  return "danger";
}

function getRoiTone(value) {
  if (value >= 5) {
    return "good";
  }
  if (value >= 2) {
    return "warning";
  }
  if (value > 0) {
    return "accent";
  }
  return "danger";
}

function getChanceTone(value) {
  if (value >= 60) {
    return "good";
  }
  if (value >= 35) {
    return "warning";
  }
  if (value > 0) {
    return "accent";
  }
  return "danger";
}

function getWearTone(value) {
  if (value === "Factory New" || value === "Minimal Wear") {
    return "good";
  }
  if (value === "Field-Tested") {
    return "warning";
  }
  return "danger";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function translateScanPhase(value) {
  const labels = {
    idle: "Parado",
    starting: "Iniciando",
    fetching: "Buscando dados",
    scanning: "Processando colecoes",
    waiting: "Aguardando proximo ciclo",
    stopped: "Parado",
    error: "Erro",
  };

  return labels[value] || "-";
}

function syncRefreshInterval(status) {
  const intervalMs = status.running && status.scanPhase === "scanning" ? 1500 : 10000;

  if (refreshTimer && refreshTimer.__intervalMs === intervalMs) {
    return;
  }

  if (refreshTimer) {
    clearInterval(refreshTimer);
  }

  refreshTimer = setInterval(refreshAll, intervalMs);
  refreshTimer.__intervalMs = intervalMs;
}

refreshAll();
