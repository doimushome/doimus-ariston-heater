"use strict";

// Pure helpers for the Ariston smart controller. Kept dependency-free so they
// can be unit-tested without the plugin's network/client state.

function currentMaxTemp(cached, maxTemp, maxTempGreen) {
  if (cached && cached.green) return Math.min(maxTemp, maxTempGreen);
  return maxTemp;
}

function decideTarget(opts) {
  const {
    outsideTemp,
    month, // 1..12 or null
    smartWinterTarget,
    smartSummerTarget,
    smartWinterThreshold,
    minTemp,
    maxTemp,
    wasWinter,
  } = opts;
  let winter;
  if (outsideTemp !== null && outsideTemp !== undefined) {
    // Location-aware: driven by actual outside temperature.
    // 1°C margin once winter, so readings near the threshold don't flip the target.
    winter = outsideTemp < smartWinterThreshold + (wasWinter ? 1 : 0);
  } else if (month !== null && month !== undefined) {
    // Legacy Northern-Hemisphere season heuristic (opt-in fallback).
    winter = month >= 9 || month <= 3;
  } else {
    // No location info: default to the safer (winter) target.
    winter = true;
  }
  let desired = winter ? smartWinterTarget : smartSummerTarget;
  desired = Math.max(minTemp, Math.min(maxTemp, desired));
  return { desired, winter };
}

// Green (heat pump only) is the cheap default but tops out at the Green cap, so
// targets above it use iMemory (hybrid). Boost (resistor) is a daytime
// emergency for a large deficit, held until the tank has recovered.
function decideMode(opts) {
  const { gap, isNight, m, cachedMode, canGreen = true, boostGap = 8, holdGap = 2, showersLow = true } = opts;
  if (m.boost !== undefined && !isNight) {
    // A post-shower dip in tank temperature is not an emergency: need low showers too.
    if (gap > boostGap && showersLow) return m.boost;
    if (cachedMode === m.boost && gap > holdGap) return m.boost;
  }
  if (canGreen && m.green !== undefined) return m.green;
  if (m.imemory !== undefined) return m.imemory;
  return m.program !== undefined ? m.program : cachedMode;
}

function dwellElapsed(lastSwitch, now, dwellMs) {
  return now - lastSwitch > dwellMs;
}

function initialSmartMode(savedMode, legacyConfig) {
  return savedMode === null ? !!legacyConfig : savedMode;
}

module.exports = {
  currentMaxTemp,
  decideTarget,
  decideMode,
  dwellElapsed,
  initialSmartMode,
};