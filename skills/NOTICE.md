# Skills: sources and credits

The skills in this folder were written for this project. Their text is original; no text was copied from the sources below. They draw on these sources for ideas:

| Skill | Draws on | License of the source |
| --- | --- | --- |
| `design-direction` | "frontend-design" from [anthropics/skills](https://github.com/anthropics/skills/tree/main/skills/frontend-design): plan before building, check the plan against generic defaults, then critique the result. | Apache License 2.0 |
| `ui-design` | Blind comparisons of designs made for this project, with and without the skill. No outside text; the typefaces it names are on Google Fonts. | – |
| `polish-screen` | "unslop" by Damir Sokolovsky ([heydamir/unslop](https://github.com/heydamir/unslop)): cleaning up one aspect per pass, spacing first; icons and labels on one line; nested corner radii. | CC BY 4.0 |
| `polish-screen` | "Impeccable" by Paul Bakaus ([pbakaus/impeccable](https://github.com/pbakaus/impeccable)): edges that just miss each other, and more space above a heading than below it. | Apache License 2.0 |
| `polish-screen` | The 1.5 ratio between gaps: research on grouping by distance, reviewed in [Wagemans et al. 2012](https://pmc.ncbi.nlm.nih.gov/articles/PMC3482144/), *Psychological Bulletin*. | Research paper |
| `design-system` | "design-system-starter" as listed on [aitmpl.com](https://www.aitmpl.com/component/skills/development/design-system-starter): token layers, component architecture, states. | MIT |
| `accessibility` | [WCAG 2.2](https://www.w3.org/TR/WCAG22/) (W3C). Success criteria are cited by number. | W3C standard |
| `ux-writing` | "avoid-ai-writing" by Conor Bronsdon ([conorbronsdon/avoid-ai-writing](https://github.com/conorbronsdon/avoid-ai-writing)): patterns that make text sound machine-written. Also the general advice of Strunk's *The Elements of Style* (1918, public domain). | MIT / public domain |

The icons that `find_icons` and `build_design` place come from [Lucide](https://lucide.dev), through the npm package `@iconify-json/lucide`. License: ISC (some icons derive from Feather, MIT).

The figma-bridge specifics (tool names, the order of calls, the `execute_code` recipes and their pitfalls) come from building and testing this bridge against Figma.
