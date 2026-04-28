const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { URL } = require("node:url");

loadEnvFile();

const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.STEAMWEBAPI_KEY || "";
const SCAN_INTERVAL_SECONDS = Number(process.env.SCAN_INTERVAL_SECONDS || 60);
const MIN_PROFIT_PERCENT = Number(process.env.MIN_PROFIT_PERCENT || 1);
const MIN_PROFIT_BRL = Number(process.env.MIN_PROFIT_BRL || 0.01);
const MARKET_FEE = Number(process.env.MARKET_FEE || 0.15);
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_SECONDS || Math.max(SCAN_INTERVAL_SECONDS - 5, 15)) * 1000;
const COLLECTION_CACHE_TTL_MS = Number(process.env.COLLECTION_CACHE_TTL_SECONDS || 3600) * 1000;
const OUTPUT_LIMIT = Number(process.env.OUTPUT_LIMIT || 20);

const DEFAULT_WEAR_ORDER = [
  "Factory New",
  "Minimal Wear",
  "Field-Tested",
  "Well-Worn",
  "Battle-Scarred",
];

const RARITY_ORDER = [
  "Consumer Grade",
  "Industrial Grade",
  "Mil-Spec Grade",
  "Restricted",
  "Classified",
  "Covert",
  "Contraband",
];

const RARITY_ALIASES = {
  white: "Consumer Grade",
  consumer: "Consumer Grade",
  "consumer grade": "Consumer Grade",
  "consumer-grade": "Consumer Grade",
  "light blue": "Industrial Grade",
  "industrial grade": "Industrial Grade",
  "industrial-grade": "Industrial Grade",
  blue: "Mil-Spec Grade",
  "mil-spec": "Mil-Spec Grade",
  "mil spec": "Mil-Spec Grade",
  "mil-spec grade": "Mil-Spec Grade",
  "mil spec grade": "Mil-Spec Grade",
  purple: "Restricted",
  restricted: "Restricted",
  pink: "Classified",
  classified: "Classified",
  red: "Covert",
  covert: "Covert",
  orange: "Contraband",
  contraband: "Contraband",
};

const state = {
  scannerRunning: false,
  scannerStopRequested: false,
  scannerToken: 0,
  currentScanPromise: null,
  opportunities: [],
  knownOpportunityIds: new Set(),
  latestAlerts: [],
  lastScanAt: null,
  lastSuccessAt: null,
  lastError: null,
  dataSource: "mock",
  collectionsAnalyzed: 0,
  collectionsProcessed: 0,
  scanPhase: "idle",
  logs: [],
};

const cache = {
  collections: {
    updatedAt: 0,
    data: null,
    source: null,
  },
  pricesByMarketHashName: new Map(),
};

bootstrap();

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && requestUrl.pathname === "/") {
      return serveStaticFile(res, path.join(process.cwd(), "public", "index.html"), "text/html; charset=utf-8");
    }

    if (req.method === "GET" && requestUrl.pathname.startsWith("/public/")) {
      const filePath = path.join(process.cwd(), requestUrl.pathname);
      const contentType = getContentType(filePath);
      return serveStaticFile(res, filePath, contentType);
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        service: "croller",
        hasApiKey: Boolean(API_KEY),
        scannerRunning: state.scannerRunning,
        dataSource: state.dataSource,
        lastScanAt: state.lastScanAt,
        lastSuccessAt: state.lastSuccessAt,
        minProfitPercent: MIN_PROFIT_PERCENT,
        minProfitBrl: MIN_PROFIT_BRL,
        marketFee: MARKET_FEE,
        scanIntervalSeconds: SCAN_INTERVAL_SECONDS,
        collectionsAnalyzed: state.collectionsAnalyzed,
        collectionsProcessed: state.collectionsProcessed,
        scanPhase: state.scanPhase,
      });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/scanner/start") {
      const result = await startScanner({ manual: true });
      return sendJson(res, 200, result);
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/scanner/stop") {
      const result = stopScanner();
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/scanner/status") {
      return sendJson(res, 200, getScannerStatus());
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/opportunities") {
      return sendJson(res, 200, {
        items: state.opportunities,
        total: state.opportunities.length,
        lastScanAt: state.lastScanAt,
        lastSuccessAt: state.lastSuccessAt,
        dataSource: state.dataSource,
        collectionsAnalyzed: state.collectionsAnalyzed,
        collectionsProcessed: state.collectionsProcessed,
        scanPhase: state.scanPhase,
      });
    }

    return sendJson(res, 404, {
      error: "Rota nao encontrada.",
    });
  } catch (error) {
    return sendJson(res, 500, {
      error: error.message || "Erro interno inesperado.",
    });
  }
});

