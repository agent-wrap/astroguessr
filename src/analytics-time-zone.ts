const excludedTimeZones = new Set([
  "Europe/Amsterdam", "Europe/Athens", "Europe/Berlin", "Europe/Bratislava", "Europe/Brussels",
  "Europe/Bucharest", "Europe/Budapest", "Europe/Busingen", "Europe/Copenhagen", "Europe/Dublin",
  "Europe/Helsinki", "Europe/Lisbon", "Europe/Ljubljana", "Europe/Luxembourg", "Europe/Madrid",
  "Europe/Malta", "Europe/Mariehamn", "Europe/Paris", "Europe/Prague", "Europe/Riga",
  "Europe/Rome", "Europe/Sofia", "Europe/Stockholm", "Europe/Tallinn", "Europe/Vienna",
  "Europe/Vilnius", "Europe/Warsaw", "Europe/Zagreb", "Asia/Nicosia", "Asia/Famagusta", "Europe/Nicosia",
  "Africa/Ceuta", "Atlantic/Azores", "Atlantic/Canary", "Atlantic/Madeira",
  "America/Cayenne", "America/Guadeloupe", "America/Marigot", "America/Martinique", "America/St_Barthelemy",
  "Indian/Mayotte", "Indian/Reunion",
  "Europe/London", "Europe/Belfast", "Europe/Guernsey", "Europe/Isle_of_Man", "Europe/Jersey",
  "Europe/Vaduz", "Europe/Zurich",
].map(zone => zone.toLowerCase()))

export function allowsAnalyticsTimeZone(timeZone: string | undefined): boolean {
  if (!timeZone || excludedTimeZones.has(timeZone.toLowerCase())) return false
  // A fixed offset or an abbreviation cannot identify a region.
  if (!timeZone.includes("/") || /^Etc\//i.test(timeZone)) return false
  try {
    new Intl.DateTimeFormat("en", { timeZone })
    return true
  } catch {
    return false
  }
}

export function browserAllowsAnalytics(): boolean {
  try {
    return allowsAnalyticsTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
  } catch {
    return false
  }
}
