"""Published assets and catalog references; positions never come from this manifest."""
from urllib.parse import urlencode

SIMBAD = "https://simbad.cfa.harvard.edu/simbad/sim-id"
NASA_CGI = "https://roman.ipac.caltech.edu/docs/Coronagraph_Technical_Information.updated.pdf"
ROMAN_IMAGE = "https://assets.science.nasa.gov/dynamicimage/assets/science/missions/rst/releases/2026/12/"
ROMAN_SOURCE = "https://science.nasa.gov/asset/roman/"
STSCI_IMAGE = "https://stsci-opo.org/STScI-"
ESA_LICENSE = "CC BY 4.0 (cropped/resized where indicated)"
NASA_LICENSE = "NASA media usage guidelines; resized"


def simbad(target):
    return f"{SIMBAD}?{urlencode({'Ident': target, 'output.format': 'ASCII'})}"


def entry(key, name, target, telescope, instrument, source, asset, bands, colors, credit, ly, error,
          citation, hint, explanation, difficulty, **extra):
    return dict(key=key, name=name, target=target, telescope=telescope, instrument=instrument,
                source=source, asset=asset, filters=bands.split("|"), colors=colors.split("|"),
                credit=credit, distanceLy=ly, uncertaintyLy=error, distanceCitation=citation,
                distanceSource=simbad(extra.pop("distance_target", target)), hint=hint,
                explanation=explanation, difficultyDeg=difficulty,
                license=NASA_LICENSE if telescope == "Roman" else ESA_LICENSE, **extra)


roman_team = "Joseph DePasquale (STScI), Alyssa Pagan (STScI), Robert Hurt (Caltech/IPAC), Dario Fadda (STScI), Maxime Rizzo (NASA-GSFC)"
roman_pagan = "Alyssa Pagan (STScI), Joseph DePasquale (STScI), Robert Hurt (Caltech/IPAC), Dario Fadda (STScI), Maxime Rizzo (NASA-GSFC)"


def roman(key, name, target, slug, asset_id, bands, colors, processing, ly, error, citation, hint,
          explanation, difficulty, **extra):
    prefix = extra.pop("credit_prefix", "NASA, STScI, Caltech/IPAC")
    return entry(key, name, target, "Roman", "Wide Field Instrument", f"{ROMAN_SOURCE}{slug}/",
                 f"{ROMAN_IMAGE}STScI-{asset_id}.jpg?w=4096&fit=clip", bands, colors,
                 f"Image: {prefix}; Image Processing: {processing}", ly, error, citation, hint,
                 explanation, difficulty, **extra)


def esa(key, name, target, asset_id, instrument, bands, colors, credit, ly, error, citation, hint,
        explanation, difficulty, product, **extra):
    webb = key.startswith("j")
    domain = "esawebb.org" if webb else "esahubble.org"
    observatory = "JWST" if webb else "HST"
    return entry(key, name, target, "Webb" if webb else "Hubble", instrument,
                 f"https://{domain}/images/{asset_id}/", f"https://cdn.{domain}/archives/images/large/{asset_id}.jpg",
                 bands, colors, credit, ly, error, citation, hint, explanation, difficulty,
                 mast=f"mast:{observatory}/product/{product}", **extra)