server.listen(PORT, () => {
  console.log(`Servidor local pronto em http://localhost:${PORT}`);
});

function bootstrap() {
  void startScanner({ manual: false });
}

async function startScanner({ manual }) {
  if (state.scannerRunning) {
    return {
      ok: true,
      message: "Scanner ja esta em execucao.",
      status: getScannerStatus(),
    };
  }

  state.scannerRunning = true;
  state.scannerStopRequested = false;
  state.scanPhase = "starting";
  state.scannerToken += 1;
  const activeToken = state.scannerToken;
  logMessage(manual ? "scanner iniciado manualmente" : "scanner iniciado automaticamente");

  state.currentScanPromise = runScannerLoop(activeToken)
    .catch((error) => {
      state.lastError = error.message;
      logMessage(`scanner falhou: ${error.message}`);
    })
    .finally(() => {
      if (state.scannerToken === activeToken) {
        state.scannerRunning = false;
      }
    });

  return {
    ok: true,
    message: "Scanner iniciado.",
    status: getScannerStatus(),
  };
}

function stopScanner() {
  state.scannerStopRequested = true;
  state.scannerToken += 1;
  state.scannerRunning = false;
  state.scanPhase = "stopped";
  logMessage("scanner parado");

  return {
    ok: true,
    message: "Scanner parado.",
    status: getScannerStatus(),
  };
}

function getScannerStatus() {
  return {
    running: state.scannerRunning,
    scanIntervalSeconds: SCAN_INTERVAL_SECONDS,
    minProfitPercent: MIN_PROFIT_PERCENT,
    minProfitBrl: MIN_PROFIT_BRL,
    marketFee: MARKET_FEE,
    lastScanAt: state.lastScanAt,
    lastSuccessAt: state.lastSuccessAt,
    lastError: state.lastError,
    dataSource: state.dataSource,
    collectionsAnalyzed: state.collectionsAnalyzed,
    collectionsProcessed: state.collectionsProcessed,
    scanPhase: state.scanPhase,
    opportunitiesFound: state.opportunities.length,
    latestAlerts: state.latestAlerts,
    recentLogs: state.logs.slice(-20),
  };
}

async function runScannerLoop(activeToken) {
  while (!state.scannerStopRequested && state.scannerToken === activeToken) {
    state.lastScanAt = new Date().toISOString();
    state.lastError = null;
    state.scanPhase = "fetching";

    try {
      const scanResult = await executeSingleScan();
      state.lastSuccessAt = new Date().toISOString();
      state.dataSource = scanResult.source;
      state.scanPhase = "waiting";
    } catch (error) {
      state.lastError = error.message;
      state.scanPhase = "error";
      logMessage(`falha no ciclo de scan: ${error.message}`);
    }

    if (state.scannerStopRequested || state.scannerToken !== activeToken) {
      break;
    }

    await delay(SCAN_INTERVAL_SECONDS * 1000);
  }
}

