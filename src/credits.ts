import type { Observation } from "./catalog.js"
import { skySurveys, type SkySurveyId } from "./imagery-layers.js"
import type { MosaicBoard } from "./mosaic.js"

export type CreditLink = Readonly<{ label: string; href: string }>
export type CreditEntry = Readonly<{
  id: string
  title: string
  credit: string
  description: string
  links: readonly CreditLink[]
}>
export type CreditSection = Readonly<{
  id: string
  title: string
  description: string
  entries: readonly CreditEntry[]
}>

type CatalogCredits = Readonly<{ observations: readonly Observation[]; boards: readonly MosaicBoard[] }>
const repository = "https://github.com/agent-wrap/astroguessr"
const ccBy = "https://creativecommons.org/licenses/by/4.0/"
const ccBySa = "https://creativecommons.org/licenses/by-sa/4.0/"
const nasaMedia = "https://www.nasa.gov/nasa-brand-center/images-and-media/"
const euclidCredits = "https://www.cosmos.esa.int/web/euclid/ero-credits"
const aladin = "https://aladin.cds.unistra.fr/AladinLite/"
const link = (label: string, href: string): CreditLink => ({ label, href })
const entry = (id: string, title: string, credit: string, description: string, ...links: readonly CreditLink[]): CreditEntry =>
  ({ id, title, credit, description, links })

const surveyTerms: Readonly<Record<SkySurveyId, Readonly<{ description: string; links: readonly CreditLink[] }>>> = {
  dss2: {
    description: "Default optical layer. Color HiPS retains the rights of the original plates. MAST lists CC BY-NC-SA 4.0; it does not allow for-profit use.",
    links: [link("DSS data-use policy and copyright holders", "https://archive.stsci.edu/publishing/data-use#section-95dab389-f4b4-4a52-8985-dcbfb908d8f2"),
      link("CC BY-NC-SA 4.0", "https://creativecommons.org/licenses/by-nc-sa/4.0/")],
  },
  panstarrs: {
    description: "Pan-STARRS1 Science Consortium and MAST; DR1 i/r/g composite.",
    links: [link("Pan-STARRS data release and acknowledgements", "https://archive.stsci.edu/panstarrs/")],
  },
  sdss9: {
    description: "SDSS-III DR9. Commercial use requires explicit approval from the Astrophysical Research Consortium (ARC).",
    links: [link("DR9 data terms", "https://www.sdss3.org/dr9/"),
      link("Official SDSS-III acknowledgement", "https://www.sdss3.org/collaboration/boiler-plate.php")],
  },
  "2mass": {
    description: "The University of Massachusetts and IPAC/Caltech carried out 2MASS with NASA and NSF funding. The color layer uses J, H and K bands.",
    links: [],
  },
  allwise: {
    description: "NASA/IPAC WISE Atlas; this layer maps W4, W2 and W1 to color.",
    links: [link("AllWISE data release", "https://wise2.ipac.caltech.edu/docs/release/allwise/")],
  },
  fermi: {
    description: "Fermi LAT gamma-ray intensity. NASA SkyView identifies the underlying intensity maps as public domain.",
    links: [link("NASA SkyView source", "https://skyview.gsfc.nasa.gov/current/cgi/moreinfo.pl?survey=Fermi%205")],
  },
  erosita: { description: "German DR1 footprint from SRG/eROSITA; three X-ray rate-image bands.", links: [] },
  chandra: {
    description: "Sparse, pointed observations from the Chandra Data Archive.",
    links: [link("Chandra acknowledgement", "https://cxc.harvard.edu/cda/acknowledgment.html")],
  },
  xmm: {
    description: "XMM-Newton EPIC X-ray observations from the ESA Science Archive.",
    links: [link("ESASky acknowledgements", "https://www.cosmos.esa.int/web/esdc/esasky-credits")],
  },
  galex: { description: "NASA GALEX General Release 6 All-Sky Imaging Survey, ultraviolet.", links: [] },
}

