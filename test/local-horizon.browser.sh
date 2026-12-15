#!/bin/sh
set -eu

# Start Vite before running this test. The fixture replaces geolocation before Explore loads.
base=${1:-http://localhost:5177/}
fixture=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/fixtures/horizon-browser.js
export AGENT_BROWSER_SESSION="astroguessr-horizon-test-$$"
trap 'agent-browser close' EXIT

open_overlays() {
  agent-browser find role button click --name 'Overlays'
  agent-browser wait '.local-horizon-control button:not([disabled])'
}

toggle() {
  agent-browser click '.local-horizon-control button'
}

horizon_path='document.querySelector("[data-local-horizon] path")'
wait_horizon() {
  agent-browser wait --fn "Boolean($horizon_path.getAttribute('d')) && $horizon_path.parentElement.getAttribute('display') !== 'none'"
}

wait_clear() {
  agent-browser wait --fn "document.querySelector('[data-local-horizon]')?.getAttribute('display') === 'none'"
}

if [ "${2:-desktop}" = "compact" ]; then
  for width in 390 360; do
    agent-browser --init-script "$fixture" open about:blank
    agent-browser set viewport "$width" 844
    agent-browser open "${base}#/explore"
    agent-browser wait 'main[data-phase=Explore][data-atlas-ready] .phone-top'
    agent-browser find role button click --name 'Tools'
    open_overlays
    agent-browser eval 'if (document.querySelector(".local-horizon-control button").getBoundingClientRect().height < 44) throw new Error("Short touch target")'
    toggle
    agent-browser wait --text 'The ticks point above'
    agent-browser press Escape
    wait_horizon
    agent-browser close
  done
  printf '%s\n' 'Compact Explore horizon browser checks passed.'
  exit
fi

agent-browser --args '--disable-background-timer-throttling,--disable-renderer-backgrounding,--disable-backgrounding-occluded-windows' \
  --init-script "$fixture" open "${base}#/explore"
agent-browser set viewport 1280 800
agent-browser wait 'main[data-phase=Explore][data-atlas-ready]'
open_overlays
agent-browser wait --fn 'location.hash.includes("s=")'
agent-browser eval '(() => {
  const h = window.horizonTest;
  if (h.requests.length) throw new Error("Explore accessed geolocation by default");
  h.camera = () => JSON.stringify(JSON.parse(new URLSearchParams(location.hash.split("?")[1]).get("s")).camera);
  h.before = h.camera();
  h.storage = [JSON.stringify(localStorage), JSON.stringify(sessionStorage)];
  h.respond = "deny";
})()'
toggle
agent-browser wait --text 'Location access denied'
wait_clear
agent-browser eval '(() => {
  const h = window.horizonTest;
  if (h.camera() !== h.before) throw new Error("Denial moved the camera.");
  h.respond = "unavailable";
})()'
toggle
agent-browser wait --text 'Device location is unavailable'
agent-browser eval 'window.horizonTest.respond = "wait"'
toggle
agent-browser wait --text 'Location request in progress'
toggle
agent-browser wait --text 'The location stays on this device'
agent-browser eval 'window.horizonTest.pending()'
wait_clear
agent-browser eval '(() => {
  const h = window.horizonTest;
  if (h.camera() !== h.before) throw new Error("Cancel moved the camera.");
  h.respond = "allow";
})()'
agent-browser focus '.local-horizon-control button'
agent-browser press Space
agent-browser wait --text 'The ticks point above'
wait_horizon
agent-browser wait --fn 'JSON.parse(new URLSearchParams(location.hash.split("?")[1]).get("s")).camera.horizontalFov > 350'
agent-browser eval "(() => {
  const h = window.horizonTest;
  const options = h.requests.at(-1);
  if (h.requests.length !== 4 || h.watches || options.enableHighAccuracy !== false || options.maximumAge !== 0)
    throw new Error('Expected one approximate, uncached request per explicit activation');
  h.publicCamera = h.camera();
  h.firstPath = $horizon_path.getAttribute('d');
  h.snapshot = $horizon_path.getAttribute('d');
  h.now += 3600000;
})()"
agent-browser wait --fn "$horizon_path.getAttribute('d') !== window.horizonTest.snapshot"
agent-browser eval 'if (window.horizonTest.camera() !== window.horizonTest.publicCamera) throw new Error("The clock moved the camera")'

agent-browser press Escape
if [ -n "${HORIZON_EVIDENCE_DIR:-}" ]; then
  agent-browser screenshot "$HORIZON_EVIDENCE_DIR/explore-horizon.png"
fi
open_overlays
toggle
wait_clear
agent-browser wait --fn 'window.horizonTest.camera() === window.horizonTest.before'

agent-browser eval 'window.horizonTest.position = { latitude: -22.3141, longitude: 134.2782 }'
toggle
agent-browser wait --text 'The ticks point above'
wait_horizon
agent-browser wait --fn 'window.horizonTest.camera() === window.horizonTest.publicCamera'
agent-browser eval "(() => {
  const h = window.horizonTest;
  if (h.firstPath === $horizon_path.getAttribute('d')) throw new Error('The location did not change the overlay.');
  if (h.storage[0] !== JSON.stringify(localStorage) || h.storage[1] !== JSON.stringify(sessionStorage))
    throw new Error('Location activation changed browser storage.');
  const resources = performance.getEntriesByType('resource').map(r => r.name);
  const forbidden = /38[.]1234|-98[.]5678|-22[.]3141|134[.]2782|38[.]12|-98[.]57|-22[.]31|134[.]28/;
  if (resources.some(url => forbidden.test(url)) || forbidden.test(decodeURIComponent(location.href)))
    throw new Error('A location value appeared in a resource request or address.');
})()"
agent-browser press Escape
agent-browser find role button click --name 'Share view'
agent-browser wait --fn '(() => {
  const share = document.querySelector(".explore-share input");
  return share && JSON.stringify(JSON.parse(new URLSearchParams(share.value.split("?")[1]).get("s")).camera) === window.horizonTest.publicCamera;
})()'
agent-browser find role button click --name 'Close share link'

agent-browser find role button click --name 'Projection'
for id in MOL TAN STG SIN ZEA MER AIT; do
  agent-browser find text "· $id" click
  agent-browser wait --fn "JSON.parse(new URLSearchParams(location.hash.split('?')[1]).get('s')).camera.projection === '$id'"
  agent-browser eval "if ($horizon_path.getAttribute('d').match(/NaN|Infinity/)) throw new Error('Invalid path in $id')"
done
agent-browser press Escape
agent-browser eval 'window.horizonTest.moved = window.horizonTest.camera()'
open_overlays
toggle
wait_clear
agent-browser wait --fn 'window.horizonTest.camera() === window.horizonTest.moved'
toggle
wait_horizon
agent-browser press Escape

agent-browser eval 'location.hash = "#/gallery"'
agent-browser wait 'main[data-phase=Gallery]'
agent-browser eval 'if (document.querySelector(".local-horizon-control, [data-local-horizon]:not([display=none])")) throw new Error("Private overlay remained on route change")'
agent-browser eval 'location.hash = "#/explore"'
agent-browser wait 'main[data-phase=Explore]'
agent-browser eval 'if (document.querySelector("[data-local-horizon]:not([display=none])")) throw new Error("Private overlay returned after navigation")'
printf '%s\n' 'Explore horizon browser checks passed.'