async function executeSingleScan() {
  logMessage("buscando skins");
  state.collectionsProcessed = 0;
  state.latestAlerts = [];
  state.opportunities = [];

  const dataset = await getDataset();
  const normalizedSkins = normalizeDataset(dataset.items);

  logMessage(`agrupando por colecao (${normalizedSkins.length} skins validas)`);

  const collections = groupByCollection(normalizedSkins);
  const opportunities = [];
  const newAlerts = [];

  logMessage(`testando trade ups (${collections.size} colecoes)`);
  state.collectionsAnalyzed = collections.size;
  state.scanPhase = "scanning";

  for (const [collectionKey, skins] of collections.entries()) {
    const collectionOpportunities = scanCollectionTradeups(collectionKey, skins);
    for (const item of collectionOpportunities) {
      if (item.expectedProfit >= MIN_PROFIT_BRL && item.roiPercent >= 0) {
        opportunities.push(item);
        if (!state.knownOpportunityIds.has(item.id)) {
          state.knownOpportunityIds.add(item.id);
          newAlerts.push(item);
          printProfitAlert(item);
        }
      }
    }

    opportunities.sort((a, b) => b.roiPercent - a.roiPercent);
    state.opportunities = opportunities.slice(0, OUTPUT_LIMIT);
    state.latestAlerts = newAlerts.map(formatAlertPayload);
    state.collectionsProcessed += 1;
  }

  opportunities.sort((a, b) => b.roiPercent - a.roiPercent);
  state.opportunities = opportunities.slice(0, OUTPUT_LIMIT);
  state.latestAlerts = newAlerts.map(formatAlertPayload);

  if (newAlerts.length) {
    logMessage(`oportunidades encontradas: ${newAlerts.length}`);
  } else {
    logMessage("nenhuma nova oportunidade acima do lucro minimo encontrada");
  }

  return {
    source: dataset.source,
    totalCollections: collections.size,
    opportunitiesFound: opportunities.length,
  };
}

async function getDataset() {
  const collectionsData = await getCollectionsCatalog();
  const priceInputs = extractPriceCandidates(collectionsData.items);
  const pricedItems = await hydratePrices(priceInputs);

  const merged = collectionsData.items.map((item) => {
    const key = buildPriceCacheKey(item.baseName, item.wear);
    const cachedPrice = pricedItems.get(key);

    return {
      ...item,
      price: cachedPrice?.price ?? item.price ?? null,
      priceSource: cachedPrice?.source ?? item.priceSource ?? null,
    };
  });

  const hasEnoughRealData = merged.some((item) => item.price != null) && collectionsData.source !== "mock";
  if (hasEnoughRealData) {
    return {
      source: collectionsData.source,
      items: merged,
    };
  }

  logMessage("api indisponivel ou sem dados suficientes, usando mock local");
  return {
    source: "mock",
    items: getMockItems(),
  };
}

async function getCollectionsCatalog() {
  const now = Date.now();
  if (cache.collections.data && now - cache.collections.updatedAt < COLLECTION_CACHE_TTL_MS) {
    return cache.collections.data;
  }

  if (!API_KEY) {
    const mock = { source: "mock", items: getMockItems() };
    cache.collections = { updatedAt: now, data: mock, source: "mock" };
    return mock;
  }

  try {
    const response = await fetch(
      `https://www.steamwebapi.com/steam/api/cs/collections?key=${encodeURIComponent(API_KEY)}&format=json&pretty=0`
    );

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const payload = await response.json();
    const items = normalizeCollectionsPayload(payload);
    const source = { source: "steamwebapi", items };
    cache.collections = { updatedAt: now, data: source, source: "steamwebapi" };
    return source;
  } catch (error) {
    logMessage(`falha ao consultar colecoes: ${error.message}`);
    const fallback = { source: "mock", items: getMockItems() };
    cache.collections = { updatedAt: now, data: fallback, source: "mock" };
    return fallback;
  }
}

