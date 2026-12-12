declare module "aladin-lite" {
  type Point = readonly [number, number]
  interface Graphic {}
  interface Overlay {
    add(graphic: Graphic): void
    removeAll(): void
  }
  interface Source {}
  export interface Catalog {
    addSources(sources: readonly Source[]): void
    removeAll(): void
    hide(): void
    show(): void
  }
  interface SkyEvent {
    readonly ra: number
    readonly dec: number
  }
  export interface Aladin {
    addOverlay(layer: Overlay): void
    addCatalog(catalog: Catalog): void
    removeOverlay(catalog: Catalog): void
    getRaDec(): Iterable<number>
    getFov(): Point
    getSize(): Point
    getRotation(): number
    gotoRaDec(ra: number, dec: number): void
    setFoV(width: number): void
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
    HiPS(url: string, options: {
      readonly name: string; readonly maxOrder: number; readonly tileSize: number; readonly creatorDid: string
      readonly skyFraction: number; readonly cooFrame: "equatorial"; readonly imgFormat: "jpeg"
    }): object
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
