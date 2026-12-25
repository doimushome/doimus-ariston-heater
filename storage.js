const fs = require("fs");
const os = require("os");
const path = require("path");
const fsp = fs.promises;

/**
 * Where the plugin keeps its runtime state. It must not be the working
 * directory: the hub runs a plugin from its install directory, so a cache
 * written relative to it lands in the plugin's own folder — inside the
 * repository, for a plugin developed in one.
 */
function dataDir() {
  return process.env.DOIMUS_DATA || path.join(os.homedir(), ".doimus");
}

class VariantStorage {
  constructor(baseDir, log) {
    this.file = path.join(baseDir || dataDir(), "data", "persist", "ariston-heater-cache.json");
    this.cache = { variants: {} };
    this.log = log || { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
  }

  async init() {
    const dir = path.dirname(this.file);
    try { await fsp.mkdir(dir, { recursive: true, mode: 0o700 }); } catch (e) { this.log.warn("Failed to ensure cache directory:", e.message); }
    this.cache = await this._load();
  }

  async _load() {
    try {
      const txt = await fsp.readFile(this.file, "utf8");
      const parsed = JSON.parse(txt);
      if (parsed && typeof parsed === "object" && parsed.variants && typeof parsed.variants === "object") {
        return parsed;
      }
    } catch (e) { this.log.warn("Failed to load cache:", e.message); }
    return { variants: {} };
  }

  async _save() {
    try {
      const tmp = this.file + ".tmp";
      await fsp.writeFile(tmp, JSON.stringify(this.cache), { encoding: "utf8", mode: 0o600 });
      // rename() is atomic on the same filesystem: the file is never half
      // written, so there is no need for a non-atomic fallback.
      await fsp.rename(tmp, this.file);
    } catch (e) { this.log.warn("Failed to save cache:", e.message); }
  }

  // Both accessors can rely on `cache.variants`: the constructor seeds it and
  // _load() only accepts a file that carries an object there.
  getVariant(plantId) {
    return this.cache.variants[plantId] || null;
  }

  async setVariant(plantId, variant) {
    this.cache.variants[plantId] = { variant, updatedAt: new Date().toISOString() };
    await this._save();
  }
}

module.exports = { VariantStorage, dataDir };