async function hydratePrices(items) {
  const result = new Map();

  for (const item of items) {
    const cacheKey = buildPriceCacheKey(item.baseName, item.wear);
    const cached = cache.pricesByMarketHashName.get(cacheKey);

    if (cached && Date.now() - cached.updatedAt < CACHE_TTL_MS) {
      result.set(cacheKey, cached);
      continue;
    }

    if (!API_KEY) {
      continue;
    }

    const marketHashName = buildMarketHashName(item.baseName, item.wear);

    try {
      const response = await fetch(
        `https://www.steamwebapi.com/steam/api/item?key=${encodeURIComponent(API_KEY)}&market_hash_name=${encodeURIComponent(marketHashName)}&currency=BRL&production=1`
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const payload = await response.json();
      const extracted = extractPrice(payload);
      const hydrated = {
        price: extracted.price,
        source: extracted.source,
        updatedAt: Date.now(),
      };

      cache.pricesByMarketHashName.set(cacheKey, hydrated);
      result.set(cacheKey, hydrated);
    } catch (error) {
      cache.pricesByMarketHashName.set(cacheKey, {
        price: null,
        source: `error:${error.message}`,
        updatedAt: Date.now(),
      });
    }
  }

  return result;
}

function normalizeCollectionsPayload(payload) {
  const collections = findFirstArray([
    payload,
    payload?.collections,
    payload?.data,
    payload?.data?.collections,
  ]) || [];

  const normalizedItems = [];

  for (const collection of collections) {
    const collectionName = pickFirstString(collection?.name, collection?.title, collection?.slug);
    const collectionSlug = pickFirstString(collection?.slug, collection?.id, collection?.name);
    const rawItems = findFirstArray([
      collection?.items,
      collection?.skins,
      collection?.weapons,
      collection?.collection?.items,
      collection?.data?.items,
    ]) || [];

    for (const rawItem of rawItems) {
      const entries = expandItemByWear(rawItem, { collectionName, collectionSlug });
      normalizedItems.push(...entries);
    }
  }

  return normalizedItems.length ? normalizedItems : getMockItems();
}

function expandItemByWear(rawItem, { collectionName, collectionSlug }) {
  const rarity = normalizeRarity(
    pickFirstString(
      rawItem?.rarity,
      rawItem?.rarity_name,
      rawItem?.item_rarity,
      rawItem?.grade,
      rawItem?.weapon_rarity
    )
  );

  const baseName = stripWearSuffix(
    pickFirstString(
      rawItem?.market_hash_name,
      rawItem?.marketHashName,
      rawItem?.full_name,
      rawItem?.name
    ) || ""
  );

  if (!collectionName || !rarity || !baseName) {
    return [];
  }

  if (isIgnoredItem(baseName)) {
    return [];
  }

  const wears = extractWears(rawItem);
  const priceByWear = extractEmbeddedPrices(rawItem);

  return wears.map((wear) => ({
    collectionName,
    collectionSlug,
    rarity,
    wear,
    baseName,
    price: priceByWear.get(wear) ?? null,
    priceSource: priceByWear.get(wear) != null ? "embedded" : null,
  }));
}

function extractEmbeddedPrices(rawItem) {
  const map = new Map();

  const directPrice = extractPrice(rawItem).price;
  const directWear = normalizeWear(rawItem?.wear || rawItem?.condition);
  if (directPrice != null && directWear) {
    map.set(directWear, directPrice);
  }

  const variants = findFirstArray([rawItem?.variants, rawItem?.wairs, rawItem?.wears, rawItem?.conditions]) || [];
  for (const variant of variants) {
    const wear = normalizeWear(variant?.wear || variant?.condition || variant?.name);
    const price = extractPrice(variant).price;
    if (wear && price != null) {
      map.set(wear, price);
    }
  }

  return map;
}

function extractWears(rawItem) {
  const set = new Set();

  const directWear = normalizeWear(rawItem?.wear || rawItem?.condition);
  if (directWear) {
    set.add(directWear);
  }

  const variants = findFirstArray([rawItem?.variants, rawItem?.wairs, rawItem?.wears, rawItem?.conditions]) || [];
  for (const variant of variants) {
    const wear = normalizeWear(variant?.wear || variant?.condition || variant?.name);
    if (wear) {
      set.add(wear);
    }
  }

  if (!set.size) {
    for (const wear of DEFAULT_WEAR_ORDER) {
      set.add(wear);
    }
  }

  return [...set];
}

function normalizeDataset(items) {
  return items
    .map((item) => ({
      collectionName: pickFirstString(item.collectionName, item.collection, item.collectionSlug),
      collectionSlug: pickFirstString(item.collectionSlug, item.collectionName, item.collection),
      rarity: normalizeRarity(item.rarity),
      wear: normalizeWear(item.wear),
      baseName: stripWearSuffix(item.baseName || item.name || ""),
      price: toNumber(item.price),
      priceSource: item.priceSource || null,
    }))
    .filter((item) => item.collectionName && item.collectionSlug && item.rarity && item.wear && item.baseName)
    .filter((item) => !isIgnoredItem(item.baseName))
    .filter((item) => item.price != null);
}

function groupByCollection(items) {
  const map = new Map();

  for (const item of items) {
    const key = item.collectionSlug;
    if (!map.has(key)) {
      map.set(key, []);
    }
    map.get(key).push(item);
  }

  return map;
}

function scanCollectionTradeups(collectionKey, skins) {
  const sourceRarity = "Mil-Spec Grade";
  const targetRarity = getNextRarity(sourceRarity);

  const sourceItems = skins.filter((item) => item.rarity === sourceRarity);
  const targetItems = skins.filter((item) => item.rarity === targetRarity);

  if (sourceItems.length < 10 || !targetItems.length) {
    return [];
  }

  const opportunities = [];
  const wears = [...new Set(sourceItems.map((item) => item.wear))];

  for (const wear of wears) {
    const wearInputs = sourceItems.filter((item) => item.wear === wear).sort((a, b) => a.price - b.price);
    const wearOutputs = targetItems.filter((item) => item.wear === wear).sort((a, b) => a.price - b.price);

    if (wearInputs.length < 10 || !wearOutputs.length) {
      continue;
    }

    const combinations = buildCandidateCombinations(wearInputs);
    for (const combination of combinations) {
      const outputs = analyzeOutputs(wearOutputs, combination);
      if (!outputs) {
        continue;
      }

      const opportunity = buildOpportunity({
        collectionKey,
        wear,
        combination,
        outputs,
      });

      opportunities.push(opportunity);
    }
  }

  return opportunities;
}

function buildCandidateCombinations(inputs) {
  const cheapestTen = inputs.slice(0, 10);
  const uniqueCheapest = dedupeBy(inputs.slice(0, 5), (item) => item.baseName);
  const combinations = [];

  if (cheapestTen.length === 10) {
    combinations.push(cheapestTen);
  }

  for (const item of uniqueCheapest) {
    combinations.push(Array.from({ length: 10 }, () => item));
  }

  for (let firstIndex = 0; firstIndex < uniqueCheapest.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < uniqueCheapest.length; secondIndex += 1) {
      const first = uniqueCheapest[firstIndex];
      const second = uniqueCheapest[secondIndex];
      combinations.push([
        ...Array.from({ length: 5 }, () => first),
        ...Array.from({ length: 5 }, () => second),
      ]);
      combinations.push([
        ...Array.from({ length: 7 }, () => first),
        ...Array.from({ length: 3 }, () => second),
      ]);
    }
  }

  return dedupeBy(combinations, (combo) =>
    combo
      .map((item) => item.baseName)
      .sort()
      .join("|")
  );
}

