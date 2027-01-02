# Orbit Viewer

A Windows desktop app that shows a realistic 3D Earth with every active satellite around it, placed using live data from [CelesTrak](https://celestrak.org).

## What it does

- **Live positions** of all active satellites, moving in real time.
- **Filters** by purpose (Starlink, navigation, weather and so on), by orbit height, or only those above your horizon now.
- **Search** by name or catalogue number. Selecting a satellite shows its altitude, speed, orbit, owner and launch, and draws its orbit, its path over the ground (dashed) and the area that can see it (circle).
- **3D models**: select a satellite and choose **See it in 3D**, double-click it, or scroll in on it: the model grows out of its dot in one continuous zoom. Drag to look around; scroll out or press `Esc` to go back. Tick **Has a 3D model** to list the ones that have one.
- **Time controls**: pause, rewind, speed up, or click the clock to jump to any date.
- **Passes over your location** for the next 7 days, with a sky chart, and whether the satellite would be sunlit in a dark sky.

Drag to turn the globe and scroll to zoom towards the pointer, down to about 7 km up, where motorways are clear. Point at a satellite to read about it in the details panel. `Space` pauses, `/` jumps to search, `F11` is full screen.

## Run it from source

Install [Node.js](https://nodejs.org) 22 or newer, then in this folder:

```
npm install
npm start
```

## Build it for Windows

```
npm run dist            # installer, with Start menu entry and uninstaller
npm run dist:portable   # one .exe that runs without installing
```

Either one appears in `release/`. Build the installer on Windows; the portable version can be built anywhere. They aren't code-signed, so Windows SmartScreen will warn the first time you run one: choose **More info**, then **Run anyway**.

## Good to know

- Satellite data is saved on your computer, so the app opens without internet using the last download. The very first run needs internet. Detailed Earth pictures are streamed as you zoom in, so without internet the ground looks blurry up close.
- 3D models are always at true scale. Until you are close enough to see a craft (about 30 km for the space station), a dot marks where it is. Dots are markers and show position, not size.
- City lights at night are only mapped to about 500 m, so low down they softly light the ground instead of showing single streets.
- CelesTrak updates every two hours and blocks programs that download more often, so the app doesn't either.
- Positions are best within a few days of the latest data. The app says so when you go further than a week.
- CelesTrak's list doesn't give a satellite's purpose, so the groups are worked out from names and some satellites land in "Everything else".
- 3D models: 47 satellites use NASA's own models. Another 28 use NASA's model of a close relative, and Starlink, OneWeb, GPS and Tiangong use simplified shapes made for this app. The close-up says which. Which way a craft points is approximate, because that isn't in the data.
- Clouds and stars are decoration, not current weather or a star chart.
- Your location is stored only on your computer.

## Code

| Path | What it is |
| --- | --- |
| `src/main` | App window, data download and saved copy |
| `src/renderer` | Globe, panels, and the worker that computes positions |
| `src/shared/orbits.js` | Orbit, shadow and pass calculations |
| `src/shared/about.js` | The description of each satellite |
| `src/renderer/earth.js` | Earth, and the map pictures streamed in close up |
| `src/renderer/closeup.js` | The zoom from globe to 3D model |
| `src/shared/models.js` | Which satellites have a 3D model |
| `test` | Tests: `npm test` |

## Credits

Satellite data: CelesTrak. Spacecraft models: [NASA 3D Resources](https://github.com/nasa/NASA-3D-Resources), simplified and compressed for this app; NASA does not endorse it. Earth textures: [Solar System Scope](https://www.solarsystemscope.com/textures/) (CC BY 4.0), resized and merged by the three.js project. Detailed Earth imagery: [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2017 & 2018), [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), so this app must stay non-commercial while it uses it. Night lights: NASA Black Marble, from NASA GIBS. Town list: [GeoNames](https://www.geonames.org) (CC BY 4.0). Built with Electron, three.js and satellite.js.
