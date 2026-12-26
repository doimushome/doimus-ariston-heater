"use strict";

// Sums every returned series' buckets for one period (p). The requested DHW
// usages return either one kWh series (total energy) or two — the heat-pump and
// resistor electricity — as separate k values, all oldest-first.
function valuesFor(sequences, p) {
  const out = [];
  for (const s of Array.isArray(sequences) ? sequences : []) {
    if (!s || Number(s.p) !== p || !Array.isArray(s.v)) continue;
    s.v.forEach((v, i) => {
      out[i] = (out[i] || 0) + (Number(v) || 0);
    });
  }
  return out;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function dayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// Derives consumption figures from consSequencesApi8 (values oldest first):
//   p=3: daily buckets from the 1st of the previous month to yesterday
//   p=4: completed calendar months, the last bucket is the previous month
// The lifetime total is every month before the last one (p=4) plus the daily
// series, which already covers the previous month and the current month up to
// yesterday.
function parseConsumption(sequences, now = new Date()) {
  const dailyValues = valuesFor(sequences, 3);
  const monthlyValues = valuesFor(sequences, 4);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);

  let currentMonth = 0;
  dailyValues.forEach((kwh, i) => {
    const date = new Date(
      yesterday.getFullYear(),
      yesterday.getMonth(),
      yesterday.getDate() - (dailyValues.length - 1 - i),
    );
    if (dayKey(date).slice(0, 7) === dayKey(now).slice(0, 7)) currentMonth += kwh;
  });

  const sum = (values) => values.reduce((total, v) => total + v, 0);
  // With a daily series present the last monthly bucket (the previous month)
  // is already in the daily series, so only the months before it are added.
  const lifetimeKwh = round3(
    dailyValues.length > 0 ? sum(monthlyValues.slice(0, -1)) + sum(dailyValues) : sum(monthlyValues),
  );

  return {
    lifetimeKwh,
    monthToDateKwh: round3(currentMonth),
  };
}

module.exports = { parseConsumption };
