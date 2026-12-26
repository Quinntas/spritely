declare module "gifenc" {
  export interface Encoder {
    writeFrame(index: Uint8Array, w: number, h: number, options?: { palette?: number[][]; delay?: number; transparent?: boolean; transparentIndex?: number; dispose?: number; repeat?: number }): void;
    finish(): void;
    bytes(): Uint8Array;
  }
  export const GIFEncoder: () => Encoder;
}
