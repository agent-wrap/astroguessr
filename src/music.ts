import { Schema } from "effect"

export const MusicState = Schema.Literals(["Off", "Starting", "Playing", "Unavailable"])
type State = typeof MusicState.Type
const key = "astra-music"

function storedPreference() {
  try {
    return localStorage.getItem(key) === "1"
  } catch {
    return false
  }
}

export function bindMusic(root: HTMLElement, source: string, notify: (state: State) => void) {
  const lifecycle = new AbortController()
  let resumeOnGesture = storedPreference()
  let audio: HTMLAudioElement | undefined
  let state: State = "Off"
  let attempt = 0

  function setState(next: State) {
    state = next
    notify(next)
  }
  function remember(enabled: boolean) {
    try {
      localStorage.setItem(key, enabled && "1" || "0")
    } catch {
      // Playback remains available without storage.
    }
  }
  function unload() {
    if (!audio) return
    const old = audio
    audio = undefined
    old.pause()
    old.removeAttribute("src")
    old.load()
  }
  function failed() {
    attempt++
    unload()
    remember(false)
    setState("Unavailable")
  }
  function play() {
    const request = ++attempt
    if (!audio) {
      const player = document.createElement("audio")
      player.loop = true
      player.volume = 0.5
      player.addEventListener("error", () => {
        if (audio === player) failed()
      }, { signal: lifecycle.signal })
      player.src = source
      audio = player
    }
    setState("Starting")
    void audio.play().then(() => {
      if (request !== attempt) return
      remember(true)
      setState("Playing")
    }, () => {
      if (request === attempt) failed()
    })
  }

  // Call play from the trusted click itself rather than a scheduled UI effect.
  root.addEventListener("click", event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const toggle = event.target.closest("button[data-music-toggle]")
    if (!toggle && !resumeOnGesture) return
    resumeOnGesture = false
    if (state === "Playing" || state === "Starting") {
      attempt++
      audio?.pause()
      remember(false)
      setState("Off")
    } else play()
  }, { capture: true, signal: lifecycle.signal })

  return () => {
    attempt++
    lifecycle.abort()
    unload()
  }
}
