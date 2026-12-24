# doimus-ariston-heater

Doimus native plugin for Ariston Velis / Lydos water heaters via the Ariston NET cloud API.
It is a driver only: it exposes the heater's own controls and state, and does no
optimisation of its own.

## Setup

1. Install via hub: `POST /api/v1/plugins/install` with `"package": "doimushome/doimus-ariston-heater", "source": "github", "native": true`
2. Requires an Ariston NET account (email + password).

## Config

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `name` | string | `Ariston Heater` | Display name |
| `username` | string | — | Ariston NET account email |
| `password` | string | — | Ariston NET account password |
| `gateway` | string | — | Plant ID (auto-discovered if empty) |
| `pollInterval` | number | `1800` | Idle poll interval in seconds (min 300) |
| `minTemp` | number | `40` | Minimum target temperature (°C) |
| `maxTemp` | number | `65` | Maximum target temperature (°C) |
| `maxTempGreen` | number | `53` | Maximum target temperature in Green (eco) mode (°C) |
| `debug` | boolean | `false` | Enable debug logging |

## Smart optimisation

Weather-aware targets and heating-mode optimisation are not done by this plugin.
Install the **Adaptive Water Heater** intelligence (`doimus-adaptive-water-heater`)
alongside it: that processor watches this heater's tank temperature, the hub's
Weather service and the available-shower estimate, then sets `target_temp` and the
heater's own `green` / `imemory` / `boost` modes.

## Devices

The heater is registered as a `water_heater` device.

| Capability | Type | Description |
|------------|------|-------------|
| `power` | boolean | Heater on/off (writable) |
| `target_temp` | number (°C) | Target temperature setpoint (writable) |
| `mode` | number | Operating mode: iMemory/Green/Program/Boost (writable) |
| `boost` | boolean | Boost mode active (writable) |
| `imemory` | boolean | iMemory mode active (writable) |
| `green` | boolean | Green mode active (writable) |
| `heating_state` | number | 1 = heating, 0 = idle |
| `temperature` | number (°C) | Current water temperature (read-only) |
| `available_showers` | number | Showers available now (read-only, when reported) |
| `max_showers` | number | Total shower capacity (read-only, when reported) |
| `min_target_temp` / `max_target_temp` | number | Setpoint bounds used by the stepper UI |

## License

MIT — see [LICENSE.md](./LICENSE.md).