const missions: readonly CreditEntry[] = [
  entry("hubble", "Hubble Space Telescope", "NASA, ESA, STScI and the teams credited on each release.", "Optical observations and calibrated archive data.",
    link("Hubble mission", "https://science.nasa.gov/mission/hubble/"), link("ESA/Hubble image terms", "https://esahubble.org/copyright/")),
  entry("webb", "James Webb Space Telescope", "NASA, ESA, CSA, STScI and the teams credited on each release.", "Infrared observations and calibrated archive data.",
    link("Webb mission", "https://science.nasa.gov/mission/webb/"), link("ESA/Webb image terms", "https://esawebb.org/copyright/")),
  entry("roman", "Nancy Grace Roman Space Telescope", "NASA, STScI, Caltech/IPAC and the teams credited on each release.", "Release observations and registered cutouts from the Large Magellanic Cloud and Galactic Center mosaics.",
    link("Roman mission", "https://science.nasa.gov/mission/roman-space-telescope/"), link("NASA media guidelines", nasaMedia)),
  entry("spitzer", "Spitzer Space Telescope", "NASA, JPL-Caltech and the SINGS team.", "Infrared composites rendered and cropped from SINGS science FITS data.",
    link("Spitzer mission", "https://science.nasa.gov/mission/spitzer/"), link("SINGS archive", "https://irsa.ipac.caltech.edu/data/SPITZER/SINGS/galaxies/"),
    link("NASA media guidelines", nasaMedia)),
  entry("euclid", "Euclid", "Data from ESA/Euclid/Euclid Consortium/NASA/ERO2024.", "Early Release Observations rendered and cropped from science data. Follow the official ERO credit guidance.",
    link("Euclid mission", "https://www.cosmos.esa.int/web/euclid"), link("Euclid ERO credits and terms", euclidCredits),
    link("Euclid ERO data archive", "https://euclid.esac.esa.int/dr/ero/")),
  entry("archives", "Observation archives", "STScI's Barbara A. Mikulski Archive for Space Telescopes and NASA/IPAC's Infrared Science Archive.",
    "Public calibrated products make it possible to check the sky geometry of the clues. Each product retains its own terms.",
    link("MAST and its data policy", "https://archive.stsci.edu/publishing/data-use"), link("NASA/IPAC IRSA", "https://irsa.ipac.caltech.edu/")),
]

