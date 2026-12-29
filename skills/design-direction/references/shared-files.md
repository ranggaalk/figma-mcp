# Editing alongside other people and agents

Use this when another editor is active, several files are connected, or a write returned without a clear result. The bridge queues document edits. A read followed by a write still leaves time for another editor to change the target.

## Establish the boundary

1. Read `get_status`. Record `fileName`, `currentPage.id` and the active entry in `bridge.connections`. If the wrong connection is active, match the requested file and page against the connections. Call `select_file` with `{"file":"12345"}` using the **connection id as a string**. Await it before sending any other call, then verify with `get_status`. Resolve ids again after a restart. A page id alone does not identify a file.
2. Check `get_document_info`. Its page list covers the file, its top-level nodes cover the current page and can be capped. For another page use `find_nodes` with its id as `withinNodeId`. If the page name and supplied id disagree, resolve the discrepancy before writing. `show_in_figma` can switch page and change the user's selection and zoom.
3. Establish which frame each editor owns. `otherAgents` may be absent. Even `editedInTheLastMinute: false` says nothing about the next edit. Reuse the agreed ids. Never infer ownership from the selection, coordinates, a cursor or a matching title. Inspect the parent before inserting into auto layout, which can move siblings.
4. For existing work use `save_checkpoint` with a descriptive `title` before the first change. A checkpoint covers the file. Restoring it may discard unrelated work. If limited to one frame, keep shared styles, variables, main components and sibling frames outside the edit.

## Write one bounded change and verify it

Example for a new frame. Replace ids and sample text throughout. First pass this to `build_design` using the agreed page id.

```json
{"parentId":"12:1","spec":{"type":"frame","name":"Returns / Request","width":390,"padding":24,"gap":16}}
```

Use the returned `root.id` as `parentId` for the next `build_design`.

```json
{"parentId":"12:2","spec":{"type":"text","name":"Heading","text":"Request a return","width":"fill","size":24}}
```

For `update_nodes` use the heading's returned id. Re-read it if anyone else could have edited the same text.

```json
{"updates":[{"nodeId":"12:3","props":{"text":"Return an item"}}]}
```

Check `get_node` with `{"nodeId":"12:2","depth":1}`. Expect one heading with the new text. Keep an id map from the actual responses, including `nodes[].path` for nested builds. A build may auto-select its result. Never use that as confirmation.

Before resuming, `get_changes` with `{"keep":true,"limit":100}` preserves the list. Check both `changes` and `byOtherAgents.changes`. To consume a backlog, use `keep: false` until neither report has `omitted`. Repeating a kept read does not advance. Only pages opened during the plugin session are watched. A local edit can be missed during an agent write and `dropped` indicates lost records. Read current values by id before reconciling. If a colleague revised the heading, keep it when only its size was requested.

## Recover without duplicating work

Match the Command ID in the error or `bridge.recentInterruptions[].id` to `recentCancellations[].id` on the same connection in `get_status`. Read `hint` and `outcome`. A missing match leaves the result unknown. While `writeLock` is present or setters are pending, use reads only. Recheck status before resuming. A restart can hide the lock without settling the write.

| Observation | Next action |
| --- | --- |
| `not started` | Recheck target and scope. Retry once if the original request still applies and the cause is resolved. |
| `committed` or missing screenshot | Inspect the affected ids. Request only `export_node` for a missing picture when visible. |
| `cancelling` | Wait for a settled status before deciding whether anything remains. |
| `unconfirmed` or missing entry | Compare the parent and its children with the pre-edit record. Apply only the missing change if ownership and current values are clear. |
| `preview complete` | Inspect the source and any reported leftover copy after an interruption. Do not edit or delete an ambiguous copy. |

If the frame id never came back, search inside the original page by name and type. Check geometry, content and count against the earlier inventory. Two plausible matches mean stop that write and report both ids. Even `undo: "marker removed"` cannot establish whose edits were undone. Never issue another undo to find out.

Report the command id, exact error, what is present, what was retried and what remains uncertain. Distinguish the ids you targeted from changes seen elsewhere.
