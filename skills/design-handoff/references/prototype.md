# Wire a prototype and verify the paths

A useful prototype answers a specific question, such as “Can someone change a return reason and get back to the same order?” Decide which interactions have to work for that test. Label simulated outcomes in the handoff. A screen transition cannot prove data was saved.

## Inventory before writing

Use `get_document_info` to locate screens and `get_node` to confirm ids, parents and labels. Map each trigger to the actual hit area, including the exit from each overlay. Read existing links with `get_code_context`.

```json
{"nodeId":"12:40","expandInstances":true,"maxNodes":500}
```

Walk `tree` and its children. Record each source id and `interactions` entry (`on`, `do` and any `to`). Repeat for the other screens. This summary omits transition details and skips hidden layers and SVG internals. Follow any truncation `note`. If replacement could destroy an existing condition or several actions on a trigger, inspect the full interaction in Figma before editing. A review ends with this inventory and the missing paths.

For approved changes, check `get_status`, use `save_checkpoint` for existing work, and confine each source and destination to the agreed flow. A shared component can affect many screens. One `from` and `on` pair replaces all prior reactions for that trigger. A second click entry on the same layer will replace the first one.

## Example · review before sending

All three frames are on one page. Substitute the real ids. The request screen (`12:40`) contains Review (`12:52`). The overlay (`12:60`) contains Edit (`12:61`) and Send (`12:62`). The receipt is `12:70`. Pass this to `link_prototype`.

```json
{
  "links":[
    {"from":"12:52","on":"click","action":"overlay","to":"12:60","animation":"dissolve","duration":150},
    {"from":"12:61","on":"click","action":"close"},
    {"from":"12:62","on":"click","action":"navigate","to":"12:70","animation":"instant"}
  ],
  "startAt":"12:40",
  "flowName":"Review return"
}
```

Omit `startAt` and `flowName` when preserving the flow list. Adding a start to a screen already in the list does not rename it. Put the exit in the overlay itself. Use a separate test path for service failure or timeout, with an explicit recovery step.

| Intent | Link fields | Check |
| --- | --- | --- |
| Open another screen | `action: "navigate"`, `to` | Use a different whole screen directly on the same page or in a section. |
| Return to a previous screen | `action: "back"` | Enter along the real path first. Direct entry may have no history. |
| Replace one overlay with another | `action: "swap"`, `to` | Check which screen remains below and what Close reveals. |
| Jump within a long screen | `action: "scroll"`, `to` | Target an actual layer in scrollable content. Check sticky headers. |
| Show a component state | `action: "change-to"`, `to` | Use a variant in the same set. Provide a way back. |
| Show a timed transition | `on: "delay"`, `delay: 800` | Source is a whole screen. Both `delay` and animation `duration` are milliseconds. |
| Remove one trigger | `action: "none"` with explicit `from` and `on` | Only with approval to remove everything on that trigger. |

The bridge supports `click`, `hover`, `press` and `delay`. Give hover content a path for touch. Prefer a simple transition where motion adds no information. Document keyboard behaviour, reduced motion and focus separately.

## Verify connections and playback separately

1. Compare each returned `links[]` entry against the plan, especially `replaced`. If any write failed, inspect every affected source before retrying.
2. Read each source screen back with `get_code_context`. For the example expect `ON_CLICK` with `OVERLAY` to the review frame, `CLOSE` on Edit and `NAVIGATE` to the receipt. Confirm unrelated triggers survived.
3. In Figma presentation mode, start at the request, open review, edit, reopen and send. Look for unreachable controls, double activation, content underneath intercepting clicks, scroll resets and dead ends. Include a long order and a narrow viewport. Check that cancel never shows the receipt.
4. Report the start id, verified paths, observed failures, simulated branches and untested behaviour. If only the response and layer tree were available, say “Connections verified. Playback pending.”
