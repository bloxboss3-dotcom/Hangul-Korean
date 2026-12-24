# The chess engine

`stockfish-19-lite-single.js` and `stockfish-19-lite-single.wasm` are
Stockfish.js 19.0.2, the small single-threaded WebAssembly build, exactly as
published in the `stockfish` package on npm. Nothing here has been modified.

- Stockfish: https://github.com/official-stockfish/Stockfish
- Stockfish.js (the WebAssembly port, and the source for these two files):
  https://github.com/nmrugg/stockfish.js
- Licence: GNU General Public License v3, in `COPYING.txt`.

The app runs it as a separate program in a web worker and talks to it in
plain text (the UCI protocol). To update it, take the two files of the same
name pattern from a newer release of the npm package, change the file name in
`Engine` in `index.html`, and re-measure the bots with
`node tools/chess-bots.mjs`: a different engine plays differently at the same
settings.

The single-threaded build is deliberate. The threaded one needs
cross-origin isolation headers that GitHub Pages cannot send.
