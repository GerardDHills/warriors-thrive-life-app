# Warriors Thrive Life App

Prototype of the Warriors Thrive sickle cell companion app from Hills Games Medical Entertainment.
Live at https://gerarddhills.github.io/warriors-thrive-life-app/

Prototype only: not medical advice, and not for real patient information. Data stays on each person's device unless they turn on the live ER link.
In an emergency, call 911.

## Lesson videos (v7)

Six 1-minute character lessons (ACS, stroke signs, fever, spleen, pain crisis plan, priapism) play from the Learn library. The build script that makes the title, key-point and end cards, aligns captions to the approved scripts and assembles each video is in `tools/videos/`.

## Crisis Watch 2.0 (v8)

Personal pain-crisis forecast from smartwatch data (Apple Health export, CSV, typed-in readings or demo data), app data and the warrior's own triggers, with weather triggers and alerts. Draft model `cw-0.1-heuristic`, not validated. It is a research feature.

## Bloodstream Rush multiplayer (race/mp.js)

"Race with friends" on the Bloodstream Rush title screen. One phone creates a room and gets a 4-letter code; up to 4 friends join from their own phones, each with their own profile name, Warrior and ride. AI Warriors fill the other karts. A TV or laptop can join as the big screen and shows every racer's view in split screen with live places and a standings panel.

Devices connect peer to peer (WebRTC through PeerJS, loaded only when multiplayer is opened). The room creator runs the AI karts and relays positions about 10 times a second. Cleared blockages, shared crystals, Ritika's Crystal Shower and Malcolm's Team Heal reach friends on other devices. Needs an internet connection; solo racing still works offline.

Test on one computer with several tabs: open `race/index.html?mplocal` (tabs talk through BroadcastChannel instead of the internet).

## Live ER link (ed/, server/)

A private web page for one patient, showing the home and hospital pain plans and the ED arrival summary. It can go on a Dot card, any NFC tag, or a QR code, and it updates when the app is used. Encrypted on the phone; the database can't read it. Runs in demo mode (same browser only) until `ed/config.js` points at a server. Setup and what's needed before real patients: `server/README.md`.
