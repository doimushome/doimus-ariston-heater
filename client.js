const fs = require("fs");
const os = require("os");
const path = require("path");
const { VariantStorage } = require("./storage");
const { setTimeout } = require("timers/promises");

function sessionFile(cacheDir) {
  const dir = cacheDir || process.env.DOIMUS_DATA || path.join(os.homedir(), ".doimus");
  return path.join(dir, "doimus-ariston-session.json");
}

const API_BASE = "https://www.ariston-net.remotethermo.com/api/v2/";
const DEFAULT_TIMEOUT_MS = 30000;
const VARIANTS = [
  "sePlantData",
  "medPlantData",
  "slpPlantData",
  "onePlantData",
  "evoPlantData",
];

// The API may report a flag as true/1/"1"/"true"; a command may carry the
// same shapes.
function isTruthy(value) {
  return value == 1 || value === "true";
}

function ok(res) {
  return res.status >= 200 && res.status < 300;
}

class AristonClient {
  constructor(opts = {}) {
    this.username = opts.username;
    this.password = opts.password;
    this.log = opts.log || { info() {}, warn() {}, error() {}, debug() {} };
    this.debug = !!opts.debug;
    this.token = null;
    this.loginPromise = null;
    this.cacheDir = opts.cacheDir || null;

    this.storage = new VariantStorage(opts.cacheDir, this.log);
  }

  async init() {
    await this.storage.init();
    // Restore a cached session token so restarts do not need the password.
    try {
      const raw = JSON.parse(fs.readFileSync(sessionFile(this.cacheDir), "utf8"));
      if (raw && raw.token) this.token = raw.token;
    } catch (_) {
      /* no cached session */
    }
  }

