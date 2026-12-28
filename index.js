const { AristonClient, isTruthy } = require("./client");
const { parseConsumption } = require("./consumption");
const { dataDir } = require("./storage");

// Water-heater operating modes per API variant. Values follow the reverse-
// engineered Ariston NET Velis API:
//   Lydos (sePlantData):  iMemory=1, Green=2, Program=6, Boost=7
//   Evo / Lux (medPlantData): Program=5, Boost=9
//   other variants fall back to Program=5.
const MODES = {
  sePlantData: { imemory: 1, green: 2, program: 6, boost: 7 },
  medPlantData: { program: 5, boost: 9 },
};

function currentMaxTemp() {
  return cached && cached.green ? Math.min(maxTemp, maxTempGreen) : maxTemp;
}

function modeValues(variant) {
  return MODES[variant] || { program: 5 };
}

// Describes a probed account: how many devices its plant list holds.
async function probeAccount(probe) {
  const plants = await probe.listPlants();
  const count = Array.isArray(plants) ? plants.length : 0;
  return `Signed in — ${count} device${count === 1 ? "" : "s"}`;
}

function probeClient(username, password) {
  return new AristonClient({
    username,
    password,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    cacheDir: dataDir(),
  });
}

let client = null;
let deviceId = null;
let pollTimer = null;
let retryTimer = null;
let refreshTimer = null;
let refreshInFlight = null;
let consecutiveFailures = 0;
let config = {};
let debug = false;
let minTemp = 40;
let maxTemp = 65;
let maxTempGreen = 53;
function defaultCached() {
  return {
    on: false,
    temperature: null,
    target_temp: null,
    heating_state: null,
    mode: null,
    lastMode: null,
    boost: false,
    imemory: false,
    green: false,
    avShw: null,
    maxAvShw: null,
    energy: null,
    month_to_date_kwh: null,
  };
}
let cached = defaultCached();
let hasShowers = false;
let hasConsumption = false;
let apiRef = null;
let log = null;

// Registration bookkeeping — the UI descriptor and capabilities depend on the
// discovered variant, so we re-register once the variant is known and whenever
// the device starts reporting available-showers or consumption data.
let registeredVariant = null;
let registeredForShowers = false;
let registeredForConsumption = false;

// Polling state
let plantId = null;
let variant = null;
let wheType = null;
let pollInterval = 1800;

function buildCapabilities() {
  const caps = ["on", "target_temp", "heating_state", "mode"];
  const m = modeValues(variant);
  if (m.boost !== undefined) caps.push("boost");
  if (m.imemory !== undefined) caps.push("imemory");
  if (m.green !== undefined) caps.push("green");
  if (hasConsumption) caps.push("energy");
  return caps;
}

// Plain-language mode name for the read-only status row. The numeric `mode`
// itself is never shown: the toggles below already say which mode is on, and a
// bare number ("Mode 1") means nothing to a non-technical user.
function modeLabel(mode, m) {
  if (mode === m.boost) return "Boost (fast heating)";
  if (mode === m.imemory) return "Comfort";
  if (mode === m.green) return "Eco";
  if (mode === m.program) return "Programmed";
  return "";
}

// Declarative UI descriptor — instructs the mobile app how to render the
// device-detail controls. The app renders this generically (no Ariston-specific
// UI code), so any plugin can adopt the same mechanism. Labels stay
// plain-language: the vendor's own mode names (iMemory/Green) are jargon to
// anyone who just wants hot water.
function buildDescriptor() {
  const m = modeValues(variant);
  const rows = [
    {
      type: "value",
      key: "temperature",
      label: "Temperature",
      unit: "celsius",
    },
    { type: "value", key: "mode_label", label: "Mode", format: "raw" },
    { type: "toggle", key: "on", label: "Power" },
  ];
  if (hasShowers) {
    rows.push({
      type: "value",
      key: "available_showers",
      label: "Showers ready",
      format: "count/max",
      secondary_key: "max_showers",
    });
  }
  rows.push({
    type: "stepper",
    key: "target_temp",
    label: "Setpoint",
    min_key: "min_target_temp",
    max_key: "max_target_temp",
    step: 0.5,
    unit: "celsius",
  });
  if (m.boost !== undefined) rows.push({ type: "toggle", key: "boost", label: "Boost" });
  if (m.imemory !== undefined) rows.push({ type: "toggle", key: "imemory", label: "Comfort" });
  if (m.green !== undefined) rows.push({ type: "toggle", key: "green", label: "Eco" });
  if (hasConsumption) {
    rows.push({
      type: "value",
      key: "month_to_date_kwh",
      label: "This month",
      unit: "kWh",
    });
  }
  return { sections: [{ title: "Water heater", rows }] };
}

