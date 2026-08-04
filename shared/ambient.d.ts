declare module "@vercel/speed-insights/react" {
  export function SpeedInsights(): JSX.Element | null;
}

declare module "@napi-rs/canvas" {
  export const DOMMatrix: typeof globalThis.DOMMatrix;
  export const ImageData: typeof globalThis.ImageData;
  export const Path2D: typeof globalThis.Path2D;
  export function createCanvas(width: number, height: number): {
    getContext(type: "2d"): CanvasRenderingContext2D;
    toBuffer(mimeType?: string): Buffer;
  };
}

declare module "pdfjs-dist/legacy/build/pdf.mjs" {
  export const GlobalWorkerOptions: { workerSrc: string };
  export function getDocument(options: Record<string, unknown>): {
    promise: Promise<{
      numPages: number;
      getPage(pageNumber: number): Promise<{
        getTextContent(options?: Record<string, unknown>): Promise<{ items: Array<{ str?: string; transform?: number[]; width?: number }> }>;
        getViewport(options: { scale: number }): unknown;
        render(options: Record<string, unknown>): { promise: Promise<void> };
        cleanup(): void;
      }>;
      destroy(): Promise<void>;
    }>;
  };
}
