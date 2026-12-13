declare module "aladin-lite" {
  type Point = readonly [number, number]
  interface Graphic {}
  interface Overlay {
    add(graphic: Graphic): void
    removeAll(): void
    draw(context: CanvasRenderingContext2D): void
  }
  interface Source {}
  export interface Catalog {
    addSources(sources: readonly Source[]): void
    removeAll(): void
    hide(): void
    show(): void
  }
  export interface HiPSMetadata {
    readonly name: string
    readonly creatorDid: string
    readonly maxOrder: number
    readonly tileSize: number
    readonly skyFraction: number
    readonly cooFrame: "equatorial" | "galactic"
    readonly imgFormat: "jpeg" | "png" | "webp"
    readonly opacity?: number
    readonly errorCallback?: () => void
  }
  export interface HiPSLayer {
    readonly layer: string
    getOpacity(): number
    setOpacity(opacity: number): void
  }
  interface SkyEvent {
    readonly ra: number
    readonly dec: number
  }
  export interface Aladin {
    addOverlay(layer: Overlay): void
    addCatalog(catalog: Catalog): void
    removeOverlay(catalog: Catalog): void
    setOverlayImageLayer(layer: HiPSLayer, name: string): HiPSLayer
    removeImageLayer(name: string): void
    getStackLayers(): readonly string[]
    readonly view: { swapLayers(first: string, second: string): void; requestRedraw(): void; readonly wasm: { isInerting(): boolean } }
    setCooGrid(options: { readonly enabled: boolean; readonly opacity: number }): void
    getRaDec(): Iterable<number>
    getFov(): Point
    getSize(): Point
    getRotation(): number
    gotoRaDec(ra: number, dec: number): void
    setFoV(width: number): void
    setProjection(name: string): void
    setRotation(degrees: number): void
    pix2world(x: number, y: number, frame: "icrs"): Point | undefined
    world2pix(ra: number, dec: number, frame: "icrs"): Point | undefined
    on(event: "click", listener: ((position: SkyEvent & { readonly isDragging: boolean }) => void) | undefined): void
    on(event: "positionChanged", listener: ((position: SkyEvent & { readonly dragging: boolean }) => void) | undefined): void
    on(event: "rotationChanged", listener: (() => void) | undefined): void
  }
  const A: {
    readonly init: Promise<void>
    aladin(host: HTMLElement, options: Readonly<Record<string, boolean | number | string | object>>): Aladin
    HiPS(url: string, options: HiPSMetadata): HiPSLayer
    catalog(options: {
      readonly name: string; readonly color: string; readonly shape: "circle"; readonly sourceSize: number
      readonly displayLabel: boolean; readonly labelColumn: string
    }): Catalog
    source(ra: number, dec: number, data: Readonly<Record<string, string>>): Source
    graphicOverlay(options: { readonly color: string; readonly lineWidth: number; readonly name: string }): Overlay
    polygon(points: readonly Point[]): Graphic
    circle(ra: number, dec: number, radius: number): Graphic
  }
  export default A
}