function currentStateSnapshot() {
  const state = {
    on: !!cached.on,
    heating_state: cached.heating_state ?? 0,
    temperature: cached.temperature ?? 0,
    target_temp: cached.target_temp ?? minTemp,
    min_target_temp: minTemp,
    max_target_temp: currentMaxTemp(),
    mode: cached.mode ?? 0,
    mode_label: modeLabel(cached.mode ?? 0, modeValues(variant)),
    boost: !!cached.boost,
    imemory: !!cached.imemory,
    green: !!cached.green,
  };
  if (hasShowers) {
    state.available_showers = cached.avShw ?? 0;
    state.max_showers = cached.maxAvShw ?? 0;
  }
  if (hasConsumption) {
    state.energy = cached.energy ?? 0;
    state.month_to_date_kwh = cached.month_to_date_kwh ?? 0;
  }
  return state;
}

function registerDevice() {
  apiRef.registerDevice({
    id: deviceId,
    name: config.name || "Ariston Heater",
    type: "water_heater",
    capabilities: buildCapabilities(),
    state: currentStateSnapshot(),
    metadata: { ui: buildDescriptor(), icon: "thermostat" },
  });
  // Clear legacy state keys the hub preserved when the plugin stopped sending
  // them: boolean `power` (now `on`, and reserved for watts) and `smart`
  // (moved to the Adaptive Water Heater intelligence). Leftover keys render as
  // raw rows in the app and mislead its device heuristics.
  apiRef.updateDeviceState(deviceId, { _remove_state: ["power", "smart"] });
}

function syncRegistration() {
  const needShowers = hasShowers && !registeredForShowers;
  const needConsumption = hasConsumption && !registeredForConsumption;
  if (variant !== registeredVariant || needShowers || needConsumption) {
    registeredVariant = variant;
    registeredForShowers = hasShowers;
    registeredForConsumption = hasConsumption;
    registerDevice();
  }
}

let restartTimer = null;

function scheduleRestart() {
  if (!config || !apiRef) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    try {
      module.exports.stop();
      module.exports.start(config, apiRef);
    } catch (e) {
      log && log("error", `Ariston restart after sign-in failed: ${e.message}`);
    }
  }, 500);
  restartTimer.unref();
}

function applyConfig(cfg) {
  minTemp = Math.max(1, Number(cfg.minTemp ?? 40));
  maxTemp = Math.max(minTemp + 1, Number(cfg.maxTemp ?? 65));
  maxTempGreen = Math.max(minTemp + 1, Number(cfg.maxTempGreen ?? 53));
  pollInterval = Math.max(300, Number(cfg.pollInterval) || 1800);
  debug = !!cfg.debug;

  const seed = "ariston-heater-" + (cfg.gateway || cfg.username);
  deviceId = seed;

  client = new AristonClient({
    username: cfg.username,
    password: cfg.password,
    log: {
      info: (m) => log("info", m),
      warn: (m) => log("warn", m),
      error: (m) => log("error", m),
      debug: (m) => {
        if (debug) log("debug", m);
      },
    },
    debug,
    cacheDir: dataDir(),
  });
}

