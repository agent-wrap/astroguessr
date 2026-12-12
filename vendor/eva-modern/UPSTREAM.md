# EVA-UI Modern

[Evangelion UI](https://www.ff.bio/ui/evangelion?theme=modern) describes its
shadcn source registry as [MIT-licensed](https://www.ff.bio/ui/evangelion/docs/installation#license).
`primitives.css` contains selected rule blocks from
[`eva-ui.json`](https://www.ff.bio/r/eva-ui.json), retrieved on 2026-12-12.
The blocks are unmodified. The file omits rules for components not used here.

The app keeps the Modern shell attributes and ports the public markup for
[Button](https://www.ff.bio/ui/evangelion/components/button),
[Badge](https://www.ff.bio/ui/evangelion/components/badge),
[Toggle Group](https://www.ff.bio/ui/evangelion/components/toggle-group),
[Slider](https://www.ff.bio/ui/evangelion/components/slider), and
[Tooltip](https://www.ff.bio/ui/evangelion/components/tooltip).
Effect UI renders the native buttons, the slider track and native input,
and the anchored guide callouts. AstraGuessr supplies the positional styles,
flight palette accents, focus behavior, and range confirmation semantics.
The native input replaces the upstream React slider behavior; its thumb
uses the documented Modern thumb styling.

The React, Next.js and optional post-processing layers are not included.
No upstream artwork or brand marks are used.

Geist and Geist Mono are served locally as Latin subsets through
[`Fontsource`](https://fontsource.org/fonts/geist). Both fonts use the SIL
Open Font License 1.1; the locked packages include their license notices.
