"use strict";
const assert = require("assert");
const { parseConsumption } = require("../consumption");
const { AristonClient } = require("../client");

function seq(k, p, v) {
  return { k, p, v };
}

function parsesDailyAndMonthly() {
  const now = new Date(2026, 11, 26); // 2026-12-26 local time
  const parsed = parseConsumption(
    [seq(2, 3, [2, 3, 4]), seq(2, 4, [10, 20, 30])], // daily Dec 23-25; monthly Sep-Nov
    now,
  );

  assert.strictEqual(parsed.monthToDateKwh, 9);
  // Sep + Oct (months before the last monthly bucket) + the daily series.
  assert.strictEqual(parsed.lifetimeKwh, 39);
}

function sumsHeatPumpAndResistorSeries() {
  const now = new Date(2026, 11, 26);
  const parsed = parseConsumption(
    [
      seq(8, 3, [1, 2, 3]),
      seq(8, 4, [10, 20, 30]),
      seq(9, 3, [4, 5, 6]),
      seq(9, 4, [100, 200, 300]),
    ],
    now,
  );

  assert.strictEqual(parsed.monthToDateKwh, 21);
  // (10 + 20) + (100 + 200) + 21.
  assert.strictEqual(parsed.lifetimeKwh, 351);
}

function dailySeriesAnchoredAtYesterday() {
  // On Jan 1 the 31 daily buckets are Dec 1-31: none fall in the current
  // month, and the Dec monthly bucket is not counted twice.
  const parsed = parseConsumption(
    [seq(2, 3, new Array(31).fill(1)), seq(2, 4, [10, 20])],
    new Date(2027, 0, 1),
  );
  assert.strictEqual(parsed.monthToDateKwh, 0);
  assert.strictEqual(parsed.lifetimeKwh, 10 + 31);
}

function allZeroSeriesIsPlaceholder() {
  const parsed = parseConsumption(
    [seq(2, 3, new Array(55).fill(0)), seq(2, 4, new Array(23).fill(0))],
    new Date(2026, 11, 26),
  );
  assert.strictEqual(parsed.lifetimeKwh, 0);
  assert.strictEqual(parsed.monthToDateKwh, 0);
}

function emptySequences() {
  const parsed = parseConsumption([], new Date(2026, 11, 26));
  assert.strictEqual(parsed.lifetimeKwh, 0);
  assert.strictEqual(parsed.monthToDateKwh, 0);
}

async function clientFetchesConsumptionWithUsages() {
  const client = new AristonClient({ username: "u", password: "p" });
  client.token = "t";
  const requests = [];
  global.fetch = async (url) => {
    requests.push(url);
    return {
      status: 200,
      statusText: "OK",
      json: async () => [{ k: 2, p: 4, v: [1.5] }],
    };
  };

  await client.getConsumption("PLANT1");
  await client.getConsumption("PLANT1", "DhwHeatingPumpElec%2CDhwResistorElec");

  assert.ok(
    requests[0].includes("remote/reports/PLANT1/consSequencesApi8?usages=Dhw"),
    "default usages is Dhw",
  );
  assert.ok(
    requests[1].includes(
      "consSequencesApi8?usages=DhwHeatingPumpElec%2CDhwResistorElec",
    ),
    "hybrid usages are passed through",
  );
}

async function clientReturnsNullOnBadPayload() {
  const client = new AristonClient({ username: "u", password: "p" });
  client.token = "t";
  global.fetch = async () => ({
    status: 200,
    statusText: "OK",
    json: async () => ({ error: "nope" }),
  });
  assert.strictEqual(await client.getConsumption("PLANT1"), null);
}

async function clientFindsPlantByGateway() {
  const client = new AristonClient({ username: "u", password: "p" });
  client.token = "t";
  global.fetch = async () => ({
    status: 200,
    statusText: "OK",
    json: async () => [{ gw: "OTHER", wheType: 1 }, { gw: "PLANT1", wheType: 2 }],
  });
  const plant = await client.findPlant("PLANT1");
  assert.strictEqual(plant.wheType, 2);
}

(async () => {
  const realFetch = global.fetch;
  try {
    parsesDailyAndMonthly();
    console.log("ok: parses daily and monthly sequences");
    sumsHeatPumpAndResistorSeries();
    console.log("ok: sums heat-pump and resistor series");
    dailySeriesAnchoredAtYesterday();
    console.log("ok: daily series anchored at yesterday");
    allZeroSeriesIsPlaceholder();
    console.log("ok: all-zero series parses to zero lifetime");
    emptySequences();
    console.log("ok: empty sequences parse safely");
    await clientFetchesConsumptionWithUsages();
    console.log("ok: client requests consSequencesApi8 with the right usages");
    await clientReturnsNullOnBadPayload();
    console.log("ok: non-array payload returns null");
    await clientFindsPlantByGateway();
    console.log("ok: findPlant returns the plant record");
  } finally {
    global.fetch = realFetch;
  }
})();