function analyzeOutputs(outputs, combination) {
  if (!outputs.length) {
    return null;
  }

  const totalCost = round2(combination.reduce((sum, item) => sum + item.price, 0));
  const byNameCount = new Map();

  for (const item of combination) {
    byNameCount.set(item.baseName, (byNameCount.get(item.baseName) || 0) + 1);
  }

  const outputProbability = round4(1 / outputs.length);
  const analyzedOutputs = outputs.map((item) => {
    const netSaleValue = round2(item.price * (1 - MARKET_FEE));
    const profitValue = round2(netSaleValue - totalCost);
    return {
      name: buildMarketHashName(item.baseName, item.wear),
      price: item.price,
      netSaleValue,
      profitValue,
      probability: outputProbability,
      profitable: profitValue > 0,
    };
  });

  const expectedNetValue = round2(
    analyzedOutputs.reduce((sum, item) => sum + item.netSaleValue * item.probability, 0)
  );
  const expectedProfit = round2(expectedNetValue - totalCost);
  const roiPercent = round2((expectedProfit / totalCost) * 100);
  const profitChancePercent = round2(
    analyzedOutputs.filter((item) => item.profitable).reduce((sum, item) => sum + item.probability, 0) * 100
  );

  return {
    inputs: combination,
    inputsSummary: [...byNameCount.entries()].map(([name, count]) => ({
      name: buildMarketHashName(name, combination[0].wear),
      count,
      unitPrice: findFirst(combination, (item) => item.baseName === name)?.price ?? null,
    })),
    outputs: analyzedOutputs,
    totalCost,
    expectedNetValue,
    expectedProfit,
    roiPercent,
    profitChancePercent,
  };
}