  _saveSession() {
    if (!this.token) return;
    try {
      const file = sessionFile(this.cacheDir);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ token: this.token }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      this.log.warn(`Could not cache Ariston session: ${err.message}`);
    }
  }

  async _request(method, url, body, isRetry = false) {
    const headers = {
      "User-Agent": "okhttp/4.9.3",
      "Content-Type": "application/json",
    };
    if (this.token) headers["ar.authToken"] = this.token;

    const controller = new AbortController();
    const timeoutId = global.setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

    let res;
    try {
      res = await fetch(API_BASE + url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (e) {
      clearTimeout(timeoutId);
      if (e.name === "AbortError") {
        return { status: 0, statusText: "Timeout", data: null };
      }
      throw e;
    }
    clearTimeout(timeoutId);

    // The vendor rejects an expired token with 401, and on some paths with a
    // bare 405 instead. login() no-ops while a token is set, so without
    // treating both as a stale session a cached token from a previous run
    // loops forever without ever re-authenticating.
    if ((res.status === 401 || res.status === 405) && !isRetry && !url.includes("accounts/login")) {
      this.token = null;
      await this.login();
      return this._request(method, url, body, true);
    }

    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      // Response body is not JSON
    }
    return { status: res.status, statusText: res.statusText, data };
  }

  async login() {
    if (this.token) return;
    if (this.loginPromise) return this.loginPromise;
    this.loginPromise = (async () => {
      const res = await this._request("POST", "accounts/login", {
        usr: this.username,
        pwd: this.password,
        imp: false,
        notTrack: true,
        appInfo: {
          os: 2,
          appVer: "6.0.10.40276",
          appId: "com.remotethermo.aristonnet",
        },
      });
      if (res.status !== 200 || !res.data || !res.data.token) {
        this.token = null;
        this.loginPromise = null;
        const errMsg =
          (res.data && res.data.message) ||
          res.statusText ||
          String(res.status);
        throw new Error("Ariston login failed: " + errMsg);
      }
      this.token = res.data.token;
      this._saveSession();
      if (this.debug) this.log.debug("Ariston login successful");
      this.loginPromise = null;
    })();
    return this.loginPromise;
  }

  async listPlants() {
    await this.login();
    // velis/plants is the live plant list; velis/medPlants was retired by the
    // vendor (it now answers 404), so it is kept only as a fallback.
    for (const p of ["velis/plants", "velis/medPlants"]) {
      const res = await this._request("GET", p);
      if (ok(res) && Array.isArray(res.data) && res.data.length > 0) {
        return res.data;
      }
    }
    return [];
  }

  async discoverPlantId() {
    const plants = await this.listPlants();
    if (plants.length === 0) return null;
    const plant = plants[0];
    return plant.gw || plant.gateway || plant.id || plant.plantId || null;
  }

  async discoverVariant(plantId) {
    const cached = this.storage.getVariant(plantId);
    if (cached) {
      if (this.debug) this.log.debug("Using cached variant:", cached.variant);
      return cached.variant;
    }
    await this.login();
    this.log.info("Discovering variant for", plantId);
    for (const variant of VARIANTS) {
      try {
        const url = "velis/" + variant + "/" + encodeURIComponent(plantId);
        const res = await this._request("GET", url);
        if (ok(res) && res.data && typeof res.data === "object") {
          if (
            res.data.temp !== undefined ||
            res.data.reqTemp !== undefined ||
            res.data.on !== undefined
          ) {
            this.log.info("Found working variant:", variant);
            await this.storage.setVariant(plantId, variant);
            return variant;
          }
        }
        await setTimeout(1000);
      } catch (e) {
        if (this.debug)
          this.log.debug("Variant", variant, "failed:", e.message);
        await setTimeout(1000);
      }
    }
    throw new Error("Could not find working variant for this device");
  }

  async getPlantData(plantId, variant) {
    await this.login();
    const url = "velis/" + variant + "/" + encodeURIComponent(plantId);
    const res = await this._request("GET", url);
    if (ok(res)) {
      if (!res.data || typeof res.data !== "object") return null;
      return this._parsePlantData(res.data, variant);
    }
    if (res.status === 429 || res.status >= 500) {
      this.log.warn("API transient error; returning cached data if available");
    }
    return null;
  }

  // DHW consumption sequences: p=1 last 24h, p=2 last 7 days, p=3 daily
  // history, p=4 completed calendar months. `usages` selects the series: "Dhw"
  // is the total energy; hybrids use "DhwHeatingPumpElec,DhwResistorElec".
  async getConsumption(plantId, usages = "Dhw") {
    await this.login();
    const url =
      "remote/reports/" + encodeURIComponent(plantId) + "/consSequencesApi8?usages=" + usages;
    const res = await this._request("GET", url);
    if (ok(res) && Array.isArray(res.data)) return res.data;
    if (res.status === 429 || res.status >= 500) {
      this.log.warn("Consumption report temporarily unavailable");
    }
    return null;
  }

  async findPlant(plantId) {
    const plants = await this.listPlants();
    return (
      plants.find((p) => (p.gw || p.gateway || p.id || p.plantId) === plantId) || null
    );
  }

  async setTemperature(plantId, variant, oldTemp, newTemp) {
    await this.login();
    const url =
      "velis/" + variant + "/" + encodeURIComponent(plantId) + "/temperature";
    const res = await this._request("POST", url, {
      eco: false,
      old: oldTemp,
      new: newTemp,
    });
    return ok(res);
  }

  async setPower(plantId, variant, on) {
    await this.login();
    const url =
      "velis/" + variant + "/" + encodeURIComponent(plantId) + "/switch";
    const res = await this._request("POST", url, on);
    return ok(res);
  }

  async setMode(plantId, variant, mode) {
    await this.login();
    const url =
      "velis/" + variant + "/" + encodeURIComponent(plantId) + "/mode";
    const res = await this._request("POST", url, { new: mode });
    return ok(res);
  }

  _parsePlantData(raw, variant) {
    // Normalize power to boolean — the Ariston API may return 1/0 (number),
    // true/false (boolean), or "1"/"0" (string) depending on device variant.
    const rawPower = raw.on ?? raw.power;
    const power = isTruthy(rawPower);

    return {
      currentTemp: raw.temp ?? raw.wtrTemp ?? raw.currentTemp,
      targetTemp: raw.reqTemp ?? raw.procReqTemp ?? raw.targetTemp,
      power,
      heatReq: raw.heatReq ?? raw.heatingReq,
      avShw: raw.avShw ?? raw.availableShowers,
      maxAvShw: raw.maxAvShw ?? raw.maxShw ?? raw.maxAvailableShowers,
      mode: raw.mode,
      boost: raw.boost ?? raw.boostOn,
    };
  }

}

module.exports = { AristonClient, isTruthy };