const software: readonly CreditEntry[] = [
  entry("aladin", "Aladin Lite", "Centre de Données astronomiques de Strasbourg (CDS).",
    "The sky atlas renderer. The game bundles Aladin Lite 3.9.5 with a build-time change for touch handling and WASM delivery. LGPL-3.0-or-later.",
    link("Aladin Lite", aladin), link("Aladin Lite source and license", "https://github.com/cds-astro/aladin-lite"),
    link("AstroGuessr build changes", `${repository}/blob/main/vite.config.ts`)),
  entry("effect", "Effect and Effect UI", "Effect contributors.", "Effect handles typed operations and resources; the interface uses a pinned, unmodified Effect UI runtime (MIT).",
    link("Effect", "https://effect.website/"), link("Effect MIT license", "https://github.com/Effect-TS/effect/blob/main/LICENSE"),
    link("Pinned Effect UI source", "https://github.com/Effect-TS/ui/tree/9a74c8278e18ceea2ef0aa153d1b78fb69a8694a"),
    link("Vendored Effect UI MIT license", `${repository}/blob/main/vendor/effect-ui/LICENSE`)),
  entry("eva-ui", "EVA-UI Modern", "Evangelion UI contributors.", "Selected MIT-licensed Modern primitives and markup inform the control styling. Upstream artwork and brand marks are not used.",
    link("EVA-UI Modern", "https://www.ff.bio/ui/evangelion?theme=modern"), link("Vendored EVA-UI MIT license", `${repository}/blob/main/vendor/eva-modern/LICENSE`)),
  entry("fonts", "Geist and Geist Mono", "Vercel, distributed locally through Fontsource.", "The interface uses Latin variable-font subsets under SIL Open Font License 1.1.",
    link("Geist typefaces and license", "https://github.com/vercel/geist-font"), link("Geist on Fontsource", "https://fontsource.org/fonts/geist"),
    link("Geist Mono on Fontsource", "https://fontsource.org/fonts/geist-mono")),
  entry("toolchain", "Development tools", "TypeScript, Vite, Node.js, tsx, ESLint and typescript-eslint contributors.",
    "TypeScript (Apache-2.0) checks the application. Vite, tsx, ESLint and typescript-eslint (MIT) support the build and checks; Node.js runs the tooling.",
    link("TypeScript", "https://www.typescriptlang.org/"), link("Vite", "https://vite.dev/"), link("Node.js", "https://nodejs.org/"),
    link("tsx", "https://github.com/privatenumber/tsx"), link("ESLint", "https://eslint.org/"), link("typescript-eslint", "https://typescript-eslint.io/")),
  entry("offline", "Offline science tools", "Python, Astropy, Astroquery, astrometry.net, ExifTool and scientific Python contributors.",
    "Used for calibration checks, FITS and AVM handling, data preparation, image rendering and coverage calculation. These are not browser dependencies.",
    link("Astropy", "https://www.astropy.org/"), link("Astroquery", "https://astroquery.readthedocs.io/"),
    link("Astrometry.net", "https://astrometry.net/"), link("ExifTool", "https://exiftool.org/"),
    link("Python", "https://www.python.org/"), link("NumPy", "https://numpy.org/"), link("SciPy", "https://scipy.org/"),
    link("Pillow", "https://python-pillow.org/"), link("PyAVM", "https://github.com/astrofrog/pyavm"),
    link("Requests", "https://requests.readthedocs.io/"), link("Astropy HEALPix", "https://astropy-healpix.readthedocs.io/"),
    link("MOCPy", "https://cds-astro.github.io/mocpy/"), link("Science build and provenance", `${repository}/blob/main/SCIENCE.md`)),
  entry("droid", "Made with Droid", "Factory.", "Droid assisted the development of AstroGuessr.",
    link("Factory Droid", "https://factory.ai/"), link("AstroGuessr source", repository)),
]

function httpsLink(label: string, href: string): readonly CreditLink[] {
  if (!URL.canParse(href) || !href.startsWith("https://")) return []
  return [link(label, href)]
}

function observationTerms(observation: Observation): readonly CreditLink[] {
  if (observation.license.startsWith("CC BY 4.0")) return [link("CC BY 4.0", ccBy)]
  if (observation.license.startsWith("NASA media usage guidelines")) return [link("NASA media guidelines", nasaMedia)]
  if (observation.license.startsWith("Euclid ERO data")) return [link("Euclid ERO credits and terms", euclidCredits)]
  return []
}

