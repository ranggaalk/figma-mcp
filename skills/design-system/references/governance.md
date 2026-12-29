# Running a design system

A library becomes a system when people know who decides, what changed and what to do about it. Take only what the size calls for: two designers need the version table and a list of changes, not a council.

## Who decides

| Model | Works when | Watch out for |
| --- | --- | --- |
| One owner or a core team | One product, or a high need for consistency | A queue; teams start building around it |
| Contributions from teams, reviewed | Several teams with experienced designers | Quality differs; reviews must be quick |
| Core plus teams: basics central, special parts with the teams | Most larger companies | Unclear borders. Write down what is core |

Name one person for each: decides on disagreement, reviews design, reviews code and accessibility, publishes.

## From need to component

1. **Request**: the problem, two real places where it occurs, what was tried with existing parts.
2. **Answer** within an agreed time: use X · add a property · stays in the product for now · yes, new.
3. **Contract** (`references/components.md`), agreed by design and code before drawing.
4. **Build** in Figma and code, with the quality bar as the review list.
5. **Trial** in one real screen.
6. **Release** with documentation and a line in the changes.

A "no" carries a reason and an alternative, and is written down: the question will come back.

## Versions

Three numbers, as in semantic versioning (semver.org), counted for the people who use the library:

| Change | In Figma | In code | Version |
| --- | --- | --- | --- |
| Breaks someone's work | Deleted or replaced component, removed variant or property, layers renamed so that overrides get lost, a clearly different size | Renamed or removed prop or token, changed default or behaviour | Major 3.0.0 |
| Adds something | New component, variant, property or token; something marked as deprecated | The same | Minor 2.4.0 |
| Repairs | Contrast, alignment, a description | The same, no change of use | Patch 2.3.1 |

Before renaming, compare the names exported to every consumer. A variable's `codeSyntax` can preserve its CSS name while its JSON path changes. Treat a broken public reference as a major change. `define_tokens` matches by name, so rename in the saved spec too, or the next run creates the old one again.

Changes page, newest first:

```
## 2.4.0 · 12 Jan 2027
Added      Field/Text: Read-only state
Deprecated Chip, use Tag. Will be removed in 3.0
Fixed      Button: Loading no longer changes the width
           text/secondary on bg/subtle now 4.6:1 (was 4.1:1)
To do      Swap Chip for Tag; the properties have the same names
```

## Deprecating

Never just delete. At least one minor version in between:

1. The replacement exists and is ready.
2. Mark the old one: description starts with "Deprecated: use Tag. Removed in 3.0". Its token gets the same words, in code `$deprecated` or `@deprecated`.
3. Inventory each consumer file separately with `find_usages`. Keep unknown consumers on the release checklist.
4. Pilot one screen and compare the before and after inventories using `references/migration.md`. Expand only to approved scopes.
5. Remove with the next major version, after the owner says yes.

## Before publishing

- [ ] `save_checkpoint` with the version as its title
- [ ] `audit_design_system`: nothing new that is unused, double, undescribed or without states
- [ ] `check_design` on the changed components and on two or three real screens, and `preview_design` with each mode
- [ ] Version chosen by the table, changes written, breaking ones with the way to move
- [ ] `export_tokens` run and the difference reviewed in code
- [ ] A person presses *Publish* in Figma. The plugin cannot, and it is their decision

Afterwards `save_library_catalog` in the library file, so other files find the new parts.

## Is it working?

Measure what leads to a decision, a few times a year:

| Question | Measure |
| --- | --- |
| Is it used? | Share of instances against hand-drawn copies on new screens; detached instances |
| Is it complete? | Share of components that meet the quality bar |
| Is it in step? | Tokens that differ between Figma and code |
| Is it helpful? | Time from request to answer; what people build around it |

A component everybody detaches is not a discipline problem. It lacks something: ask what.

## Rolling out to existing products

Inventory first: count the buttons, greys and text sizes that are really there, and show the picture. Then new screens only → the most used flow → the rest as it is touched. Do not redesign and migrate in one step: nobody can tell afterwards which of the two broke something.