module.exports = {
  start(cfg, api) {
    config = cfg;
    apiRef = api;
    log = (level, msg) => api.log(level, `[Ariston] ${msg}`);

    applyConfig(cfg);

    // Setup-time connection test: signs in with the config the plugin holds and
    // counts the account's plants. A wrong password (or a 2FA-gated account) is
    // reported here with the vendor's own words instead of a later "no devices".
    api.onAction(async (action, params = {}) => {
      if (action === "ariston.status") {
        if (plantId && variant) return { state: "linked", deviceCount: 1 };
        return { state: "waiting" };
      }
      if (action === "ariston.login") {
        const username = String(params.username || "").trim();
        const password = String(params.password || "");
        if (!username || !password) {
          return { ok: false, message: "Enter your Ariston NET email and password, then tap Sign in." };
        }
        const probe = probeClient(username, password);
        try {
          await probe.init();
          const summary = await probeAccount(probe);
          scheduleRestart();
          return { ok: true, message: `${summary} found.` };
        } catch (err) {
          return { ok: false, message: `Ariston sign-in failed: ${err.message || err}` };
        }
      }
      if (action !== "testConfig") return undefined;
      const testCfg = api.getConfig();
      if (!testCfg.username || !testCfg.password) {
        return { ok: false, message: "Enter your Ariston NET email and password first." };
      }
      const probe = probeClient(testCfg.username, testCfg.password);
      try {
        return { ok: true, message: await probeAccount(probe) };
      } catch (err) {
        return { ok: false, message: err.message || String(err) };
      }
    });

    api.onCommand((id, key, value) => {
      if (id !== deviceId) return;
      switch (key) {
        case "target_temp":
          setTargetTemp(Number(value));
          break;
        case "on":
          setPower(isTruthy(value));
          break;
        case "boost":
          setModeToggle("boost", isTruthy(value));
          break;
        case "imemory":
          setModeToggle("imemory", isTruthy(value));
          break;
        case "green":
          setModeToggle("green", isTruthy(value));
          break;
        case "mode":
          setMode(Number(value));
          break;
      }
    });

    // Register immediately so the device shows up even if cloud init fails;
    // the variant-aware capabilities + UI descriptor are applied once the
    // variant is discovered (syncRegistration in initialize).
    registerDevice();

    initialize();
  },

  setConfig(cfg) {
    config = cfg;

    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    stopPollTimer();

    consecutiveFailures = 0;
    refreshInFlight = null;
    plantId = null;
    variant = null;
    wheType = null;
    hasShowers = false;
    hasConsumption = false;
    registeredVariant = null;
    registeredForShowers = false;
    registeredForConsumption = false;
    cached = defaultCached();

    applyConfig(cfg);
    registerDevice();
    initialize();
  },

  stop() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    stopPollTimer();
    refreshInFlight = null;
    client = null;
  },
};

// --- Poll Timer ---

function stopPollTimer() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPollTimer() {
  if (!plantId || !variant) return;
  stopPollTimer();
  pollTimer = setInterval(() => refresh(plantId, variant), pollInterval * 1000);
  pollTimer.unref();
}

// --- Core Logic ---

async function initialize() {
  try {
    log("info", "Initializing Ariston connection...");
    await client.init();
    await client.login();
    log("info", "Login successful");

    plantId = config.gateway || null;
    if (!plantId) {
      plantId = await client.discoverPlantId();
      if (!plantId) throw new Error("No Ariston device found");
      log("info", "Discovered device: " + plantId);
    }

    variant = await client.discoverVariant(plantId);
    log("info", "Using variant: " + variant);

    try {
      const plant = await client.findPlant(plantId);
      wheType = plant ? Number(plant.wheType) : null;
    } catch (e) {
      if (debug) log("debug", "Plant info unavailable: " + (e.message || e));
    }

    // Re-register with the variant-aware capabilities + UI descriptor.
    syncRegistration();

    await refresh(plantId, variant);
    startPollTimer();
    log("info", "Device ready (poll " + pollInterval + "s)");
  } catch (e) {
    log("error", "Initialization failed: " + e.message);
    retryTimer = setTimeout(() => initialize(), 60000);
  }
}

