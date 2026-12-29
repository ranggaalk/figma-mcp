---
name: design-handoff
description: Prepare a Figma design for development, connect prototype screens and overlays with link_prototype, and check the implementation. Covers states and behaviour, Dev Mode notes and links with prepare_handoff, and code details with get_code_context. Read for a specification, interactive prototype, handoff or design QA review.
---

# From design to code and back

A picture shows one moment at one width with one set of data. Whatever it does not show, the developer has to guess. Close those gaps. For connecting screens, testing exits and reading prototype links use `references/prototype.md`.

## 1. Is it ready?

Go through this before setting any status. An open point is a question to the user, not something to fill in quietly.

- [ ] **Decided**: one version, no "option B" beside it, content approved.
- [ ] **Clean**: `check_design` without errors; layers with meaningful names; components as instances, not detached.
- [ ] **Bound**: colours, gaps and text come from tokens and styles. Record intentional exceptions. Keep a review read-only.
- [ ] **Complete**: every state in section 2 is drawn, or described in a note.
- [ ] **Elastic**: checked at supported widths, with actual long values and in every required mode. Use `preview_design` only if temporary copies are allowed. Otherwise list untested cases.
- [ ] **Accessible**: see the `accessibility` skill.
- [ ] **Possible**: someone who will build it has looked at the unusual parts.

## 2. The gaps to close

Ask these questions of each screen, then of each element that does something:

| Topic | Questions |
| --- | --- |
| States | Loading, empty, one, very many, error, offline, no permission, done? |
| Data | Where does it come from, how old may it be? What if a field is missing? |
| Text | Longest value? Wrap, cut with "…", or grow? How do people see the whole text? |
| Numbers | Rounding, zero, negative, unknown ("–" or 0)? |
| Width | What stretches, what stays, what moves below, what disappears, and from which width? |
| Scrolling | What stays in place? Load more, or pages? |
| Input | Allowed values, when is it checked, which message, what is kept after an error? |
| Pressing | What happens at once, after success, after failure, on a second press? |
| Leaving | Is a draft saved? Does back lead to the same place in the list? |
| Motion | What moves, what starts it, how long, which curve, and with reduced motion? |
| Keyboard, screen reader | Order, names of icon buttons, headings, what is announced |

Add the reason where it helps: "The total stays visible, because customers check it before every change" also answers the case nobody thought of.

## 3. Put it where developers look

**Notes** go on the layer they are about, short, one topic each. For a written spec return them in the report. For an approved Figma edit, use `save_checkpoint` first on existing work. Here is a `prepare_handoff` example. Substitute verified ids, status and links.

```json
{
  "nodeId": "12:40",
  "status": "ready",
  "statusNote": "First version. Payment by card follows later.",
  "notes": [
    { "nodeId": "12:52", "category": "Interaction", "text": "Pressing shows a spinner and keeps the width. A second press does nothing. On failure: message above the button, input stays." },
    { "nodeId": "12:47", "category": "Content", "text": "Up to 2 lines, then “…”. The full name is on the detail page." },
    { "nodeId": "12:40", "category": "Accessibility", "text": "H1 is the order number. Focus order: back, items, voucher, pay." }
  ],
  "links": [{ "nodeId": "12:52", "url": "https://storybook.example.com/button", "name": "Button in Storybook" }]
}
```

`prepare_handoff` sets the status only on a frame that lies directly on the page or in a section. Set "ready" only when the user has said the design is approved. Leave out status and links that nobody gave you.

Verify each note and link id independently. The top-level `nodeId` does not restrict their scope. Identical note text is skipped. Revised wording can add a second note. Check `notes[].alreadyThere` and each `links[].failed` even on success. A link can fail after notes and status have landed. Links sit outside undo history and the tool skips automatic undo. Inspect the current notes and Dev Mode status before retrying, then send only missing work.

**A written specification** only if the team wants one or the flow is long: purpose and user in two lines, screens with links, the answers from section 2 as tables, open questions with a name beside each. Tokens by name, never bare values.

## 4. For whoever writes the code

- Read `get_code_context` with `expandInstances: true`. Follow any truncation `note` with calls on smaller frames. It skips hidden layers and stops at SVG assets. Its component links do not inventory arbitrary screen links or verify the Dev Mode status.
- `export_tokens` without `path` returns text for review. A generated file can be replaced even with `overwrite: false`. Check the destination before writing.
- For authorised file exports use `export_assets` with explicit `nodeIds`, `directory` and `format`. Give one `names` entry per id in order. Try `scales: [1,2]` for PNG or `currentColor: true` for one-colour SVG. Reconcile `files` with the expected ids and scales. Report any `failed` entries and colour notes before retrying.
- Use the project's own components and token names. If the design has a component the code lacks, or the other way round, say so before building a second one.
- Absolute positions in the output are a hint that the design is not finished, not something to copy.

## 5. Check the built result

Compare the running page with the design, side by side at the same width, with the same content. `export_node` gives the picture of the design. If you cannot see the page, ask for screenshots at the agreed widths; do not judge from code alone.

Look in this order, because a fault above explains many below:

1. **Works**: every action, state and message of section 2, with real data.
2. **Structure**: order, grouping, what leads, behaviour between the drawn widths.
3. **System**: right component and variant, tokens and no copied values.
4. **Detail**: type, gaps, corners, colours, icons, in every mode.
5. **Access**: keyboard through the whole flow, visible focus, names, zoom to 200%.

| Severity | Means |
| --- | --- |
| Blocker | A task cannot be done, or not with a keyboard |
| Major | Clearly different from the design, or a state is missing |
| Minor | Visible if you compare |
| Question | The design did not say, or the build is better than the design |

Report: where · expected (with token name) · found · severity · picture. One line per cause: a wrong gap token on twelve cards is one finding.

Discount differences caused by font rendering alone. If the implementation improves the interaction, propose the corresponding design change. Trace repeated mismatches to the responsible token or component.

When all is well: `prepare_handoff` with `"status": "completed"`, if the user agrees.
