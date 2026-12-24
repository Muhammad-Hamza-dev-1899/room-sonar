# Room Sonar

Maps a room using sound. The device plays a chirp, the microphone picks up the
echoes, and the delay of each echo gives a distance (sound travels 343 m/s).

<p align="center">
  <img src="docs/map.png" width="380" alt="A finished scan of a simulated room: a floor plan of about 5.7 by 4.1 metres, with three walls drawn solid and one dotted as a best guess, above a table of wall distances.">
  <img src="docs/watch.png" width="380" alt="Watching for movement in a simulated room: the page says someone is moving about 2.9 metres away, above a chart of movement by distance over the last 30 seconds.">
</p>

Both pictures are of the built-in simulated room. The thin green line is the room's real shape.

## Install

```bash
git clone https://github.com/Muhammad-Hamza-dev-1899/room-sonar.git
cd room-sonar
```

There is nothing to build. It needs Python 3 and a browser, and has been tested in Chrome.
A phone by USB also needs `adb`, and a phone by Wi-Fi needs `openssl`.

## Run it

| Where | Command | Then |
|---|---|---|
| This laptop | `./start.sh` | Your browser opens http://localhost:8765 |
| Android phone by USB | `./start.sh usb` | Open http://localhost:8765 on the phone (USB debugging on) |
| Phone on the same Wi-Fi | `./start.sh wifi` | Open the https address it prints and accept the certificate warning |

Unmute the speaker, set the volume to about 70%, and unplug headphones. Tick
"Use a simulated room" to try it with no sound at all.

Audio is processed inside the page. Nothing is saved or sent anywhere.

## What it does

**Map the room.** Stand near the middle, hold the device at arm's length and
turn on the spot. A phone uses its rotation sensor, a laptop is guided through 12
positions. You get wall distances, the room size, and spots where something
solid stands.

**Watch for movement.** Put the device down. It reports when someone moves and
roughly how far away they are. The default sound is close to silent for adults,
but pets and some children can hear it.

## How accurate it is

Measured in simulated rooms with wobbly arms, a slightly wrong compass,
reverberation and mic noise. **Real rooms will be worse**, and real hardware has
not been measured yet.

| | Simulated result |
|---|---|
| Walls within 15 cm, smooth turn (phone) | 99% |
| Walls within 15 cm, 12 positions (laptop) | 97% |
| Furniture found, smooth turn / 12 positions | about 23% / 8% |
| Movement noticed at 1–2 m / 2–3 m / 3–4 m | 100% / 95% / 88% |
| False alarms in a still room | 1% of the time |

## What it can't do

- **Count people.** One person also echoes off the walls, which looks the same as
  a second person. In testing the count was no better than a guess, so it was removed.
- **Notice someone sitting still**, or give the direction of someone moving.
- **Name objects.** It finds that something solid is there, not what it is.
- **Map odd shapes.** It assumes four walls at right angles.

## Files

- `app/dsp.js`: chirps, echo timing, wall fitting, movement detection
- `app/sources.js`: speaker, mic and rotation sensor, or the simulated room
- `app/sim.js`: the room simulator
- `app/views.js`, `app/main.js`: drawing and app flow
- `server.py`: local web server (browsers only allow the mic on secure addresses)

## Tests

They need Node.js 22 or newer, and nothing from npm. `npm test` checks the signal processing. `node tests/microphone.mjs scan` (or
`watch`, `silent`) runs the app in headless Chrome with a generated recording in
place of the microphone.

## License

Licensed under the [MIT License](LICENSE).
