"use strict";
const assert = require("assert");
const smart = require("../smart");

// currentMaxTemp
{
  assert.strictEqual(smart.currentMaxTemp({ green: true }, 65, 53), 53);
  assert.strictEqual(smart.currentMaxTemp({ green: false }, 65, 53), 65);
  assert.strictEqual(smart.currentMaxTemp({ green: true }, 50, 53), 50);
  assert.strictEqual(smart.currentMaxTemp(null, 65, 53), 65);
  console.log("ok: currentMaxTemp");
}

// decideTarget
{
  // winter by outside temp
  let r = smart.decideTarget({ outsideTemp: 5, month: 6, smartWinterTarget: 56, smartSummerTarget: 53, smartWinterThreshold: 10, minTemp: 40, maxTemp: 65 });
  assert.strictEqual(r.desired, 56);
  assert.strictEqual(r.winter, true);
  // summer by outside temp
  r = smart.decideTarget({ outsideTemp: 20, month: 6, smartWinterTarget: 56, smartSummerTarget: 53, smartWinterThreshold: 10, minTemp: 40, maxTemp: 65 });
  assert.strictEqual(r.desired, 53);
  assert.strictEqual(r.winter, false);
  // season fallback (no outside temp): October -> winter
  r = smart.decideTarget({ outsideTemp: null, month: 10, smartWinterTarget: 56, smartSummerTarget: 53, smartWinterThreshold: 10, minTemp: 40, maxTemp: 65 });
  assert.strictEqual(r.desired, 56);
  assert.strictEqual(r.winter, true);
  // season fallback: June -> summer
  r = smart.decideTarget({ outsideTemp: null, month: 6, smartWinterTarget: 56, smartSummerTarget: 53, smartWinterThreshold: 10, minTemp: 40, maxTemp: 65 });
  assert.strictEqual(r.desired, 53);
  assert.strictEqual(r.winter, false);
  // no location info -> safe (winter) default
  r = smart.decideTarget({ outsideTemp: null, month: null, smartWinterTarget: 56, smartSummerTarget: 53, smartWinterThreshold: 10, minTemp: 40, maxTemp: 65 });
  assert.strictEqual(r.desired, 56);
  assert.strictEqual(r.winter, true);
  // clamp to maxTemp
  r = smart.decideTarget({ outsideTemp: 5, month: 6, smartWinterTarget: 70, smartSummerTarget: 53, smartWinterThreshold: 10, minTemp: 40, maxTemp: 65 });
  assert.strictEqual(r.desired, 65);
  console.log("ok: decideTarget");
}

// dwellElapsed
{
  assert.strictEqual(smart.dwellElapsed(0, 11 * 60 * 1000, 10 * 60 * 1000), true);
  assert.strictEqual(smart.dwellElapsed(0, 5 * 60 * 1000, 10 * 60 * 1000), false);
  console.log("ok: dwellElapsed");
}

// initialSmartMode
{
  assert.strictEqual(smart.initialSmartMode(null, true), true);
  assert.strictEqual(smart.initialSmartMode(null, false), false);
  assert.strictEqual(smart.initialSmartMode(false, true), false);
  assert.strictEqual(smart.initialSmartMode(true, false), true);
  console.log("ok: initialSmartMode");
}

// decideMode
const M = { imemory: 1, green: 2, program: 6, boost: 7 };
const M2 = { program: 5, boost: 9 };
{
  const d = (o) => smart.decideMode({ isNight: false, m: M, cachedMode: 2, ...o });
  // any normal gap at a Green-compatible target -> Green (slow, cheap), never Boost
  assert.strictEqual(d({ gap: 5 }), 2);
  assert.strictEqual(d({ gap: -1 }), 2);
  // target above Green cap -> iMemory
  assert.strictEqual(d({ gap: 3, canGreen: false }), 1);
  // emergency: big deficit by day -> Boost; at night -> no Boost
  assert.strictEqual(d({ gap: 12 }), 7);
  assert.strictEqual(d({ gap: 12, showersLow: false }), 2);
  assert.strictEqual(d({ gap: 12, isNight: true }), 2);
  assert.strictEqual(d({ gap: 12, isNight: true, canGreen: false }), 1);
  // Boost is held until recovered within holdGap, then released
  assert.strictEqual(d({ gap: 4, cachedMode: 7 }), 7);
  assert.strictEqual(d({ gap: 1, cachedMode: 7 }), 2);
  assert.strictEqual(d({ gap: 4, cachedMode: 7, isNight: true }), 2);
  // variant without Green/iMemory -> Program
  assert.strictEqual(smart.decideMode({ gap: -1, isNight: false, m: M2, cachedMode: 5 }), 5);
  assert.strictEqual(smart.decideMode({ gap: 1, isNight: false, m: M2, cachedMode: 9, canGreen: false }), 5);
  console.log("ok: decideMode");
}

// decideTarget hysteresis around the winter threshold
{
  const o = { smartWinterTarget: 56, smartSummerTarget: 53, smartWinterThreshold: 10, minTemp: 40, maxTemp: 65 };
  assert.strictEqual(smart.decideTarget({ ...o, outsideTemp: 10.5, wasWinter: false }).winter, false);
  assert.strictEqual(smart.decideTarget({ ...o, outsideTemp: 10.5, wasWinter: true }).winter, true);
  assert.strictEqual(smart.decideTarget({ ...o, outsideTemp: 11.5, wasWinter: true }).winter, false);
  console.log("ok: winter hysteresis");
}

console.log("ALL SMART TESTS PASSED");