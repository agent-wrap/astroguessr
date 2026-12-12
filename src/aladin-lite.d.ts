declare module "aladin-lite" {
  type Point = readonly [number, number]
  interface Graphic {}
  interface Overlay {
    add(graphic: Graphic): void
    removeAll(): void
  }
  interface SkyEvent {
    readonly ra: number
    readonly dec: number
  }
  export interface Aladin {
    addOverlay(layer: Overlay): void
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
    graphicOverlay(options: { readonly color: string; readonly lineWidth: number; readonly name: string }): Overlay
    polygon(points: readonly Point[]): Graphic
    circle(ra: number, dec: number, radius: number): Graphic
  }
  export default A
}
