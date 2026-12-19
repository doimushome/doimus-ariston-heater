# doimus-ariston-heater

Doimus native plugin for Ariston Velis / Lydos water heaters via the Ariston NET cloud API.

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
| `smartDeadband` | number | `2` | Smart deadband (°C) |
| `smartWinterTarget` | number | `56` | Smart winter target (°C) |
| `smartSummerTarget` | number | `53` | Smart summer target (°C) |
| `smartWinterThreshold` | number | `10` | Outside temp below which winter bias applies (°C) |
| `debug` | boolean | `false` | Enable debug logging |

## Smart mode

Smart mode is an adaptive controller handled by the plugin. Activate it with the `smart` toggle on the device card; the setting is persisted across restarts. Existing installations with `smartMode: true` in their config are migrated to an enabled toggle.

Smart parameters remain configurable; the listed values are defaults, not fixed targets:

- `smartDeadband` (default 2°C): temperature band around target with no action.
- `smartWinterTarget` (default 56°C) / `smartSummerTarget` (default 53°C): targets by condition.
- `smartWinterThreshold` (default 10°C): outside temperature below which winter bias applies.

Mode policy:

- **Green** (heat pump only, slow and cheap) whenever the target is at or below `maxTempGreen`, e.g. the summer target.
- **iMemory** (hybrid, may use the resistor) when the target is above the Green cap, e.g. the 56°C winter target. Variants without iMemory use Program.
- **Boost** only as a daytime emergency: more than 8°C below target **and** at most 1 shower available. It is held until the gap falls within `smartDeadband`, and never used at night.
- Once in winter, the outside temperature must rise 1°C above `smartWinterThreshold` before the summer target returns.
- Enable `debug` to log each Smart decision (tank temperature, target, outside temperature, showers, mode change).

The targets are clamped to the configured temperature limits; the summer target is also capped by `maxTempGreen`.

Outside-temperature awareness requires the hub's **Weather** service (API key + lat/lon). The controller subscribes to its `weather-core` device and uses the current outside temperature; without it, it falls back to the safer winter target (56°C).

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
| `smart` | boolean | Smart adaptive mode active (writable) |
| `heating_state` | number | 1 = heating, 0 = idle |
| `temperature` | number (°C) | Current water temperature (read-only) |
| `available_showers` | number | Showers available now (read-only, when reported) |
| `max_showers` | number | Total shower capacity (read-only, when reported) |
| `min_target_temp` / `max_target_temp` | number | Setpoint bounds used by the stepper UI |

## License

MIT — see [LICENSE.md](./LICENSE.md).