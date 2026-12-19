"use strict";
const assert = require("assert");
const { AristonClient } = require("../client");

// A cached token from a previous run is not assumed valid: the vendor answers
// an expired token with 401 on some paths and a bare 405 on others, and
// login() no-ops while a token is set. Both must force a re-login.
async function staleTokenCase(status) {
  const client = new AristonClient({ username: "u", password: "p" });
  client.token = "stale";
  const calls = [];
  let logins = 0;
  client.login = async () => {
    logins++;
    client.token = "fresh";
  };
  client._fetch = null;
  global.fetch = async (url, opts) => {
    calls.push({ url, token: opts.headers["ar.authToken"] });
    return {
      status,
      statusText: "x",
      json: async () => ({}),
    };
  };
  const res = await client._request("GET", "velis/plants");
  assert.strictEqual(logins, 1, `HTTP ${status} on a stale token must re-login`);
  assert.strictEqual(calls.length, 2, "the request is retried once");
  assert.strictEqual(calls[1].token, "fresh", "the retry carries the new token");
  assert.strictEqual(res.status, status);
}

// listPlants prefers the live endpoint over the retired one.
async function liveEndpointFirst() {
  const client = new AristonClient({ username: "u", password: "p" });
  client.token = "t";
  const tried = [];
  global.fetch = async (url) => {
    tried.push(new URL(url).pathname);
    if (url.endsWith("velis/plants")) {
      return { status: 200, statusText: "OK", json: async () => [{ gw: "PLANT1" }] };
    }
    return { status: 404, statusText: "Not Found", json: async () => null };
  };
  const plants = await client.listPlants();
  assert.strictEqual(plants.length, 1);
  assert.strictEqual(plants[0].gw, "PLANT1");
  assert.ok(
    tried[0].endsWith("velis/plants"),
    "the live plant list is queried before the retired medPlants endpoint",
  );
}

(async () => {
  const realFetch = global.fetch;
  try {
    await staleTokenCase(401);
    console.log("ok: 401 re-login");
    await staleTokenCase(405);
    console.log("ok: 405 re-login");
    await liveEndpointFirst();
    console.log("ok: listPlants uses the live endpoint first");
  } finally {
    global.fetch = realFetch;
  }
})();
