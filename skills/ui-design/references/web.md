# Building in code

## In an existing project

Read before writing: the framework, the styling method, the theme or token file, two components close to what you need, one finished page. Use what is there. A new colour, font or component library in someone's project is a question, not a decision.

## Starting from nothing

- One file with tokens as CSS custom properties, by role: `--bg`, `--surface`, `--text`, `--text-muted`, `--line`, `--main`, `--on-main`. `node scripts/palette.mjs theme <hex> --format css` (or `make_palette` with format "css") writes light and dark.
- With Tailwind or a component kit, set theme colours, radius, fonts and sizes **first**. Unchanged defaults are the most recognisable look on the web.
- Fonts: at most two families and the weights you use; `font-display: swap` and a fallback with similar width, so the page does not jump.

## Layout that holds

- Grid for the page, flex for rows. `minmax(0, 1fr)` for columns that hold text; without the 0 a long word widens the page.
- `clamp()` for large type and page margins: `font-size: clamp(2.25rem, 1.4rem + 3.6vw, 5rem)`.
- Break where the content gets tight, not at device names. Container queries for components that live in different places.
- Order in the HTML is the order on a phone and for a screen reader.
- Nothing scrolls sideways at 360 px except things meant to (tables, carousels), and those in their own scroller.
- Wide tables on a phone: fewer columns, or rows that become two lines. Shrinking the text is not an answer.

## What a picture does not show

- Real elements: `button`, `a`, `label` with its field, headings in order, `table` for tables.
- Each control: default, hover, `:focus-visible`, active, disabled, busy. Hover never carries the only way to something.
- Forms: `autocomplete`, the right `type` and `inputmode`, errors linked with `aria-describedby`, typed values kept after an error.
- Images with sizes, `alt`, lazy below the fold. No remote pictures that may vanish; if there is no picture, a designed area without one is better than a grey box.
- `prefers-reduced-motion`, `prefers-color-scheme` when there is a dark set, `color-scheme` for native controls.
- `text-wrap: balance` for headings, `font-variant-numeric: tabular-nums` for columns of numbers.

## See it before you hand it over

Open it in a browser and take pictures at 360, 768, 1280 and 1600 wide, whole page. Look at each one. Then try once by keyboard, and with the longest text. Use the project's browser tests, a browser tool, or headless Chrome:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --screenshot=/tmp/w1280.png --window-size=1280,2400 file:///path/index.html
```

Headless Chrome does not go below about 500 px wide this way. For a phone width put the page in an iframe of 360 px on a helper page, or use a tool that can emulate a device.

Also check the console for errors, and that `document.documentElement.scrollWidth` is not larger than the window.
