# Check the data before drawing the dashboard

## Write down what one value means

For each metric record the question, source, row grain (one order or one line item), filter, numerator, denominator, unit, time zone, period boundaries and freshness. Identify the comparison period. If a definition is missing, state the open question instead of inventing a result.

- Count distinct order ids for an order metric. A join to three line items can triple an order total. Reconcile a small sample by id before aggregating.
- For a rate combine counts first. Example using disjoint groups, 1 of 2 and 9 of 90. The combined rate is 10 of 92, about 10.9%. Averaging 50% and 10% gives 30% and answers a different question.
- A change from 20% to 25% is **5 percentage points** or a **25% relative increase**. Name the measure. When the baseline is zero show the absolute change and mark relative change unavailable.
- Compare the same elapsed parts of periods, or label the period to date and leave out the comparison. Show the timestamp of the last successful update when freshness affects a decision.
- Distinguish observed zero, missing, suppressed and not applicable. Give each a visible explanation. Never recover a withheld value from a public subtotal. Compute totals before rounding and explain rounding differences.

## Compute the geometry

Use the plot's inner width W and height H after subtracting labels and padding. Record the axis bounds so another designer can reproduce the drawing.

- Mixed-sign horizontal bars need bounds low ≤ 0 ≤ high. For a nonzero range set x(v) = W × (v − low) / (high − low). Start the rectangle at the lesser of x(v) and x(0), with width |x(v) − x(0)|. With width 240 and bounds −20 to 40 the zero line sits at 80. A value of −10 spans 40–80 and +30 spans 80–200. Use a positioned plot area (`layout: "none"` with numeric width and height) for these coordinates.
- For line charts, x = W × (time − start) / (end − start) and y = H × (high − value) / (high − low). Use consistent units for elapsed time. A single timestamp needs a point. A missing observation breaks the stroke. Mark projections separately.
- A constant series needs meaningful bounds around it. For all zeros show the zero labels and baseline. Omit zero-width rectangles. A minimum positive width adds a value that is absent. Give unknown values a separate label.
- For stacked shares use one denominator and check that groups are mutually exclusive and exhaustive. Compute rounded cumulative boundaries, then subtract adjacent boundaries to obtain widths. This keeps the full bar exactly W wide.

## Build a table that can be checked

In an authorised example area, pass this to `build_design` with the actual page id. The heading marks these rows as sample data. The count column has one width for the whole table.

```json
{
  "parentId":"12:1",
  "spec":{"type":"frame","name":"Returns table","width":360,"padding":16,"gap":12,"children":[
    {"type":"text","name":"Caption","text":"Sample · Returned items by store","width":"fill","weight":600},
    {"type":"frame","name":"Store row","layout":"horizontal","width":"fill","gap":12,"children":[
      {"type":"text","name":"Store","text":"Store name","width":"fill"},
      {"type":"text","name":"Items","text":"0","width":104,"align":"right"}
    ]}
  ]}
}
```

Use the id at `spec.children[1]` in the returned `nodes` as `nodeId` for `fill_from_data`. Mapping runs from layer or property name to column. Format display strings ahead of time. Keep raw values separately for maths.

```json
{
  "nodeId":"12:45",
  "mapping":{"Store":"branch","Items":"returned"},
  "records":[
    {"branch":"Central","returned":"12"},
    {"branch":"North","returned":"0"},
    {"branch":"South","returned":"No report"}
  ]
}
```

The template becomes the first row. Each additional record creates a sibling. Use a row frame or an instance, never a main component. Supply either `records` (up to 200) or `path` to a JSON, CSV or TSV file. `limit` can sample a large file. Label a sample and check `recordsNotUsed` before making any statement about totals.

- Verify `rows`, `ids`, `filled`, `unusedColumns` and `problems`. The server can complete with row-level problems. Read the table via `get_node` at depth 2. Confirm Central has 12, North has zero and South has no report. No complete total can be inferred.
- `fill_from_data` fills content and visibility. Bar geometry still requires calculated sizes. Use `update_nodes` with explicit bar ids. Compare endpoints against source values, then `check_design` and `export_node` for label overlap and reading order.
- Running the fill again can duplicate rows. `replaceSiblings: true` removes siblings of the same name and type, including hand-edited rows. Inventory their ids and preserve manual changes before any authorised refresh. For a one-cell correction, update that cell alone.