function buildOpportunity({ collectionKey, wear, combination, outputs }) {
  const collectionName = combination[0]?.collectionName || collectionKey;
  const id = [
    collectionKey,
    wear,
    outputs.inputsSummary.map((entry) => `${entry.name}x${entry.count}`).join(","),
  ].join("::");

  return {
    id,
    collection: collectionName,
    collectionSlug: collectionKey,
    wear,
    sourceRarity: "Mil-Spec Grade",
    targetRarity: "Restricted",
    totalCost: outputs.totalCost,
    expectedNetValue: outputs.expectedNetValue,
    expectedProfit: outputs.expectedProfit,
    roiPercent: outputs.roiPercent,
    profitChancePercent: outputs.profitChancePercent,
    inputs: outputs.inputsSummary,
    possibleOutputs: outputs.outputs,
    alertMessage: buildAlertMessage({
      collectionName,
      totalCost: outputs.totalCost,
      expectedProfit: outputs.expectedProfit,
      roiPercent: outputs.roiPercent,
      profitChancePercent: outputs.profitChancePercent,
      inputs: outputs.inputsSummary,
      outputs: outputs.outputs,
    }),
    foundAt: new Date().toISOString(),
  };
}

function buildAlertMessage({ collectionName, totalCost, expectedProfit, roiPercent, profitChancePercent, inputs, outputs }) {
  return [
    "OPORTUNIDADE ENCONTRADA!",
    `Colecao: ${collectionName}`,
    `Custo: ${formatCurrency(totalCost)}`,
    `Lucro esperado: ${formatCurrency(expectedProfit)}`,
    `ROI: ${roiPercent.toFixed(2)}%`,
    `Chance de profit: ${profitChancePercent.toFixed(2)}%`,
    `Entradas: ${inputs.map((item) => `${item.count}x ${item.name}`).join(", ")}`,
    `Possiveis saidas: ${outputs.map((item) => item.name).join(", ")}`,
  ].join("\n");
}

function formatAlertPayload(opportunity) {
  return {
    id: opportunity.id,
    message: opportunity.alertMessage,
    foundAt: opportunity.foundAt,
  };
}

function printProfitAlert(opportunity) {
  const line = `[PROFIT FOUND] Colecao: ${opportunity.collection} | Custo: ${formatCurrency(opportunity.totalCost)} | Lucro: ${formatCurrency(opportunity.expectedProfit)} | ROI: ${opportunity.roiPercent.toFixed(2)}%`;
  console.log(line);
}

function extractPriceCandidates(items) {
  const map = new Map();

  for (const item of items) {
    const key = buildPriceCacheKey(item.baseName, item.wear);
    if (!map.has(key)) {
      map.set(key, {
        baseName: item.baseName,
        wear: item.wear,
      });
    }
  }

  return [...map.values()];
}

