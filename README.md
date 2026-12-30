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

## Findings beyond the protocol doc

Measured on one Themis Mini in December 2026. Its firmware version is unknown, so other versions can behave differently. Bookoo has not confirmed these findings.

### Commands not in the Mini doc

Captured from the log export of the Bookoo iOS app (3.8.5) while it was connected to a Mini. All values are hex.

| Command | Bytes | Status |
| --- | --- | --- |
| Set mode: flow rate | `03 0A 0C 00 00 05` | Seen in the app log |
| Set mode: timer | `03 0A 0C 01 00 04` | Seen in the app log |
| Set mode: auto | `03 0A 0C 02 00 07` | Sent from this page, works |
| Set mode: single weight | `03 0A 0C 05 00 00` | Sent from this page, works |
| Show or hide a mode | `03 0A 0E <mode> <00 or 01> <checksum>` | Seen in the app log. 01 = show, 00 = hide. Same mode numbers as `0C` |
| Firmware version query | `03 0A 0A 00 00 03` | Seen in the app log. Meaning taken from the Ultra doc. Reply not captured |
| Unknown | `03 0A 0F 00 00 06` | The app sends it on connect and after each `0C` and `0E`. Probably reads settings |

- Do not reuse the mode numbers from the Ultra doc. They are different.
- Modes 03 and 04 were not seen and not tried.
- The scale accepts `0C` while it shows the result of a shot.
- Packets do not report the current mode.

### Weight packets

- Rate: about 10 per second.
- Sign bytes: ASCII. `2B` is plus, `2D` is minus.
- Weight resolution is 0.1 g, but some packets read 0.01 g low (17.79 for 17.8).
- The advertised name starts with `BOOKOO_SC`.
- On an iPhone, packets stop when the screen locks. There is no disconnect event. The page asks for a screen wake lock.

### Auto mode

- When a cup lands, packets show its full weight for about 1 to 2 s. Then the scale tares itself. It does the same when a cup is lifted, with a negative weight.
- The first timer value above 0 is about 1 s, because the scale counts from before it detected the flow.
- In one pour at about 15 g/s, the timer did not start until the flow fell to about 4 g/s.
- After the flow stops, the timer runs for about 1 s more. The display shows whole seconds and is closer to the end of flow than to the last timer value.
- Then the packets report time 0, and the scale tares itself with the cup in place. The display still holds the result, but the packets do not contain it. Read yield and time from the packets before the timer drops to 0.
- In this state, tare (`01`) and reset timer (`06`) have no effect. Tare and start (`07`) clears the result and returns the scale to ready.

### Single weight mode

- The scale does not tare itself. If you zero it with a cup in place, you can lift the cup and put it back, and the zero stays correct.
- Tare (`01`) works.

## Files

- `index.html`: the page
- `protocol.js`: packet parser, command builder, shot detector
- `test.mjs`: unit tests (`node test.mjs`)

## Test steps

1. Close the Bookoo phone app. The scale accepts one BLE connection.
2. Turn on the scale and open the live page. On iPhone, use Bluefy.
3. Tap Connect scale and choose the scale. The page sets single weight mode.
4. Put the dosing cup on the scale and tap Zero.
5. Add beans and trim. You can lift the cup and put it back.
6. When the page shows "Ready to capture", tap Capture dose. The page saves the dose and sets auto mode.
7. Put the espresso cup on the scale, wait for zero, and pull the shot. Do not lift the cup until the page shows the yield and time.
8. Compare dose, yield and time with the scale display. The display shows whole seconds.
9. Lift the espresso cup. The page sets single weight mode for the next dose.

Capture dose accepts 5 to 30 g, and the weight must be still for 0.5 s. A shot under 5 s gives no result. If a false start occurs, tap Next shot to return the scale to ready.

## Pass criteria

| Check | Pass |
| --- | --- |
| Connect | Notifications start without error |
| Packets | About 10 per second, zero bad checksums |
| Commands | Tare, start, stop and reset act on the scale |
| Shot detector | One start and one end event per shot, with correct time and weight |

## Known unknowns

- The firmware version of the scale used here, and the format of the `0A` and `0F` replies.
- What modes 03 and 04 are.
- How the flow threshold for the auto timer behaves with slow espresso drips. Only water pours were measured.
