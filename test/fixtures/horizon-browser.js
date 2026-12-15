/** @type {PositionOptions[]} */
const requests = []
const horizonTest = {
  requests, watches: 0,
  position: { latitude: 38.1234, longitude: -98.5678 },
  now: Date.UTC(2026, 11, 15, 12),
  respond: "allow",
  pending: () => {},
}
Object.defineProperty(window, "horizonTest", { value: horizonTest })
Object.defineProperty(navigator, "geolocation", {
  configurable: true,
  value: {
    /**
     * @param {PositionCallback} success
     * @param {PositionErrorCallback} failure
     * @param {PositionOptions} options
     */
    getCurrentPosition(success, failure, options) {
      horizonTest.requests.push(options)
      horizonTest.pending = () => {
        if (horizonTest.respond === "deny") failure({ code: 1, message: "Synthetic denial", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 })
        else if (horizonTest.respond === "unavailable") failure({ code: 2, message: "Synthetic failure", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 })
        else {
          const { latitude, longitude } = horizonTest.position
          /** @type {GeolocationCoordinates} */
          const coords = {
            latitude, longitude, accuracy: 1500, altitude: null, altitudeAccuracy: null, heading: null, speed: null,
            toJSON() { return {} },
          }
          success({ coords, timestamp: horizonTest.now, toJSON() { return {} } })
        }
      }
      if (horizonTest.respond !== "wait") setTimeout(horizonTest.pending, 0)
    },
    watchPosition() { return ++horizonTest.watches },
  },
})
const readClock = Date.now.bind(Date)
const started = readClock()
Date.now = () => horizonTest.now + readClock() - started
