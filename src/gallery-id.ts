export type GalleryId = `catalog:${string}` | `roman:${string}` | `roman:${string}:${number}:${number}:${number}:${number}`

const word = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const nonnegative = /^(0|[1-9][0-9]{0,4})$/
const positive = /^[1-9][0-9]{0,4}$/

export function parseGalleryId(value: string): GalleryId | undefined {
  if (value.length > 112) return undefined
  const parts = value.split(":")
  const [kind, id, x, y, w, h] = parts
  if (!id || id.length > 80 || !word.test(id)) return undefined
  if (parts.length === 2) {
    if (kind === "catalog") return `catalog:${id}`
    if (kind === "roman") return `roman:${id}`
  }
  if (kind !== "roman" || parts.length !== 6 || !x || !y || !w || !h ||
      !nonnegative.test(x) || !nonnegative.test(y) || !positive.test(w) || !positive.test(h)) return undefined
  const left = Number(x), top = Number(y), width = Number(w), height = Number(h)
  if (left + width > 16_384 || top + height > 16_384 || 3 * width !== 4 * height) return undefined
  return `roman:${id}:${left}:${top}:${width}:${height}`
}
