"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { AristonClient } = require("../client");

// The hub reserves `power` for numeric watts; the boolean on/off switch is
// `on`. Declaring `power` as a boolean makes POST /devices/:id/set reject the
// toggle with "power must be a number", so the app's switch snaps back.
async function registrationContract() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ariston-test-"));
  const prevData = process.env.DOIMUS_DATA;
  process.env.DOIMUS_DATA = dir;

  const plugin = require("../index");
  const realFetch = global.fetch;
  global.fetch = async () => {
    throw new Error("offline");
  };

  const registered = [];
  const updates = [];
  const cfg = { username: "u", password: "p", pollInterval: 1800 };
  const api = {
    log() {},
    onAction() {},
    onCommand() {},
    getConfig() {
      return cfg;
    },
    registerDevice(d) {
      registered.push(d);
    },
    updateDeviceState(id, state) {
      updates.push({ id, state });
    },
  };

  try {
    plugin.start(cfg, api);
    const reg = registered[0];
    assert(reg, "device registered on start");
    assert(
      reg.capabilities.includes("on"),
      "declares the hub's boolean `on` capability",
    );
    assert(
      !reg.capabilities.includes("power"),
      "must not declare `power` (hub reserves it as numeric watts)",
    );
    assert(
      !reg.capabilities.includes("mode"),
      "must not declare the AC-style numeric `mode` capability",
    );
    assert.strictEqual(reg.state.on, false);
    assert(!("power" in reg.state), "state publishes `on`, not `power`");
    assert(!("mode" in reg.state), "state publishes `mode_label`, not `mode`");
    assert(
      typeof reg.state.mode_label === "string",
      "state keeps the plain-language mode label",
    );

    const powerRow = reg.metadata.ui.sections[0].rows.find(
      (r) => r.type === "toggle" && r.label === "Power",
    );
    assert(
      powerRow && powerRow.key === "on",
      "Power toggle targets the `on` key",
    );
    assert(
      updates.some(
        (u) =>
          Array.isArray(u.state._remove_state) &&
          u.state._remove_state.includes("power") &&
          u.state._remove_state.includes("smart") &&
          u.state._remove_state.includes("mode"),
      ),
      "clears the legacy `power`, `smart` and `mode` state keys on registration",
    );

    // Let initialize() settle its offline rejection before clearing the retry timer.
    await new Promise((r) => setTimeout(r, 100));
  } finally {
    plugin.stop();
    global.fetch = realFetch;
    if (prevData === undefined) delete process.env.DOIMUS_DATA;
    else process.env.DOIMUS_DATA = prevData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function parsedPowerKey() {
  const client = new AristonClient({ username: "u", password: "p" });
  assert.strictEqual(
    client._parsePlantData({ on: 1 }, "sePlantData").on,
    true,
    "numeric 1 normalizes to on: true",
  );
  assert.strictEqual(
    client._parsePlantData({ on: 0 }, "sePlantData").on,
    false,
    "numeric 0 normalizes to on: false",
  );
}

(async () => {
  await registrationContract();
  console.log("ok: registers boolean `on`, not numeric `power`");
  parsedPowerKey();
  console.log("ok: plant data exposes `on`");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