sources = [
    roman("r01", "Carina Nebula Complex", "Gum 31", "carina-nebula-complex", "01M9127D0NP9VQR3GVYXKY7AYM",
          "F062|F087|F106|F129|F158|F184|F213", "Blue: F062 + F087|Green: F106 + F129|Red: F158 + F184 + F213",
          roman_team, 7500, 800, "SIMBAD literature; 2013A&A...554A..42O (Gum 31, 2.3 kpc). Conservative spread.",
          "Stars crowd the frame and dust glows around a bubble, both clues that you are looking through the Galactic disk.",
          "Hot young stars hollowed out the bubble known as Gum 31.", 24,
          mosaic=STSCI_IMAGE+"01M9127D0NP9VQR3GVYXKY7AYM.jpg",
          sample_pixels=([900, 2150, 3250], [525, 1280, 2000])),
    roman("r02", "Large Magellanic Cloud", "LMC", "large-magellanic-cloud", "01M8PRXMW5SSM5SQ6GC1D3JHFC",
          "F062|F087|F106|F146|F158|F184|F213", "Blue: F062|Cyan: F087 + F106|Green: F146 + F158|Orange: F184|Red: F213",
          roman_pagan + ", Rachel Akeson (Caltech/IPAC), Andrea Bellini (STScI)", 162000, 3500,
          "SIMBAD LMC; detached eclipsing binaries, 2019Natur.567..200P.",
          "A carpet of stars away from the Milky Way plane can be the bar of a nearby satellite galaxy.",
          "Roman used the variable stars in this satellite galaxy to help calibrate its Wide Field Instrument.", 20,
          mosaic=STSCI_IMAGE+"01M912A0QA0JKBN3A99GAVHWZQ.jpg",
          sample_grid=([79, 80.9, 82.8], [-70.1, -69.75, -69.4])),
    roman("r03", "Fornax A", "NGC 1316", "fornax-a", "01M90ZZTSTZEH4SZN6SVCJZVN4",
          "F062|F146|F158|F213", "Blue: F062|Green: F158|Red: F213|Luminance: F146", roman_pagan,
          65000000, 5000000, "NED-D redshift-independent distances; roughly 20 Mpc.",
          "The sweeping shells around the bright galaxy are a clue to a merger, while the spiky stars are much closer.",
          "NGC 1316 still wears the shells and streams left behind by a merger.", 14,
          distance_target="NGC 1316", solve=(.8, .3, 1.4, 17), ned=True),
    roman("r04", "Abell 3128", "Abell 3128", "abell-3128", "01M8YEM6DKGDVYNZAXYC0F3DBX",
          "F062|F106|F146|F158|F213|G150", "Blue: F062|Green: F106|Red: F158 + F213|Luminance: F146",
          "Robert Hurt (Caltech/IPAC), Alyssa Pagan (STScI), Joseph DePasquale (STScI), Dario Fadda (STScI), Vihang Mehta (Caltech/IPAC), Maxime Rizzo (NASA-GSFC)",
          842000000, 71000000, "SIMBAD z = 0.0594 ± 0.0050 (2022A&A...658A..59X); Planck18 comoving distance.",
          "Most of the little smudges are galaxies, not stars. Deep fields are generally far from the Galactic plane.",
          "The G150 grism spread the galaxies’ light into spectra. This frame looks through a nearby part of the cosmic web.", 12,
          credit_prefix="NASA, Caltech/IPAC, STScI", solve=(1, .4, 1.6, 17), redshift=True),
    roman("r05", "Galactic Center", "Sgr A*", "galactic-center", "01M91239P2E7R443PXVB8R7Y3H",
          "F062|F106|F158|F184|F213", "Blue: F062 + F106|Green: F158|Red: F184 + F213", roman_pagan,
          26670, 320, "SIMBAD Sgr A*; 2019A&A...625L..10G, orbital geometric distance.",
          "An exceptionally dense star field and a broad lane of dust mark a view through the Galactic plane toward its core.",
          "Twenty-eight Roman fields make up this commissioning mosaic of the Milky Way’s crowded central region.", 31,
          mosaic=STSCI_IMAGE+"01M91239P2E7R443PXVB8R7Y3H.jpg",
          sample_pixels=([900, 2100, 3200], [1000, 2400, 3500])),
    roman("r06", "Orion Nebula", "M 42", "orion-nebula", "01M912197P56F57W76FA1F75HH",
          "F062|F106|F146|F213", "Blue: F062|Green: F106|Red: F213|Luminance: F146",
          "Joseph DePasquale (STScI), Robert Hurt (Caltech/IPAC), Alyssa Pagan (STScI), Dario Fadda (STScI), Maxime Rizzo (NASA-GSFC)",
          1350, 160, "SIMBAD M42 literature; VLBI 2007A&A...474..515M, 414 ± 7 pc; game uncertainty allows cloud depth and rounded estimates.",
          "This is nearby star formation, not a deep field. In visible light the glow sits along the sword below a famous three-star belt.",
          "This mosaic stitches eight Roman fields around one of the nearest massive stellar nurseries.", 30,
          solve=(2, .65, 3, 17)),
    entry("r07", "Beta Carinae · Miaplacidus", "bet Car", "Roman", "Coronagraph Instrument",
          f"{ROMAN_SOURCE}roman-cancels-out-beta-carinaes-light/",
          "https://www.nasa.gov/wp-content/uploads/2026/12/4932fa03-92ec-4e1f-89ed-a48a3c7ceb8e.gif?w=1024",
          "1A|1B|1C", "Published display is a composite of 1A + 1B + 1C; individual color assignments are not specified.",
          "NASA, Caltech/IPAC, STScI; Image Processing: Garreth Ruane (JPL), Joon Seo (JPL)",
          113.18, .44, "SIMBAD Hipparcos re-reduction parallax (2007A&A...474..653V).",
          "It is a bright naked-eye star in the far southern sky.",
          "The coronagraph blocks the starlight to search for faint companions.", 6,
          cgi="https://arxiv.org/html/2507.23738v1", epoch="2026-12-03", field_radius_arcsec=0.44475),
    esa("j1", "Pillars of Creation", "HH 216", "weic2216a", "NIRCam",
        "F090W|F187N|F200W|F335M|F444W|F470N", "Blue: 0.9 / 1.87 µm|Cyan: 2.0 µm|Yellow: 3.35 µm|Orange: 4.44 µm|Red: 4.7 µm",
        "NASA, ESA, CSA, STScI; J. DePasquale, A. Koekemoer, A. Pagan (STScI).", 6100, 600,
        "SIMBAD M16 cluster parallax, 2020A&A...633A..99C; conservative uncertainty includes cloud distance estimates.",
        "Tall fingers of opaque dust surrounded by foreground stars suggest a nearby Galactic nebula.",
        "Young stars form inside the columns of cool gas in the Eagle Nebula.", 27,
        "jw02739-o001_t001_nircam_clear-f200w_i2d.fits", distance_target="M 16"),
    esa("j2", "Tarantula Nebula", "NGC 2070", "weic2212a", "NIRCam",
        "F090W|F200W|F444W|F470N", "Blue: 0.90 µm|Green: 2.0 µm|Red: 4.44 µm|Orange: 4.7 µm",
        "NASA, ESA, CSA, and STScI", 162000, 8500, "SIMBAD LMC; 2019Natur.567..200P. Range includes the nebula's location within the LMC.",
        "A very bright young star cluster opens a cavity in the dust. This star-forming region belongs to a satellite galaxy.",
        "Radiation from the young massive stars in 30 Doradus is clearing out the bright central cavity.", 21,
        "jw02729-o001_t001_nircam_clear-f200w_i2d.fits", distance_target="LMC"),
    esa("j3", "Cosmic Cliffs", "HH 1002", "weic2205a", "NIRCam",
        "F090W|F187N|F200W|F335M|F444W|F470N", "Short near-infrared: blue/cyan|Long near-infrared: orange/red",
        "NASA, ESA, CSA, and STScI", 8400, 950, "SIMBAD NGC 3324; cluster parallax (2020A&A...633A..99C) and nearby cloud range.",
        "The cliff is not a mountain. It is a dust wall sculpted by intense ultraviolet light from young stars.",
        "The cliffs are the eroded edge of a star-forming cavity in the Carina complex.", 24,
        "jw02731-o001_t017_nircam_clear-f200w_i2d.fits", distance_target="NGC 3324"),
    esa("j4", "Southern Ring Nebula", "NGC 3132", "weic2207b", "NIRCam",
        "F090W|F187N|F212N|F356W|F405N|F470N", "Short near-infrared: blue/cyan|Long near-infrared: orange/red",
        "NASA, ESA, CSA, STScI, and the Webb ERO Production Team", 2471, 80, "SIMBAD Gaia EDR3 parallax (2020yCat.1350....0G).",
        "A single dying star leaves concentric shells; such a round nebula is not a galaxy.",
        "An aging star shed the dusty shells, while its brighter companion helped shape them.", 16,
        "jw02733-o001_t001_nircam_clear-f090w_i2d.fits"),
    esa("h1", "Pillars of Creation · visible light", "HH 216", "heic1501a", "WFC3",
        "F502N|F657N|F673N", "Blue: [O III], 502 nm|Green: Hα, 657 nm|Red: [S II], 673 nm",
        "NASA, ESA/Hubble and the Hubble Heritage Team", 6100, 750, "SIMBAD M16 cluster parallax (2020A&A...633A..99C).",
        "The tall pillars are silhouettes in visible light, so the field is not showing the stars deep within their dust.",
        "Hubble maps optical emission from the illuminated edges of the gas columns in the Eagle Nebula.", 27,
        "hst_13926_10_wfc3_uvis_f502n_ick910_drc.fits", distance_target="M 16"),
    esa("h2", "Bubble Nebula", "NGC 7635", "heic1608a", "WFC3",
        "F502N|F656N|F658N", "502 nm: [O III]|656 nm: Hα|658 nm: [N II]",
        "NASA, ESA, Hubble Heritage Team", 7300, 1000, "SIMBAD exciting star BD+60 2522 and its Gaia parallax; rounded for the surrounding cloud.",
        "The unusually round wall is being blown outward by the wind of a very hot, massive star.",
        "A single massive star blows a wind against the surrounding material to inflate this bubble.", 21,
        "hst_14471_03_wfc3_uvis_f502n_id3b03_drc.fits", distance_target="BD+60 2522"),
    esa("h3", "Perseus A · NGC 1275", "NGC 1275", "heic0817a", "ACS",
        "F435W|F550M|F625W", "Blue: 435 nm|Green: 550 nm|Red: 625 nm",
        "NASA, ESA and Andy Fabian (University of Cambridge, UK)", 244000000, 22000000,
        "SIMBAD z = 0.01681333 ± 0.0005 (2022ApJS..261....2K); Planck18 comoving. Allows for peculiar velocity.",
        "Thin red strands surround a giant galaxy, not a planetary nebula. The foreground stars are much nearer.",
        "The central galaxy of the Perseus Cluster is threaded with gas filaments maintained by magnetic fields.", 12,
        "hst_10546_04_acs_wfc_total_j9bb04_drc.fits", redshift=True),
    esa("h4", "Westerlund 2", "Westerlund 2", "heic1509a", "ACS / WFC3",
        "F555W|F814W|F125W", "555 nm: V|814 nm: I|1.25 µm: J",
        "NASA, ESA, the Hubble Heritage Team (STScI/AURA), A. Nota (ESA/STScI), and the Westerlund 2 Science Team",
        15600, 2400, "SIMBAD cluster parallax (2020A&A...633A..99C); enlarged uncertainty for published range.",
        "A compact swarm of hot stars and dark dust is a clue to a young cluster in the Milky Way.",
        "Some of the Milky Way’s hottest, brightest stars light up this young cluster.", 18,
        "hst_14039_18_acs_wfc_f555w_jcs718_drc.fits"),
]
