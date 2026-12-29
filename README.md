# Bookoo BLE Bridge

A single-page Web Bluetooth client for the BOOKOO Themis Mini scale. It reads weight, timer, flow rate and battery, sends scale commands, and detects the start and end of an espresso shot.

Live page: https://siriusganesh.github.io/bookoo-ble-bridge/

## Browser support

Web Bluetooth works in Chrome on Android and desktop. Safari on iPhone does not support it. On iPhone, use the Bluefy browser.

## Protocol

Source: https://github.com/BooKooCode/OpenSource (`bookoo_mini_scale/protocols.md`).

- Service 0x0FFE
- 0xFF11: weight notifications, 20 bytes, header `03 0B`
- 0xFF12: commands, 6 bytes, header `03 0A`
- Checksum: XOR of all bytes before the checksum byte

## Files

- `index.html`: the page
- `protocol.js`: packet parser, command builder, shot detector
- `test.mjs`: unit tests (`node test.mjs`)

## Test steps

1. Close the Bookoo phone app. The scale accepts one BLE connection.
2. Turn on the scale. Use auto mode.
3. Open the live page in Bluefy.
4. Tap Connect scale and choose the scale.
5. Pull a shot. Check the log.

## Pass criteria

| Check | Pass |
| --- | --- |
| Connect | Notifications start without error |
| Packets | About 10 per second, zero bad checksums |
| Commands | Tare, start, stop and reset act on the scale |
| Shot detector | One start and one end event per shot, with correct time and weight |

## Known unknowns

- The weight and flow sign byte values are not stated in the protocol doc. The page shows the raw byte for the first packets.
- The scale's advertised name and services are unknown, so the picker lists all nearby BLE devices.
