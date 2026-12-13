import { Context, Layer } from "effect"

type PreferenceStore = Pick<Storage, "getItem" | "setItem" | "removeItem">
export class BrowserPreferences extends Context.Service<BrowserPreferences, PreferenceStore>()("astroguessr/BrowserPreferences") {
  static readonly live = Layer.succeed(BrowserPreferences, {
    getItem: key => {
      try { return window.localStorage.getItem(key) } catch { return null }
    },
    setItem: (key, value) => {
      try { window.localStorage.setItem(key, value) } catch { /* Preferences are optional. */ }
    },
    removeItem: key => {
      try { window.localStorage.removeItem(key) } catch { /* Preferences are optional. */ }
    },
  })
}
