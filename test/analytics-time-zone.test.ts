import assert from "node:assert/strict"
import { test } from "node:test"
import { allowsAnalyticsTimeZone } from "../src/analytics-time-zone.js"

await test("excludes each EU member state's time zones and requested territory zones", () => {
  for (const zone of [
    "Europe/Vienna", "Europe/Brussels", "Europe/Sofia", "Europe/Zagreb", "Asia/Nicosia",
    "Europe/Prague", "Europe/Copenhagen", "Europe/Tallinn", "Europe/Helsinki", "Europe/Paris",
    "Europe/Berlin", "Europe/Athens", "Europe/Budapest", "Europe/Dublin", "Europe/Rome",
    "Europe/Riga", "Europe/Vilnius", "Europe/Luxembourg", "Europe/Malta", "Europe/Amsterdam",
    "Europe/Warsaw", "Europe/Lisbon", "Europe/Bucharest", "Europe/Bratislava", "Europe/Ljubljana",
    "Europe/Madrid", "Europe/Stockholm", "Europe/Mariehamn", "Europe/Busingen",
    "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Azores", "Africa/Ceuta", "Indian/Reunion",
    "Indian/Mayotte", "America/Guadeloupe", "America/Martinique", "America/Cayenne",
    "America/St_Barthelemy", "America/Marigot",
  ]) assert.equal(allowsAnalyticsTimeZone(zone), false, zone)
})

await test("excludes UK, Crown Dependency, Swiss, Liechtenstein and legacy time zones", () => {
  for (const zone of [
    "Europe/London", "Europe/Belfast", "Europe/Guernsey", "Europe/Isle_of_Man", "Europe/Jersey",
    "Europe/Zurich", "Europe/Vaduz", "Europe/Nicosia", "Asia/Famagusta", "GB", "GB-Eire",
    "Eire", "Poland", "Portugal", "europe/london",
  ]) assert.equal(allowsAnalyticsTimeZone(zone), false, zone)
})

await test("allows recognized time zones outside the exclusion list", () => {
  for (const zone of [
    "America/New_York", "US/Eastern", "Asia/Tokyo", "Australia/Sydney", "Africa/Cairo",
    "Europe/Oslo", "Europe/Kyiv", "Atlantic/Bermuda", "Atlantic/Faroe", "Atlantic/Stanley",
  ]) assert.equal(allowsAnalyticsTimeZone(zone), true, zone)
})

await test("excludes missing, unknown and non-geographic time zones", () => {
  for (const zone of [
    undefined, "", "Europe/Unknown", "Unknown", "Etc/Unknown", "UTC", "Etc/UTC", "GMT", "Etc/GMT+1", "+01:00", "CET",
  ]) assert.equal(allowsAnalyticsTimeZone(zone), false, String(zone))
})
