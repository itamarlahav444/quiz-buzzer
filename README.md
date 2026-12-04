# באזר חידון (Quiz Buzzer)

A real-time multiplayer quiz buzzer in Hebrew. No server, no accounts, no install.

- **Host screen (projector):** open `host.html`, press "יצירת חדר חדש", and show the screen.
- **Players (phones):** scan the QR code, or open the site and type the 4-digit room code.

## How it works
- Static site (GitHub Pages). Phones and the host screen talk through a free public MQTT broker over secure WebSockets (HiveMQ, with EMQX as a fallback).
- The **host screen is the referee**: it stamps each press with its own high-resolution clock (`performance.now()`) the moment it arrives, so differences between phone clocks never matter.
- Host shortcuts: `Space` = reset buzzer.
- Refreshing the host screen or a phone keeps the room and the player (sessionStorage).

## Files
- `index.html` + `player.js` – player (mobile) view
- `host.html` + `host.js` – host (projector) view
- `net.js` – broker connection helpers
- `vendor/` – mqtt.js 5.17.0 and qrcode-generator 2.0.4 (MIT)
