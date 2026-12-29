# Proving a layout works across widths

Start with the smallest container the content actually gets. A wide screen can still have a narrow inspector. Write down which facts must remain visible together, which can wrap and when a row should become a column.

## Find the first width that fails

For a row with two horizontal paddings of 16, a 12 gap, a 96 amount and a measured 180 minimum for the description, the budget is 320 px. Include strokes that take layout space and any fixed icon. Measure the longest supported amount in the chosen font. Test around the boundary, including 319 and 321, before choosing a breakpoint.

Pass this example to `build_design` on a permitted work page. Replace the page id. The amount stays aligned across rows while the description gains lines.

```json
{
  "parentId":"12:1",
  "spec":{"type":"frame","name":"Order summary","width":390,"padding":16,"gap":12,
    "children":[
      {"type":"frame","name":"Line item","layout":"horizontal","width":"fill","gap":12,"crossAlign":"start",
        "children":[
          {"type":"text","name":"Description","text":"Replacement filter for the counter dispenser","size":16,"lineHeight":1.5,"width":"fill"},
          {"type":"text","name":"Amount","text":"Rp125.000","size":16,"lineHeight":1.5,"width":96,"align":"right"}
        ]}
    ]}
}
```

Inspect `get_node` with `{"nodeId":"12:2","depth":2}` using the returned root id. Follow the chain from the container to the text. Look for the first fixed width in the flexible column, a hugging parent with no space to distribute, or a fixed height above wrapping text. Fix the layer that imposed the constraint. For example, to let a description wrap again use `update_nodes` on its id with `{"updates":[{"nodeId":"12:4","props":{"width":"fill","height":"hug"}}]}`.

## Choose what changes

| Evidence | Decision |
| --- | --- |
| Amount wraps while the label has room | Widen the amount track consistently. Check minus signs, units, separators and the largest value. |
| Reading order survives on two lines | Let the text and enclosing frames grow. For independent chips try `layout: "horizontal"` with `wrap: true` and `rowGap`. |
| Columns compete even after wrapping | Design the stacked state. Keep each amount with its label and retain a way to compare rows. |
| A grid fits fewer cards | Choose the column count at each supported width. A fixed `columns` count stays fixed when resized. |
| A fixed footer covers the last action | Reserve scroll space and specify the focused state with the keyboard showing. Verify on the implementation. |

When structure changes, build the narrow version separately if in scope. Record the transition rule for code. Resizing one Figma frame cannot switch it to another layout automatically.

## Run controlled trials

In an audit that prohibits writes, inspect existing frames with `get_node`, `check_design` and `export_node`. Mark absent combinations untested. **`preview_design` creates and removes temporary copies and can affect undo history.** Only run the following trials when such copies are allowed.

1. Run `check_design` on the source first. Test width alone with `preview_design`.

```json
{"nodeId":"12:2","widths":[319,320,321],"maxSize":900}
```

2. Isolate a text change with `longerText: 40` or a theme with `modes: ["Dark"]` after verifying local names with `get_styles`. Then test combinations that might interact. Example for the same 390 px source, in its current theme.

```json
{"nodeId":"12:2","widths":[320,480],"longerText":40,"combine":true}
```

3. Read each returned `label`, actual width and height, `newProblems`, `newProblemsOmitted` and any `note` or `screenshot` message. Compare the images with the original. Find the affected path on the **source** before editing. Retest the failing case and the original width.

The tool drops widths within 0.5 px of the source and allows eight trials per call. By default each change runs alone. With `combine: true`, remaining widths cross with mode names and every trial gets the requested text expansion. To test longer text at the original width as well, request that separately without widths. A mode name can switch several local collections at once.

A clean list means no new reported problems by rule and path. A label can still clip worse than it did before. Expansion repeats parts of strings containing cased letters. It misses pure numbers and scripts without case, and cannot simulate a real translation, font scaling or browser zoom. Test actual boundary strings separately.

Report the source id, tested cases, first failure, layout decision and retest. For example, “At 319 the currency wrapped. Stacked below 320. Rechecked 319, 320 and 390. Browser zoom pending.” Use only results you observed.