export function creditSections(base: string, catalog?: CatalogCredits): readonly CreditSection[] {
  const notice = (file: string) => `${base.replace(/\/?$/, "/")}${file}`
  const observations = catalog?.observations.map(item => entry(`observation-${item.id}`, item.name, item.credit,
    `${item.telescope} · ${item.instrument}. ${item.license} Distance reference: ${item.distanceCitation}`,
    ...httpsLink("Original observation", item.source), ...httpsLink("Distance source", item.distanceSource),
    ...httpsLink(item.apod && `Featured on APOD · ${item.apod.date}` || "APOD", item.apod?.url ?? ""),
    ...observationTerms(item))) ?? []
  const mosaics = catalog?.boards.map(board => entry(`mosaic-${board.id}`, `${board.title} (Roman mosaic)`,
    board.credit, `${board.license}. In-game clues use registered cutouts from this release.`,
    ...httpsLink("Original Roman mosaic", board.source), link("NASA media guidelines", nasaMedia))) ?? []
  return [
    { id: "missions", title: "Observations and archives",
      description: "Thank you to the scientists, engineers and archive teams who calibrate observations, publish them with metadata, and maintain the archives that make this game possible.", entries: missions },
    { id: "surveys", title: "Sky survey layers",
      description: "Live HiPS imagery comes from the credited providers. Public access and HiPS packaging terms do not override the rights of the original data or grant blanket permission to rehost or reuse it.", entries: [
        ...skySurveys.map(meta => entry(`survey-${meta.id}`, meta.label, meta.credit, surveyTerms[meta.id].description,
          link("Survey provider and credits", meta.creditUrl), link("HiPS properties", `${meta.url}/properties`), ...surveyTerms[meta.id].links)),
        entry("hips", "HiPS and MOC", "CDS, the survey producers, and the International Virtual Observatory Alliance (IVOA).",
          "HiPS organizes image tiles; MOC describes sky coverage. CDS lists ODbL-1.0 packaging metadata for several layers; the underlying observations retain their own terms.",
          link("IVOA HiPS specification", "https://www.ivoa.net/documents/HiPS/"), link("IVOA MOC specification", "https://www.ivoa.net/documents/MOC/"),
          link("ODbL 1.0", "https://opendatacommons.org/licenses/odbl/1-0/"), link("Survey source and rights register", `${repository}/blob/main/SURVEYS.md`)),
      ] },
    { id: "overlays", title: "Overlays, coordinates and distances",
      description: "Positions and labels are useful guides, not guarantees of the distance or physical size of an object. Label distances are separate from the scored observation distances.", entries: [
        entry("stars", "Named stars", "David Nash's HYG Stellar Database v4.1 (Astronexus): Hipparcos, the Yale Bright Star Catalog and Gliese.",
          "Selected named stars and converted J2000 positions, with rounded light-year distances for nearby stars only. Adapted data: CC BY-SA 4.0.",
          link("HYG database", "https://www.astronexus.com/projects/hyg"), link("CC BY-SA 4.0", ccBySa)),
        entry("constellations", "Constellation figures and boundaries", "Stellarium Modern sky culture contributors, HYG, the IAU and Astropy's Roman 1987 boundary table.",
          "The adapted figure and label data are CC BY-SA 4.0; no Stellarium artwork is included. The IAU defines official regions and names, not the stick figures.",
          link("Stellarium Modern v25.4", "https://github.com/stellarium/stellarium/blob/v25.4/skycultures/modern/description.md"),
          link("IAU constellations", "https://www.iau.org/IAU/IAU/Astronomy-FAQs/Constellations.aspx"), link("CC BY-SA 4.0", ccBySa)),
        entry("galaxies", "Galaxy labels", "Mattia Verga and OpenNGC contributors, NASA/IPAC NED, and NASA observing summaries.",
          "Selected galaxy landmarks and converted coordinates; the adapted label data are CC BY-SA 4.0. Distance references and modifications are in the full notice.",
          link("OpenNGC", "https://github.com/mattiaverga/OpenNGC"), link("NASA/IPAC NED", "https://ned.ipac.caltech.edu/"), link("CC BY-SA 4.0", ccBySa)),
        entry("simbad", "SIMBAD overlay", "Centre de Données astronomiques de Strasbourg (CDS).", "Optional live object labels use the SIMBAD astronomical database.",
          link("SIMBAD (CDS)", "https://simbad.cfa.harvard.edu/simbad/"), link("CDS Strasbourg", "https://cds.unistra.fr/")),
        entry("astrometry", "Coordinate and distance references", "ESA Gaia and DPAC, CDS VizieR and SIMBAD, NASA/IPAC NED, the GRAVITY Collaboration and other cited researchers.",
          "The sky uses ICRS coordinates; observations are checked against release astrometry or calibrated FITS geometry and Gaia stars. Redshift-based distances use Astropy's Planck18 comoving convention. Roman mosaic ranges describe the parent systems, not individual stars in the crop.",
          link("Gaia DR3", "https://www.cosmos.esa.int/web/gaia/dr3"), link("VizieR", "https://vizier.cds.unistra.fr/"),
          link("Planck18 cosmology", "https://docs.astropy.org/en/stable/api/astropy.cosmology.realizations.Planck18.html"),
          link("Roman LMC distance", "https://doi.org/10.1038/s41586-019-0999-4"), link("Galactic Center distance", "https://doi.org/10.1051/0004-6361/201935656")),
        entry("sky-label-notice", "Sky-label attribution notice", "HYG, Stellarium and OpenNGC contributors.",
          "The notice records pinned versions, the changes made, the full license, and links to the distance references. The share-alike license applies to the adapted data, not the game or renderer.",
          link("Full sky-label attribution", notice("sky-credits.txt")), link("CC BY-SA 4.0 legal code", `${ccBySa}legalcode`)),
      ] },
    { id: "media", title: "Artwork and music", description: "Artwork and music have their own source and license terms.", entries: [
      entry("artwork", "Cosmic Cliffs", "NASA, ESA, CSA and STScI.", "Webb launch artwork, resized, cropped and shaded. CC BY 4.0.",
        link("Original Webb image and credit", "https://esawebb.org/images/weic2205a/"), link("CC BY 4.0", ccBy)),
      entry("music", "Hymn To The Dawn", "Scott Buckley.", "The optional music was excerpted, crossfaded, reduced in volume and re-encoded as MP3. CC BY 4.0.",
        link("Original track and attribution", "https://www.scottbuckley.com.au/library/hymn-to-the-dawn/"), link("CC BY 4.0", ccBy),
        link("Full music attribution", notice("music-credits.txt"))),
    ] },
    { id: "software", title: "Software and tools", description: "Thank you to the maintainers who make these tools available.", entries: [...software,
      entry("licenses", "Licenses", "AstroGuessr code: MIT. Bundled software and fonts: their own licenses.",
        "Full license texts for Aladin Lite (LGPL-3.0-or-later with the GNU GPL), Effect, Effect UI, EVA-UI Modern and Vite (MIT), and Geist and Geist Mono (OFL-1.1).",
        link("Third-party license texts", notice("third-party-licenses.txt")), link("AstroGuessr MIT license", `${repository}/blob/main/LICENSE`)),
    ] },
    { id: "privacy", title: "Privacy", description: "Scores and flight checkpoints stay in your browser.", entries: [
      entry("analytics", "Cloudflare Web Analytics", "Anonymous page loads.",
        "AstroGuessr counts page loads without analytics cookies. Analytics do not load for EU, UK, or Swiss browser time zones. A browser time zone only gives an approximate location.",
        link("Cloudflare Privacy Policy", "https://www.cloudflare.com/privacypolicy/")),
    ] },
    { id: "inspiration", title: "Inspiration", description: "These references inspired interaction design. This credit does not imply that their code or assets were used for these interactions.", entries: [
      entry("wwt", "Foreground and survey blending", "AAS WorldWide Telescope.",
        "Its foreground/survey crossfade inspired the blend. Peeking at the underlying sky without losing the chosen blend is AstroGuessr’s adaptation.",
        link("WorldWide Telescope: comparing foreground and background images", "https://docs.worldwidetelescope.org/user-manual/1/astronomicalresearch/#comparing-foreground-and-background-images")),
      entry("stellarium-centering", "Return to target", "Stellarium.",
        "Stellarium’s Center on selected object inspired the Gallery action that returns to a target while keeping the selected blend.",
        link("Stellarium User Guide", "https://stellarium.org/guide/")),
      entry("esasky-outreach", "Open a Gallery image in the sky", "ESA ESASky’s Webb Outreach Images.",
        "Its outreach image workflow inspired opening a selected Gallery observation in sky context while keeping its source visible.",
        link("ESA ESASky: Webb Outreach Images", "https://www.cosmos.esa.int/web/esdc/esasky-webboutreach")),
    ] },
    { id: "observation-sources", title: "Individual observation sources",
      description: "Spoilers: these entries name the targets. The catalog supplies each image's original source, processing credit, terms and distance citation.", entries: [...observations, ...mosaics] },
  ]
}
