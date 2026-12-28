// Hands the mic's sound to the page in pieces of a tenth of a second (public/speak.mjs). It keeps nothing.
const PIECE = 1600;
class Pieces extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(PIECE);
    this.at = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (const x of channel) {
        this.piece[this.at++] = x;
        if (this.at === PIECE) {
          this.port.postMessage(this.piece);
          this.piece = new Float32Array(PIECE);
          this.at = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("speak-pieces", Pieces);