function getMockItems() {
  const mock = [];
  const collections = [
    {
      name: "The Mock Inferno Collection",
      slug: "the-mock-inferno-collection",
      milspec: [
        { name: "MP7 | Fade Test", prices: { "Field-Tested": 4.1, "Minimal Wear": 4.8 } },
        { name: "MAG-7 | Ember Test", prices: { "Field-Tested": 4.2, "Minimal Wear": 4.9 } },
        { name: "Galil AR | Brass Test", prices: { "Field-Tested": 4.3, "Minimal Wear": 5.1 } },
        { name: "P250 | Blaze Test", prices: { "Field-Tested": 4.4, "Minimal Wear": 5.2 } },
        { name: "MAC-10 | Ash Test", prices: { "Field-Tested": 4.45, "Minimal Wear": 5.3 } },
        { name: "UMP-45 | Alloy Test", prices: { "Field-Tested": 4.5, "Minimal Wear": 5.4 } },
        { name: "FAMAS | Heat Test", prices: { "Field-Tested": 4.55, "Minimal Wear": 5.5 } },
        { name: "Nova | Rust Test", prices: { "Field-Tested": 4.6, "Minimal Wear": 5.6 } },
        { name: "Glock-18 | Pulse Test", prices: { "Field-Tested": 4.65, "Minimal Wear": 5.7 } },
        { name: "Five-SeveN | Copper Test", prices: { "Field-Tested": 4.7, "Minimal Wear": 5.8 } },
      ],
      restricted: [
        { name: "M4A4 | Profit Mock", prices: { "Field-Tested": 62, "Minimal Wear": 71 } },
        { name: "AK-47 | Ember Mock", prices: { "Field-Tested": 49, "Minimal Wear": 59 } },
        { name: "USP-S | Market Mock", prices: { "Field-Tested": 44, "Minimal Wear": 52 } },
      ],
    },
    {
      name: "The Mock Mirage Collection",
      slug: "the-mock-mirage-collection",
      milspec: [
        { name: "MP9 | Sand Test", prices: { "Field-Tested": 3.9 } },
        { name: "SG 553 | Cream Test", prices: { "Field-Tested": 4.0 } },
        { name: "Tec-9 | Heat Test", prices: { "Field-Tested": 4.05 } },
        { name: "AUG | Mesh Test", prices: { "Field-Tested": 4.1 } },
        { name: "CZ75-Auto | Wire Test", prices: { "Field-Tested": 4.15 } },
        { name: "PP-Bizon | Graph Test", prices: { "Field-Tested": 4.2 } },
        { name: "XM1014 | Dust Test", prices: { "Field-Tested": 4.22 } },
        { name: "Sawed-Off | Sand Test", prices: { "Field-Tested": 4.28 } },
        { name: "P90 | Bronze Test", prices: { "Field-Tested": 4.3 } },
        { name: "Dual Berettas | Dune Test", prices: { "Field-Tested": 4.35 } },
      ],
      restricted: [
        { name: "Desert Eagle | Mockfire", prices: { "Field-Tested": 38 } },
        { name: "AWP | Mock Strike", prices: { "Field-Tested": 41 } },
      ],
    },
  ];

  for (const collection of collections) {
    for (const entry of collection.milspec) {
      for (const [wear, price] of Object.entries(entry.prices)) {
        mock.push({
          collectionName: collection.name,
          collectionSlug: collection.slug,
          rarity: "Mil-Spec Grade",
          wear,
          baseName: entry.name,
          price,
          priceSource: "mock",
        });
      }
    }

    for (const entry of collection.restricted) {
      for (const [wear, price] of Object.entries(entry.prices)) {
        mock.push({
          collectionName: collection.name,
          collectionSlug: collection.slug,
          rarity: "Restricted",
          wear,
          baseName: entry.name,
          price,
          priceSource: "mock",
        });
      }
    }
  }

  return mock;
}

function isIgnoredItem(name) {
  const normalized = name.toLowerCase();
  return normalized.includes("stattrak") || normalized.includes("souvenir");
}

