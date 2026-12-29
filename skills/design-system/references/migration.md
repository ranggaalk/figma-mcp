# Replace a dependency without changing unrelated screens

Use for an approved token, style or component migration. In a review stop at the inventory. An equal colour in Light can mean different things in Dark. Two matching buttons may handle different actions.

## 1. Define the mapping

Record the old and new ids, the role of each, type, affected collections and modes, owner of the change, pilot frame id and expected differences. Pick an ordinary frame containing a typical case and an override. Choose a second frame that must stay unchanged. Avoid a main component as the pilot if its consumers are outside scope.

- **Variables**. Compare every mode in `get_styles`, including aliases. Match the resolved type. A spacing value and a radius can both be numbers. Check the fields using them.
- **Styles**. Match the style kind. For text include family, weight, case, line height and letter spacing. Check the longest string.
- **Components**. Compare variant keys and values, boolean defaults, slots and text properties via `get_components`. Capture overridden values with `get_node` and visible strings with `get_code_context`, `expandInstances: true`. If a state has no equivalent, separate those instances for a manual decision.

Prefer local ids from the inventory. Resolving a new library reference can import it even when a call only previews replacements. Verify library identity and scope first.

## 2. Count consumers

Example for `find_usages` on an existing local variable. Use the real collection and variable names.

```json
{"kind":"variable","name":"Theme/text/old","allPages":true,"insideInstances":true,"limit":500}
```

Keep `target.id`, `total` and the list of node ids, paths and fields. If `omitted` is present, inspect smaller subtrees with `withinNodeId`. Follow `aliasedBy` and `usedByStyles` separately. These lists are file-wide direct dependencies even on a scoped lookup. An alias may have consumers of its own. A zero layer count can coexist with a live alias.

Take a baseline with `check_design` and `export_node` on the pilot, and record bindings on the unaffected screen. Save the token output for comparison by reading `export_tokens` with `{"format":"css"}` and no path. For JSON consumers compare `{"format":"json"}` as well.

## 3. Limit the first change

Use `replace_usages` on the approved frame. Replace the example id. This plan touches layer bindings only.

```json
{
  "kind":"variable",
  "from":"Theme/text/old",
  "to":"Theme/text/primary",
  "withinNodeId":"12:40",
  "inTokens":false,
  "dryRun":true
}
```

Confirm both resolved ids. Compare `nodes` against the inventory. Review `skipped`, `fromLibrary`, `possibleInherited` and `omitted`. A preview can exclude uses that may follow a main component. A successful preview cannot predict every setter failure.

**Scope trap.** Without `withinNodeId` the default is all pages. For a whole-file variable replacement, `inTokens` defaults to true. Explicitly enabling it can rewrite file-wide aliases and styles even with a frame id. Keep it false for a pilot. A binding on a main component can propagate beyond the scope even with this flag off.

If the plan matches the request, call `save_checkpoint` and rerun the same arguments with only `dryRun` changed to false. If the target changed in the meantime, refresh the plan first. Read the returned `replaced` count, `skipped` and any `tokens` or `tokensSkipped` before proceeding.

## 4. Decide whether to expand

1. Repeat `find_usages` for both names with `withinNodeId` and `insideInstances: true`. Reconcile ids against the baseline, including inherited values. Inspect a changed layer's `boundVariables` with `get_node`. A visually identical colour can still be bound to the old token.
2. Compare the untouched screen and shared aliases. For a layer-only migration the token export should be unchanged. For an intentional token change check custom properties, mode selectors, missing references and any changed code names. Include primitive collections when exporting dependent themes.
3. Compare all pilot states, text overrides, contrast and clipping. Retest the original failure with `check_design` and inspect screenshots. Keep unresolved skips and missing modes visible in the report.
4. If the pilot fails, pause expansion. Use the saved mapping to restore only known changed fields when authorised. Reversing every use of the new token would also capture its original consumers. Coordinate any file restore with other editors.

Expand in approved batches. Report planned, changed, inherited, skipped and still unexplained cases with ids. A consumer file outside this scan remains unverified. Follow `references/governance.md` for deprecation and release.
