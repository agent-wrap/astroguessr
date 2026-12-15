#!/bin/sh
set -eu

# Start Vite on port 5177 before you run this test with agent-browser.
base=${1:-http://localhost:5177/astroguessr/}
export AGENT_BROWSER_SESSION="astroguessr-thumbnails-test-$$"
trap 'agent-browser close' EXIT
agent-browser open about:blank
agent-browser network route '**/frames/*-960.webp' --abort
agent-browser open "${base}#/gallery"

check_preview() {
  agent-browser wait "$1 .journal-sky-status"
  agent-browser eval "(() => {
    const frame = document.querySelector('$1');
    const label = frame.querySelector('.journal-sky-status');
    if (frame.textContent !== 'No preview' || frame.querySelector('img') ||
        label.scrollWidth > frame.clientWidth || label.scrollHeight > frame.clientHeight ||
        !frame.getBoundingClientRect().width || !frame.getBoundingClientRect().height)
      throw new Error('Expected a reserved fallback without a broken image');
  })()"
}

catalog='.gallery-card[data-gallery-id="catalog:4c3c6aa26233"]'
check_preview "$catalog .journal-observation-frame"
agent-browser click "$catalog"
agent-browser wait "$catalog[aria-pressed=true]"
for width in 390 360; do
  agent-browser set viewport "$width" 844
  check_preview "$catalog .journal-observation-frame"
done
agent-browser set viewport 1280 800

agent-browser network route '**/mosaics/large-magellanic-cloud.webp' --abort
agent-browser open "${base}#/gallery"
agent-browser reload
agent-browser wait '.gallery-card'
agent-browser eval '(() => {
  const card = [...document.querySelectorAll(".gallery-card")].find(c => c.ariaLabel === "Large Magellanic Cloud Roman");
  if (!card) throw new Error("Missing featured mosaic");
  card.dataset.testMosaic = "";
})()'
check_preview '.gallery-card[data-test-mosaic] .journal-observation-frame'

agent-browser find role button click --name Home
agent-browser storage local set astra-tour-pip 1
agent-browser reload
agent-browser find text 'Easy' click --exact
for source in Hubble Roman Spitzer Euclid; do
  agent-browser find role button click --name "$source"
done
agent-browser find role button click --name START
agent-browser find role button click --name 'Switch to Guess'
agent-browser find role button click --name 'LOCK COORDINATES'
agent-browser wait '.flight[data-phase=Reveal]'
agent-browser find role button click --name Home
agent-browser find role button click --name ASTRODEX
check_preview '.journal-attempt .journal-observation-frame'
agent-browser click '.journal-attempt'
agent-browser wait '.flight[data-phase=Review]'