function normalizeWear(value) {
  if (!value) {
    return null;
  }

  const normalized = String(value).trim().toLowerCase();
  const aliases = {
    fn: "Factory New",
    "factory new": "Factory New",
    mw: "Minimal Wear",
    "minimal wear": "Minimal Wear",
    ft: "Field-Tested",
    "field-tested": "Field-Tested",
    "field tested": "Field-Tested",
    ww: "Well-Worn",
    "well-worn": "Well-Worn",
    "well worn": "Well-Worn",
    bs: "Battle-Scarred",
    "battle-scarred": "Battle-Scarred",
    "battle scarred": "Battle-Scarred",
  };

  return aliases[normalized] || null;
}

function normalizeRarity(value) {
  if (!value) {
    return null;
  }

  const normalized = String(value).trim().toLowerCase();
  return RARITY_ALIASES[normalized] || RARITY_ORDER.find((rarity) => rarity.toLowerCase() === normalized) || null;
}

function getNextRarity(rarity) {
  const index = RARITY_ORDER.indexOf(rarity);
  return index >= 0 ? RARITY_ORDER[index + 1] || null : null;
}

function extractPrice(itemPayload) {
  const candidates = [
    { value: itemPayload?.pricelatest, source: "pricelatest" },
    { value: itemPayload?.pricereal, source: "pricereal" },
    { value: itemPayload?.pricelatestsell, source: "pricelatestsell" },
    { value: itemPayload?.price, source: "price" },
    { value: itemPayload?.item?.pricelatest, source: "item.pricelatest" },
    { value: itemPayload?.item?.pricereal, source: "item.pricereal" },
    { value: itemPayload?.item?.pricelatestsell, source: "item.pricelatestsell" },
  ];

  for (const candidate of candidates) {
    const price = toNumber(candidate.value);
    if (price != null) {
      return {
        price,
        source: candidate.source,
      };
    }
  }

  return {
    price: null,
    source: null,
  };
}

function buildMarketHashName(baseName, wear) {
  if (baseName.includes("(") && baseName.includes(")")) {
    return baseName;
  }

  return `${baseName} (${wear})`;
}

function buildPriceCacheKey(baseName, wear) {
  return `${baseName}::${wear}`;
}

function stripWearSuffix(name) {
  return String(name).replace(/\s+\((Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)$/i, "");
}

function findFirstArray(candidates) {
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }

  return null;
}

function pickFirstString(...values) {
  return values.find((value) => typeof value === "string" && value.trim()) || null;
}

function toNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return round2(value);
  }

  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.replace(/[^0-9.,-]/g, "").replace(",", ".");
  if (!normalized) {
    return null;
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? round2(parsed) : null;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function formatCurrency(value) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

function dedupeBy(items, getKey) {
  const map = new Map();
  for (const item of items) {
    const key = getKey(item);
    if (!map.has(key)) {
      map.set(key, item);
    }
  }
  return [...map.values()];
}

function findFirst(items, predicate) {
  for (const item of items) {
    if (predicate(item)) {
      return item;
    }
  }
  return null;
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function serveStaticFile(res, filePath, contentType) {
  if (!fs.existsSync(filePath)) {
    return sendJson(res, 404, { error: "Arquivo nao encontrado." });
  }

  res.writeHead(200, { "Content-Type": contentType });
  res.end(fs.readFileSync(filePath));
}

function getContentType(filePath) {
  if (filePath.endsWith(".css")) {
    return "text/css; charset=utf-8";
  }
  if (filePath.endsWith(".js")) {
    return "application/javascript; charset=utf-8";
  }
  return "text/plain; charset=utf-8";
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload, null, 2));
}

function logMessage(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  state.logs.push(line);
  if (state.logs.length > 200) {
    state.logs.shift();
  }
  console.log(line);
}

function loadEnvFile() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) {
    return;
  }

  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();

    if (key && process.env[key] == null) {
      process.env[key] = value;
    }
  }
}
