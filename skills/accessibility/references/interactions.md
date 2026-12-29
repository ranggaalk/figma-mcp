# Specify what happens between frames

Follow one task from entry to completion and back out. For each transition record the trigger, visible change, focus destination, spoken information, recovery and the node that owns the behaviour. Give proposed notes in chat during an audit. Use actual ids for approved edits.

## Example task · return an item

| Step | What the design must show | What to verify in code |
| --- | --- | --- |
| Choose an order | A distinct action for each order | Each button's name includes its visible label and the identifying order, such as “Return order 17”. Test voice activation with the visible words. |
| Select items | Checkboxes with labels, selected count and a persistent total | Tab reaches the group in task order. Space toggles the focused checkbox. Its checked state is available programmatically. A total update can be heard without moving focus. |
| Submit an incomplete form | Summary and a specific message beside each invalid field | On failed submit, move focus to the summary with links to the affected controls. Link the error to the field so it is available on return. Preserve valid entries. |
| Review the request | Named dialog with edit, confirm and cancel actions | Focus enters the modal, stays inside while open and returns to the opener on cancel. If it disappears after success, use the next logical destination. |
| Send | Pending state, then receipt or a recoverable failure | Prevent a second submission while pending. Announce a status once. If the outcome is unknown, give a way to check it before retrying. |

These are design decisions for this example. Match the product's actual outcomes. Do not promise a refund or recovery path the service cannot provide.

## Inspect the edges

- **Keyboard and focus** (2.1.1, 2.1.2, 2.4.3, 2.4.7, 2.4.11). Walk forward and backward with the sticky footer visible. Open and dismiss the dialog without a pointer. Check where focus lands if a row is removed or a list reloads. Provide an exit from every transient surface.
- **Pointer alternatives** (2.5.7). A queue sorted by dragging also needs a way to reorder with a single pointer without dragging, such as “Move up” and “Move down”. Keyboard shortcuts alone do not cover this test. Exceptions include an essential drag and unmodified browser behaviour.
- **Names and feedback** (2.5.3, 4.1.2, 4.1.3). For a text-labelled control, include the visible words in its accessible name. Specify role, state and changing value. Separate a status that should be announced in place from a blocking dialog that needs focus. Avoid reading the same message through both.
- **Correction** (3.3.1–3.3.4). Show limits before entry. Identify the field and problem in text. Offer known safe corrections. For consequential submissions covered by 3.3.4, specify how to reverse, check and correct, or review and confirm the action. Test an invalid value and a service failure separately.
- **Repeated information** (3.3.7). Within the same process, prefill previously supplied details or make them selectable when required again. Flag exceptions where repetition is essential, required for security or the earlier value has expired.
- **Sign-in** (3.3.8). Trace every step, including recovery and one-time codes. Check password manager support, full-code paste and alternatives to memory tests or puzzles. A row of six drawn boxes tells you nothing about paste support. Document any claimed exception against the criterion before accepting it.

## Attach an approved requirement

After `save_checkpoint` on existing work, send this example to `prepare_handoff` with the real screen and opener ids. Omitting status keeps this independent of release approval.

```json
{
  "nodeId":"12:40",
  "notes":[
    {"nodeId":"12:52","category":"Accessibility","text":"Review opens a modal named Review return. Focus Cancel first. Keep Tab and Shift+Tab inside. Escape and Cancel return focus to Review without changing the selection."}
  ]
}
```

Read the opener back with `get_code_context` using `expandInstances: true`. Verify the note is attached to the intended visible control. A note or a prototype click documents intent. Record actual keyboard and screen reader results separately, including platform, browser and assistive technology used.
