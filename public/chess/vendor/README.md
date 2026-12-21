# Chess's bundled libraries

Made by `node scripts/chess-vendor.mjs` from the npm registry at pinned versions and checksums
(`node scripts/chess-vendor.mjs --check` compares these files with the registry's). Nothing here is edited by hand.

| File | From | Licence |
|---|---|---|
| three.module.js, three.core.js, RoomEnvironment.js, BufferGeometryUtils.js | three 0.187.0 (https://github.com/mrdoob/three.js) | MIT, LICENSE-three.txt |
| chess.js | chess.js 1.4.0 (https://github.com/jhlywa/chess.js) | BSD-2-Clause, LICENSE-chess.js.txt |
| stockfish-19-lite-single.js, stockfish-19-lite-single.wasm | stockfish 19.0.2, the Stockfish.js build of Stockfish (https://github.com/nmrugg/stockfish.js, tag v19.0.2; engine source https://github.com/official-stockfish/Stockfish) | GPL-3.0, COPYING-stockfish.txt |

Stockfish is a separate program: the chess page starts it in a Web Worker and talks to it over UCI text messages.
It is not compiled into or linked with Mantel's code, which stays under Mantel's MIT licence. Its complete source
is at the links above.

The copies of chess.js and its licence leave out the author's email address in brackets on the copyright line, because this repo's pre-commit check refuses personal webmail addresses. The copyright notice itself is unchanged; `scripts/chess-vendor.mjs` makes that one edit and nothing else.
