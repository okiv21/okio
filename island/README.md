# Oki Island: a drivable portfolio

**Drive it: [okiv21.github.io/okio/island](https://okiv21.github.io/okio/island/)**

A night-time neon island you explore in a small car. Each building is one of my ML / AI projects. Drive onto the glowing pad in front of a building and a terminal-style card opens with what the project does, the headline results, the stack and links.

The classic portfolio is still at [okiv21.github.io/okio](https://okiv21.github.io/okio/), and the island links to it from the first screen, for anyone who'd rather read a page.

![Aerial view of the island at night with neon buildings around a central plaza](docs/screenshots/island-overview.jpg)

*The whole island from above. Roads run from the spawn plaza to every project. Each building's shape hints at its project: Mood2Market's ticker tower (gold), Jarvis's voice-wave dome (pink), ForgeAI's factory with 11 chimneys (orange), BusyLab's bar-chart office (green), HiredAI's HQ (blue), Clarify Me's school (lime) and the Flood Risk Mapper lighthouse (left edge).*

![Chase-camera view from the spawn point with the OKI lettering on the ground](docs/screenshots/spawn.jpg)

*What you see when you press start: the car on the spawn plaza, `OKI · ML / AI ENGINEER` written in neon on the ground, and ForgeAI straight ahead. Top right: a radar minimap with every building in its colour, and a speedometer.*

![ForgeAI project card open over the scene](docs/screenshots/project-card.jpg)

*Parking on ForgeAI's pad opens its card. Every card follows the same layout: a `$ open project` header, a summary, `result --` rows for the headline numbers, stack tags and a link button.*

![Car driving past the SwarmCode hive at night](docs/screenshots/driving-swarmcode.jpg)

*Driving past SwarmCode. Its honeycomb cells light up like tasks running through the agent swarm.*

![Byte the robot flying ahead of the car with green arrows and a light beam at the next stop](docs/screenshots/byte-leading.jpg)
*Byte, the guide, flies ahead. The arrows, the light beam and the line on the minimap all mark the next stop.*

![The Flood Risk Mapper card with a note from Byte](docs/screenshots/byte-story.jpg)
*On arrival Byte adds a short story to the project card.*

## Controls

| Key | Action |
|---|---|
| W A S D / arrow keys | drive |
| Space | handbrake (slide) |
| Shift | boost |
| R | reset the car |
| G | ask Byte, the guide |
| M | mute |

On phones and tablets: a joystick on the left, BRAKE and BOOST buttons on the right.

## Run it locally

The site is static: no build step and nothing to install. The browser needs a local web server, because ES modules don't load from `file://` addresses.

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## How it's built

- **Three.js r170** for the 3D scene, with a bloom pass that makes only the bright neon surfaces glow.
- **cannon-es 0.20** for physics. The car is a `RaycastVehicle`, a model where each wheel is a ray with its own spring and grip. On top of that are an arcade layer (steering that gets gentler with speed, a handbrake slide, boost, auto-righting) and crates and cones you can knock over.
- **Web Audio API** for the engine hum, bumps and the pad chime. Every sound is synthesised in the browser, so there are no audio files.
- Both libraries load from the jsDelivr CDN through an import map in `index.html`.

| File | What it owns |
|---|---|
| `src/projects.js` | **All the content.** Edit project text, stats, links and building positions here. |
| `main.js` | Renderer, chase camera, physics loop, and the wiring between modules |
| `src/world.js` | Sky, ocean, ground grid, roads, trees and pylons, props, ground lettering, moonlight |
| `src/car.js` | Car physics, driving feel and the neon car model |
| `src/buildings.js` | One building per project, holographic signs, pads, and detecting when the car is on a pad |
| `src/guide.js` | Byte: dialogue, tour, arrows, light beam, and help when someone is idle, lost or stuck |
| `src/ui.js`, `src/ui.css` | Loader, intro, HUD, minimap, project cards, keyboard and touch input |
| `src/audio.js` | Engine, bump and chime sounds |
| `CONTRACTS.md` | The interface each module was built against. Read it before changing a module. |

### Byte's lines and the tour

Everything Byte says is in `src/projects.js`: `lead` and `story` on each project, and `GUIDE` for the rest. `GUIDE.tour` sets the stops and their order.

### Driving off-road

Trees bend out of the way instead of blocking the car. If the car is pinned against something solid for half a second it slides along it or hops back, and it levels itself when it tips. In 200 simulated off-road drives with the accelerator held down, none stayed still for more than 2 seconds. The longest stop was 1.1 seconds.

On slower computers the island lowers its resolution, then turns off shadows, to stay smooth.

### Adding a project

Add an entry to `PROJECTS` in `src/projects.js` with an `id`, text, a `position: [x, z]` inside radius ~95, a `color`, and a `style`. The styles are factory, lab, office, tower, hq, dome, school, lighthouse, hive or hut. Roads, the minimap and pads update automatically.

## Where it lives

The island is the `island/` folder of the [okio repository](https://github.com/okiv21/okio). GitHub Pages serves it at https://okiv21.github.io/okio/island/. Pushing a change to `main` updates it.
