---
name: data-visualization
description: Designing charts, data tables, KPI figures and dashboards in Figma that answer a question honestly - choosing the form, axes and scales, labels instead of legends, colour that means something, accessible charts, and how to draw bars and lines to scale with build_design. Read before drawing any chart, statistic tile or dashboard, or when asked why a chart is hard to read.
---

# Showing data

A chart is an answer. Without a question it is decoration, and the space is better left empty.

## 1. Question, then finding

1. Which question, asked by whom, and what do they do with the answer?
2. What does the data say? Write it as a sentence: "Kopi susu brings in more than all other drinks together."
3. Use that sentence as a title for a fixed snapshot. For a live dashboard give the measure, scope and period. Only use a conclusion that updates with the data.

Use the supplied data. Without any, a mockup may show believable sample figures: say so in the report, and do not present a finding from them as true. Mark them on the canvas only where someone could take them for a real result, such as a chart for a report or a presentation. For KPI definitions, missing values, scales and a repeatable table with `fill_from_data`, read `references/data-checks.md`.

**One number is not a chart.** Write it large, with what makes it good or bad beside it: against last month, the target, the limit. "Rp12,4 jt" says nothing; "Rp12,4 jt, 8% di bawah Oktober" does.

## 2. Choose the form

| Question | Form | Not |
| --- | --- | --- |
| Which is larger? | Horizontal bars, sorted, zero at the left | Pie, circles by area |
| How did it change? | Line; up to about four, one of them strong | Bars for 60 days |
| How is the whole divided? | One split bar; a ring for two or three parts | Pie with eight slices |
| Shares over time? | Stacked columns, few parts, the important one at the bottom | Ten coloured areas |
| Are we on target? | Bar with a mark for the target | Speedometer |
| How is it spread? | Histogram, or a dot per case | The average alone |
| Are two things related? | Scatter plot | Two lines on two axes |
| When is it busy? | Grid of days and hours, one colour from light to dark | A line per day |
| The exact value? | Table | Chart with a number on every point |
| Where? | Map, if place explains something | Map because there are cities |

Two scales in one chart make any relation look true: draw two charts under each other with the same time axis. No 3D, no pictures as bars.

## 3. Honest scales

- Bars start at zero, always: their length is the message. Lines may start elsewhere, if the axis says so.
- Equal time takes equal space, also where data is missing. A gap is a gap, not a line drawn through it.
- Several small charts side by side share one scale, or say clearly that they do not.
- The current, unfinished period looks different (dashed, lighter) and says "so far".
- Say what is counted, for which period, from which source, and as of when: small, below the chart.
- Percentages say of what. Few cases: show the number, not "50%" of four.

## 4. Labels

- Name things where they are: at the end of a line, beside a bar. A legend is for when there is no room.
- Mark the point the title talks about, with a short note. Leave the others quiet.
- Three to five axis values, round ones, in the reader's units ("10 jt", not "10.000.000"). Few faint grid lines, or none if values stand at the bars.
- Text at least 12 px, horizontal. Long names call for horizontal bars, not for slanted text.
- Numbers in columns right-aligned, the same decimals, the unit in the header. Choose a typeface whose figures all have one width, or note it for the code.

## 5. Colour

- One strong colour for what matters, grey for the rest. That is most charts.
- **Groups**: up to about six colours of similar strength, the same group in the same colour on every screen. More: group the small ones as "Lainnya", or use small charts.
- **Amounts**: one colour from light to dark. **Above and below a middle**: two colours with a neutral middle.
- Pair red and green with a sign, word or position so the difference survives without colour.
- Lines, bars and marks reach 3:1 against the background, labels 4.5:1. In Dark mode choose the steps again.

## 6. For everyone

- Colour is never the only difference: label directly, or add dash patterns or shapes.
- The title says the finding. Beside the chart, or one tap away, are the same data as a table; it also serves screen readers and phones.
- In the notes for developers: a short text alternative (what kind of chart, what it shows), keyboard access to the points, and that details do not appear on hover alone.
- On a phone: fewer points, larger labels, or the table. Never the desktop chart made smaller.

## 7. Dashboards

- One question per dashboard. The first row answers "is everything all right?", the next "where not?", then the details.
- Rank before you arrange. Six equal tiles mean nobody decided.
- Every figure leads somewhere: a list, a reason, an action. If nobody would act on it, it goes.
- One period and one filter for all, visible at the top; exceptions say so on the spot.
- Design the days that are not normal: no data yet, loading, one source late, a value ten times higher.

## 8. Draw it to scale

For nonnegative values with a positive maximum, length = value ÷ largest value × space. With 280 px for the largest value (48), 30 becomes 175:

```json
{ "type": "frame", "name": "Chart", "width": 480, "padding": 24, "gap": 12, "fill": "#FFFFFF", "children": [
  { "type": "text", "text": "Contoh: kopi susu terjual hampir dua kali lebih banyak daripada teh", "size": 16, "weight": 600, "width": "fill" },
  { "type": "frame", "name": "Bar Kopi susu", "layout": "horizontal", "gap": 12, "crossAlign": "center", "children": [
    { "type": "text", "text": "Kopi susu", "width": 88, "size": 13 },
    { "type": "rect", "name": "Value 48", "width": 280, "height": 20, "fill": "#0969DA" },
    { "type": "text", "text": "48", "size": 13, "weight": 600 } ] },
  { "type": "frame", "name": "Bar Teh", "layout": "horizontal", "gap": 12, "crossAlign": "center", "children": [
    { "type": "text", "text": "Teh", "width": 88, "size": 13 },
    { "type": "rect", "name": "Value 25", "width": 146, "height": 20, "fill": "#737D87" },
    { "type": "text", "text": "25", "size": 13 } ] },
  { "type": "text", "text": "Data contoh. Rata-rata gelas per hari, November 2026", "size": 12, "color": "#59636E" }
] }
```

- In a file with tokens, bind the colours. The layer name carries the value, so others can check it.
- **Lines**. Use one `polyline` per uninterrupted series segment inside an `svg`. Compute positions from time and the axis range. Use index × step only for equally spaced samples. Keep labels as editable text layers.
- **Tables**: design one row and repeat it with `fill_from_data`.
- Then compare two or three lengths with the data (`get_node` gives the widths), look at the picture, and run `check_design`.
