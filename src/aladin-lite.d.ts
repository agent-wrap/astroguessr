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
    gotoRaDec(ra: number, dec: number): void
    setFoV(width: number): void
    on(event: "click", listener: (position: SkyEvent & { readonly isDragging: boolean }) => void): void
    on(event: "mouseMove" | "positionChanged", listener: (position: SkyEvent) => void): void
    on(event: "zoomChanged", listener: () => void): void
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
