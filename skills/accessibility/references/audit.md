# Evidence for a read-only accessibility review

Set the boundary first. Record the task, file, page, frame ids, available states and intended platform. Use CSS pixels for web criteria. Confirm the intended mapping from Figma units. A scaled PNG is a poor ruler.

## Inspect a specific frame

Replace `12:40` with the screen id verified through `get_status` and `get_document_info`. Make separate calls.

| Tool | Arguments | Evidence to keep |
| --- | --- | --- |
| `check_design` | `{"nodeId":"12:40","maxIssues":200}` | Rule, message, layer path, `nodeId` and any `alsoNodeIds` |
| `find_nodes` | `{"withinNodeId":"12:40","types":["INSTANCE","FRAME"],"limit":500}` | Candidate controls and surrounding frames |
| `get_node` | `{"nodeId":"12:40","depth":3}` | Actual sizing, fills, visibility and component references |
| `get_code_context` | `{"nodeId":"12:40","expandInstances":true,"maxNodes":500}` | Visible copy, overrides, notes and prototype destinations |
| `export_node` | `{"nodeId":"12:40","scale":2,"maxSize":2000}` | Visible grouping, legibility, overlay order and colour-only cues |

Check `issuesOmitted`, `omittedPerRule` and `note` on the report. Some rules have their own caps. Narrow the inspection to affected subtrees when the report or context stops early, or search results have `omitted`. Recheck issues in their original surroundings. If `figmaWindowVisible` is false, report the visual pass as pending.

Hidden layers, instance internals and controls with unrecognised names may escape checks. Read the instance with `get_node`. Inspect its local `mainComponent.id` where available and compare with the overrides. A missing Focus variant in `audit_design_system` is a lead for a library review. The implementation may still have keyboard focus styling.

## Verify contrast before recommending a token

Trace the smallest meaningful mark. For the same label in default, selected, error and dark states, record the actual foreground and background pair in each. Check the corresponding role in `get_styles` before suggesting a replacement.

For opaque solid colours, reproduce the comparison with `make_palette`.

```json
{"pairs":[{"text":"#777777","background":"#FFFFFF"},{"text":"#595959","background":"#FFFFFF"}]}
```

The first pair is below 4.5:1 for 16 px regular text. The second clears it. Never round a near miss up to a pass. `nearestThatPasses` suggests a colour for this pair only. Verify it on every surface sharing the role before changing a token.

The checker uses an ancestor fill and can assume white with no background. A sibling rectangle behind a mark, a translucent group, a photo or a gradient can invalidate that estimate. Review the actual composite, especially the lowest contrast region a label can cross as a photo crops. Use an opaque label surface when the image varies unpredictably. If the final pixels are unknown, record the risk for implementation testing.

## Check target geometry (2.5.8)

Find the actual clickable parent. For each undersized hit area, centre a circle of diameter 24 CSS px on its bounding box. Check it against **other targets** and the corresponding circles of **other undersized targets**. For example, two 16 px square hits in a row with a 4 px gap have centres 20 px apart. Their circles overlap. With a 12 px gap the centres are 28 px apart. Inspect neighbours above and below as well.

Other exceptions include an equivalent conforming control on the same page, a link within a sentence, an unmodified browser-sized target and an essential or legally required presentation. Document the applicable reason. A layer name alone cannot prove a hit area.

## Retest in the product

- **Reflow**. For vertical content test 320 CSS px wide, for example a 1280 CSS px viewport at 400% zoom. For content that scrolls horizontally test 256 CSS px high. Keep surrounding headings and filters usable even if the grid needs its own scroll area.
- **Text resize**. Increase text to 200%. Check wrapping, clipped actions, tooltips, error messages, sticky regions and the last reachable control.
- **Spacing**. In markup supporting these overrides, try them together with other styles unchanged. Use 1.5 line height, 2em space after paragraphs, 0.12em letter spacing and 0.16em word spacing where the script uses them. All content and actions must remain available. These values describe a user override test (1.4.12).
- **Complete task**. Traverse by keyboard and check announcements with assistive technology. Use `references/interactions.md` for expectations.

Example finding for a design with known opaque colours, assuming a 1:1 mapping.

| Impact and location | Evidence | Proposed fix and retest |
| --- | --- | --- |
| Major · 1.4.3 · `12:47` Returns / Reason / Help | 16 px regular #777777 on white. The time limit is hard to read. | Choose an existing role reaching 4.5:1 here. Check both themes and the error state. |

Close with cases checked, states absent, uncertain measurements and runtime tests outstanding. Count repeated instances separately from root causes.