async function refresh(plantId, variant) {
  if (!plantId || !variant) return;
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const data = await client.getPlantData(plantId, variant);
      if (data) {
        if (debug) log("debug", "Plant data: " + JSON.stringify(data));
        updateState(data);
        consecutiveFailures = 0;
        await refreshConsumption(plantId);
      } else {
        consecutiveFailures++;
        log(
          "warn",
          "Failed to get data (attempt " + consecutiveFailures + ")",
        );
      }
    } catch (e) {
      consecutiveFailures++;
      log("warn", "Refresh error: " + (e.message || e));

      // If a session gets stuck (e.g. stale/desynced token that hangs instead
      // of cleanly returning 401), retrying the same session forever never
      // recovers. After a few consecutive failures, force a full re-login +
      // re-discovery instead of looping indefinitely.
      const HARD_RESET_THRESHOLD = 3;
      if (consecutiveFailures >= HARD_RESET_THRESHOLD) {
        log(
          "warn",
          "Too many consecutive failures (" +
            consecutiveFailures +
            ") — forcing re-login and re-init",
        );
        consecutiveFailures = 0;
        stopPollTimer();
        refreshInFlight = null;
        initialize();
        return;
      }

      const backoff = Math.min(300, 30 * consecutiveFailures);
      log("info", "Backing off for " + backoff + "s");
      await new Promise((r) => setTimeout(r, backoff * 1000));
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function refreshConsumption(plantId) {
  try {
    // Lydos Hybrid (2) and Nuos Split (4) report the heat-pump and resistor
    // electricity separately; the other water heaters report DHW total energy.
    const usages =
      wheType === 2 || wheType === 4 ? "DhwHeatingPumpElec%2CDhwResistorElec" : "Dhw";
    const sequences = await client.getConsumption(plantId, usages);
    if (sequences) updateConsumption(sequences);
  } catch (e) {
    // Consumption is supplementary: a failed report must not fail the poll.
    if (debug) log("debug", "Consumption fetch failed: " + (e.message || e));
  }
}

function updateConsumption(sequences) {
  const parsed = parseConsumption(sequences, new Date());
  // A zeroed series is the cloud's placeholder until it has genuine metering
  // data; publishing 0 would anchor the hub's energy baseline at 0 and make it
  // count the whole history as one day's consumption once data appears.
  if (parsed.lifetimeKwh <= 0) return;

  hasConsumption = true;
  const updates = {};
  if (cached.energy !== parsed.lifetimeKwh) {
    cached.energy = parsed.lifetimeKwh;
    updates.energy = parsed.lifetimeKwh;
  }
  if (cached.month_to_date_kwh !== parsed.monthToDateKwh) {
    cached.month_to_date_kwh = parsed.monthToDateKwh;
    updates.month_to_date_kwh = parsed.monthToDateKwh;
  }
  if (Object.keys(updates).length > 0) {
    apiRef.updateDeviceState(deviceId, updates);
  }
  syncRegistration();
}

function updateState(data) {
  const updates = {};
  const m = modeValues(variant);

  if (typeof data.currentTemp === "number" && data.currentTemp > 0) {
    cached.temperature = data.currentTemp;
    updates.temperature = data.currentTemp;
  }

  if (typeof data.targetTemp === "number" && data.targetTemp > 0) {
    cached.target_temp = Math.max(minTemp, Math.min(currentMaxTemp(), data.targetTemp));
    updates.target_temp = cached.target_temp;
  }

  // Accept boolean, numeric 1/0, or truthy/falsy for power state.
  // Power is the device's "switched on" flag, kept distinct from heating_state
  // (which tracks the heating element actually running — see heatReq below).
  if (data.on != null) {
    const nextOn = !!data.on;
    if (cached.on !== nextOn) {
      cached.on = nextOn;
      updates.on = nextOn;
    }
  }

  // Cloud reports `heatReq` when the heating element is actively running.
  // Surface the numeric `heating_state` form so the mobile dashboard's
  // predicate matches the documented thermostat contract.
  if (data.heatReq !== undefined && data.heatReq !== null) {
    const newHeating = !!data.heatReq;
    const newHeatingState = newHeating ? 1 : 0;
    if (cached.heating_state !== newHeatingState) {
      cached.heating_state = newHeatingState;
      updates.heating_state = newHeatingState;
    }
  }

  // Mode drives the Boost / Comfort / Eco toggles.
  const mode = data.mode !== undefined && data.mode !== null ? data.mode : cached.mode;
  if (mode !== cached.mode) {
    cached.mode = mode;
    if (cached.mode !== m.boost) cached.lastMode = cached.mode;
    cached.boost = mode === m.boost;
    cached.imemory = mode === m.imemory;
    cached.green = mode === m.green;
    updates.mode = mode;
    updates.mode_label = modeLabel(mode, m);
    updates.boost = cached.boost;
    updates.imemory = cached.imemory;
    updates.green = cached.green;
    // Green (eco) mode caps the target temperature at ~53°C on the device.
    updates.max_target_temp = currentMaxTemp();
    if (cached.green && cached.target_temp !== null && cached.target_temp > currentMaxTemp()) {
      cached.target_temp = currentMaxTemp();
      updates.target_temp = cached.target_temp;
    }
  } else if (data.boost !== undefined && data.boost !== null && !!data.boost !== cached.boost) {
    cached.boost = !!data.boost;
    updates.boost = cached.boost;
  }

  if (data.avShw !== undefined && data.maxAvShw !== undefined) {
    cached.avShw = data.avShw;
    cached.maxAvShw = data.maxAvShw;
    updates.available_showers = data.avShw;
    updates.max_showers = data.maxAvShw;
    hasShowers = true;
  }

  if (Object.keys(updates).length > 0) {
    apiRef.updateDeviceState(deviceId, updates);
  }

  syncRegistration();
}

async function setTargetTemp(newTemp) {
  if (!client) return;
  newTemp = Math.max(minTemp, Math.min(currentMaxTemp(), newTemp));
  const oldTemp = cached.target_temp || minTemp;
  log(
    "info",
    "Setting temperature: " + oldTemp + "C -> " + newTemp + "C",
  );

  await applyWithRollback(
    (pid, v) => client.setTemperature(pid, v, oldTemp, newTemp),
    () => {
      cached.target_temp = newTemp;
      apiRef.updateDeviceState(deviceId, { target_temp: newTemp });
    },
    (e) => {
      cached.target_temp = oldTemp;
      apiRef.updateDeviceState(deviceId, { target_temp: oldTemp });
      log(
        "error",
        e ? "Set temperature failed: " + e.message : "Failed to set temperature",
      );
    },
  );
}

async function setPower(on) {
  if (!client) return;
  log("info", "Setting power: " + (on ? "ON" : "OFF"));

  const prev = cached.on;

  await applyWithRollback(
    (pid, v) => client.setPower(pid, v, on),
    () => {
      cached.on = on;
      apiRef.updateDeviceState(deviceId, { on: cached.on });
    },
    (e) => {
      cached.on = prev;
      apiRef.updateDeviceState(deviceId, { on: prev });
      log("error", e ? "Set power failed: " + e.message : "Failed to set power");
    },
  );
}

// Turns one of the mode toggles on/off. iMemory / Green / Boost are mutually
// exclusive operating modes on the device: turning one on switches the mode;
// turning the active one off falls back to the previous/default mode.
async function setModeToggle(key, on) {
  const m = modeValues(variant);
  const target = m[key];
  if (target === undefined) {
    log("warn", "Variant " + variant + " does not support " + key);
    return;
  }
  if (on) {
    await setMode(target);
    return;
  }
  const fallback =
    cached.lastMode ?? (m.imemory ?? m.green ?? m.boost ?? m.program);
  const newMode = fallback === cached.mode ? (m.imemory ?? m.program) : fallback;
  await setMode(newMode);
}

async function setMode(newMode) {
  if (!client) return;
  log("info", "Setting mode: " + newMode);

  const prevMode = cached.mode;
  const m = modeValues(variant);

  await applyWithRollback(
    (pid, v) => client.setMode(pid, v, newMode),
    () => {
      syncModeFlags(newMode);
      if (cached.mode !== m.boost) cached.lastMode = cached.mode;
      // Green (eco) mode caps the target temperature at ~53°C.
      if (cached.green && cached.target_temp !== null && cached.target_temp > currentMaxTemp()) {
        cached.target_temp = currentMaxTemp();
      }
      apiRef.updateDeviceState(deviceId, {
        mode: newMode,
        mode_label: modeLabel(newMode, m),
        boost: cached.boost,
        imemory: cached.imemory,
        green: cached.green,
        max_target_temp: currentMaxTemp(),
        target_temp: cached.target_temp,
      });
    },
    (e) => {
      restoreMode(prevMode);
      log("error", e ? "Set mode failed: " + e.message : "Failed to set mode");
    },
  );
}

function syncModeFlags(mode) {
  const m = modeValues(variant);
  cached.mode = mode;
  cached.boost = mode === m.boost;
  cached.imemory = mode === m.imemory;
  cached.green = mode === m.green;
}

function restoreMode(mode) {
  syncModeFlags(mode);
  apiRef.updateDeviceState(deviceId, {
    mode: mode,
    mode_label: modeLabel(mode, modeValues(variant)),
    boost: cached.boost,
    imemory: cached.imemory,
    green: cached.green,
  });
}

async function applyWithRollback(fn, optimisticState, rollbackState) {
  optimisticState();
  try {
    // Every client setter signs in itself; initialize() resolved both ids.
    if (!plantId) throw new Error("Cannot resolve plant ID");
    if (!variant) throw new Error("Cannot resolve variant");

    const success = await fn(plantId, variant);
    if (success) {
      refreshTimer = setTimeout(() => {
        if (plantId && variant) refresh(plantId, variant);
      }, 5000);
    } else {
      rollbackState(null);
    }
  } catch (e) {
    rollbackState(e);
  }
}

