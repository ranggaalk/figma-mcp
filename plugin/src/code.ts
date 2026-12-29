// Main thread of the Figma MCP Bridge plugin. It runs inside Figma's plugin
// sandbox, which has the `figma` API but no network access. The UI iframe
// (ui.html) owns the WebSocket and relays messages to and from this file.

import {
  BUILD_TIMEOUT_MS, isSafeRead, LONG_TIMEOUT_MS, PLUGIN_VERSION, PROTOCOL_VERSION, UPDATE_BOTH,
  type CommandMessage, type CommandName, type CommandParams,
} from "../../src/protocol";
import { scriptEffects } from "../../src/script-effects";
import { storyOf, tell, watch } from "./activity";
import { auditDesignSystem } from "./audit";
import { buildDesign, describeCreated, updateNodes } from "./builder";
import { getChanges, trackAgents, watchPage } from "./changes";
import { checkDesign, quickCheck } from "./checks";
import { clearLeftovers, cursorsOf, layersOn, removeCursors, showCursors } from "./cursors";
import { connectedClients, editSent, otherAgents, othersBusy, setClients } from "./clients";
import { getCodeContext } from "./code-context";
import { createComponentSet } from "./components";
import { applyCopy, readCopy } from "./copy";
import { fillFromData } from "./data";
import { findNodes } from "./find";
import { executeCode } from "./execute";
import { exportAsset, exportNode, findNodeIn, isWindowHidden, screenshotOf, setWindowHidden, topLevelOf } from "./export";
import { fixDesign } from "./fix";
import { listFonts } from "./fonts";
import { linkPrototype, prepareHandoff } from "./handoff";
import { placeImage } from "./images";
import { editLayers, targetNode } from "./layers";
import { getComponents, libraryVariables, librarySnapshot } from "./library";
import { cancellationStatus, cancelMutation, commandFinished, permitStart, runMutation, whatIsLeft } from "./mutation";
import { previewDesign } from "./preview";
import { MAX_CHILDREN, serializeEffect, serializeNode, serializePaints, serializeTextCase, serializeVariableValue, summarize } from "./serialize";
import { showInFigma } from "./show";
import { defineTokens, getTokens } from "./tokens";
import { replaceUsages, findUsages } from "./usages";
import { clampDepth, errorMessage, requireNode, type Json } from "./util";
import { callerView, commandReceived, editReceived, selectBuilt, unseenEdits, viewRevision } from "./view";

const WINDOW_WIDTH = 320;
figma.showUI(__html__, { width: WINDOW_WIDTH, height: 600, themeColors: true });

function toServer(payload: unknown): void {
  figma.ui.postMessage({ type: "to-server", payload });
}

// The same plugin can reconnect without writing an identifier into the document.
// A new plugin run gets a new session, even if the file has the same name.
const sessionId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
// An older ui.html treats 'ready' as the final reply and drops the real
// result. Do not advertise editing support through that relay.
let startPermits = false;
/** The window shows what the agents do, and wants the servers to tell it. */
let activity = false;

function sendHello(): void {
  toServer({
    type: "hello",
    info: {
      sessionId,
      protocolVersion: startPermits ? PROTOCOL_VERSION : undefined,
      fileName: figma.root.name,
      pageName: figma.currentPage.name,
      editorType: figma.editorType,
      pluginVersion: PLUGIN_VERSION,
      ...(activity ? { activity } : {}),
    },
  });
}

figma.on("currentpagechange", () => {
  sendHello();
  watchPage(figma.currentPage);
  clearLeftovers(figma.currentPage);
});
watchPage(figma.currentPage);
clearLeftovers(figma.currentPage);
figma.on("close", removeCursors);

figma.ui.onmessage = async (msg: any) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "ws-open") {
    startPermits = msg.startPermits === true;
    activity = msg.activity === true;
    sendHello();
  } else if (msg.type === "agents") {
    setClients(msg.agents);
    trackAgents(connectedClients());
    cursorsOf(connectedClients());
  } else if (msg.type === "window-ready") {
    const saved = await figma.clientStorage.getAsync(WINDOW_KEY).catch(() => undefined);
    figma.ui.postMessage({ type: "window", compact: saved?.compact === true, cursors: saved?.cursors !== false });
  } else if (msg.type === "window") {
    // Without pictures while it is small. `height` follows what is in it.
    watch(msg.compact !== true);
    showCursors(msg.cursors === true);
    if (msg.height >= 40) figma.ui.resize(WINDOW_WIDTH, Math.min(900, Math.round(msg.height)));
    if (msg.save === true) await figma.clientStorage.setAsync(WINDOW_KEY, { compact: msg.compact === true, cursors: msg.cursors === true }).catch(() => undefined);
  } else if (msg.type === "show" && typeof msg.nodeId === "string") {
    // The user pressed this, so it is the user who moves the selection.
    await showInFigma({ nodeIds: [msg.nodeId] }).catch(() => figma.notify("Layer ini sudah tidak ada, atau halamannya belum bisa dibuka."));
  } else if (msg.type === "visibility") setWindowHidden(msg.hidden === true);
  else if (msg.type === "cancel" && typeof msg.id === "string") cancelMutation(msg.id);
  else if (msg.type === "start" && typeof msg.id === "string") permitStart(msg.id, msg.budgetMs);
  else if (msg.type === "command" && typeof msg.id === "string") await handleCommand(msg as CommandMessage);
};

const WINDOW_KEY = "window";

type Handlers = { [K in CommandName]: (params: CommandParams[K], message: CommandMessage) => Promise<unknown> };

const supportsCancellation = (msg: CommandMessage) => startPermits && msg.protocolVersion === PROTOCOL_VERSION && Number.isFinite(msg.budgetMs);

function selectedTarget(nodeId: string | undefined, message: CommandMessage): string {
  if (nodeId !== undefined && !nodeId.trim()) throw new Error("Pass a non-empty nodeId or omit it to use the selection.");
  const id = nodeId ?? callerView(message.overlaps).selection();
  if (!id) throw new Error("Nothing is selected in Figma. Pass a nodeId.");
  return id;
}

const handlers: Handlers = {
  get_status: async (_, message) => ({
    fileName: figma.root.name,
    editorType: figma.editorType,
    pluginVersion: PLUGIN_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    // Older servers cannot detect a protocol mismatch from the plugin hello.
    ...(supportsCancellation(message) ? {} : { warning: startPermits ? UPDATE_BOTH : UPDATE_BOTH + " Include the matching plugin ui.html." }),
    ...cancellationStatus(message.client),
    // export_node only works while this is true.
    figmaWindowVisible: !isWindowHidden(),
    currentPage: { id: figma.currentPage.id, name: figma.currentPage.name },
    selection: figma.currentPage.selection.map(summarize),
    ...(otherAgents(message.client).length ? { otherAgents: otherAgents(message.client) } : {}),
  }),

  get_document_info: async () => {
    const children = layersOn(figma.currentPage);
    return {
      fileName: figma.root.name,
      currentPage: { id: figma.currentPage.id, name: figma.currentPage.name },
      pages: figma.root.children.map((page) => ({ id: page.id, name: page.name })),
      topLevelNodeCount: children.length,
      topLevelNodes: children.slice(0, MAX_CHILDREN).map(summarize),
    };
  },

  get_selection: async (params) => {
    const nodes = [];
    for (const node of figma.currentPage.selection) nodes.push(await serializeNode(node, clampDepth(params.depth)));
    return nodes;
  },

  get_node: async (params) => serializeNode(await requireNode(params.nodeId), clampDepth(params.depth)),
  get_styles: getStyles,
  get_components: getComponents,
  library_snapshot: librarySnapshot,
  export_node: exportNode,
  find_nodes: findNodes,

  check_design: async (params) => (await checkDesign(await targetNode(params.nodeId, "a frame"), params.maxIssues, params.minSeverity)).json,

  get_tokens: getTokens,
  audit_design_system: auditDesignSystem,
  find_usages: findUsages,
  list_fonts: listFonts,
  read_copy: readCopy,
  get_code_context: getCodeContext,
  export_asset: exportAsset,
  get_changes: (params, message) => getChanges(params, message.client),
  // Moves the user's view and selection, not the document, so there is nothing to undo.
  show_in_figma: (params, message) => runMutation(message, () => showInFigma(params), undefined, { viewOnly: true }),

  // Commands that change the document go through runMutation: one at a time,
  // group changes for undo and attempt rollback on failure.
  execute_code: async (params, message) => {
    const effects = scriptEffects(params.compiled);
    const outcome = await runMutation(message, () => executeCode(params), params.timeoutMs, {
      skipUndo: effects.splitUndo,
      usesSelection: effects.selection,
      usesPage: effects.page,
      readsOnly: !effects.writes,
    });
    if (params.screenshot) {
      const node = findNodeIn(outcome.raw) || figma.currentPage.selection[0];
      outcome.json.screenshot = await screenshotOf(node && topLevelOf(node));
    }
    return outcome.json;
  },

  save_checkpoint: (params, message) => runMutation(message, () => saveCheckpoint(params), 60000, { skipUndo: true }),

  build_design: async (params, message) => {
    const parentId = params.parentId ?? callerView(message.overlaps).page();
    const view = viewRevision();
    const story = storyOf(message.id);
    const built = await runMutation(message, async (begin) => {
      const result = await buildDesign({ ...params, parentId }, begin, story && ((count, node, root) => story.built(count, node, root)));
      if (!othersBusy(message.client) && selectBuilt(result.root, view)) figma.viewport.scrollAndZoomIntoView([result.root]);
      return result;
    }, BUILD_TIMEOUT_MS);
    const out: Json = { root: summarize(built.root), ...describeCreated(built) };
    const problems = await quickCheck([built.root]);
    if (problems) out.check = problems;
    if (params.screenshot) out.screenshot = await screenshotOf(topLevelOf(built.root));
    return out;
  },

  update_nodes: async (params, message) => {
    const nodes = await runMutation(message, (begin) => updateNodes(params.updates, undefined, begin), BUILD_TIMEOUT_MS);
    const out: Json = { updated: nodes.map(summarize) };
    const problems = await quickCheck(nodes.map(topLevelOf));
    if (problems) out.check = problems;
    if (params.screenshot) out.screenshot = await screenshotOf(topLevelOf(nodes[0]));
    return out;
  },

  place_image: async (params, message) => {
    const parentId = params.parentId ?? (params.nodeId === undefined ? callerView(message.overlaps).page() : undefined);
    const placed = await runMutation(message, (begin) => placeImage({ ...params, parentId }, begin), BUILD_TIMEOUT_MS);
    if (placed.drawn) {
      await placed.drawn();
      placed.json.screenshot = await screenshotOf(topLevelOf(placed.node));
    }
    return placed.json;
  },

  define_tokens: async (params, message) => (params.dryRun ? defineTokens(params) : runMutation(message, (begin) => defineTokens(params, begin), BUILD_TIMEOUT_MS)),

  replace_usages: async (params, message) => {
    // Pin an implicit page before queuing, including subsequent instance passes.
    if (!params.allPages && !params.withinNodeId) params = { ...params, withinNodeId: callerView(message.overlaps).page() };
    if (params.dryRun) return (await replaceUsages(params)).json;
    return finish(await runMutation(message, (begin) => replaceUsages(params, begin), LONG_TIMEOUT_MS), params.screenshot, false);
  },

  create_component_set: async (params, message) => {
    const componentIds: string[] = [];
    const { json, node } = await runMutation(message, (begin) => createComponentSet(params, componentIds, begin), BUILD_TIMEOUT_MS, {
      skipUndo: true, componentIds,
    });
    try {
      return await finish({ json, touched: [node] }, params.screenshot);
    } catch (err) {
      throw new Error(`Component changes committed before result inspection failed. Check ${node.id} and the reported IDs before retrying. ${componentIds.join(", ")}\n${errorMessage(err)}`);
    }
  },

  edit_layers: async (params, message) => finish(await runMutation(message, (begin) => editLayers(params, begin), BUILD_TIMEOUT_MS), params.screenshot),

  fix_design: async (params, message) => {
    params = { ...params, nodeId: selectedTarget(params.nodeId, message) };
    if (params.dryRun) return (await fixDesign(params)).json;
    const { json, root } = await runMutation(message, (begin) => fixDesign(params, begin), LONG_TIMEOUT_MS);
    json.remaining = (await checkDesign(root, 1, "info", { stale: false })).summary;
    if (params.screenshot) json.screenshot = await screenshotOf(topLevelOf(root));
    return json;
  },

  preview_design: (params, message) => {
    const page = figma.currentPage;
    const nodeId = selectedTarget(params.nodeId, message);
    const preview = {};
    return runMutation(message, () => previewDesign({ ...params, nodeId }, page, preview), LONG_TIMEOUT_MS, { preview });
  },

  fill_from_data: async (params, message) => finish(await runMutation(message, (begin) => fillFromData(params, begin), LONG_TIMEOUT_MS), params.screenshot),

  apply_copy: async (params, message) => {
    const { selection } = callerView(message.overlaps);
    return finish(await runMutation(message, (begin) => applyCopy(params, selection, begin), LONG_TIMEOUT_MS), params.screenshot);
  },

  prepare_handoff: async (params, message) => {
    if (params.nodeId !== undefined || params.status !== undefined || params.links?.some((link) => link.nodeId === undefined)) {
      params = { ...params, nodeId: selectedTarget(params.nodeId, message) };
    }
    return (await runMutation(message, () => prepareHandoff(params), BUILD_TIMEOUT_MS, { skipUndo: true })).json;
  },

  link_prototype: (params, message) => runMutation(message, (begin) => linkPrototype(params, begin), BUILD_TIMEOUT_MS),
};

/** What every changing command reports afterwards: new layout problems, and a screenshot if asked for. */
async function finish({ json, touched }: { json: Json; touched: SceneNode[] }, screenshot: boolean | undefined, check = true): Promise<Json> {
  const present = touched.filter((node) => !node.removed);
  const problems = check ? await quickCheck(present.map(topLevelOf)) : undefined;
  if (problems) json.check = problems;
  if (screenshot) json.screenshot = await screenshotOf(present[0] && topLevelOf(present[0]));
  return json;
}

async function saveCheckpoint(params: CommandParams["save_checkpoint"]): Promise<Json> {
  // Figma's docs: changes made right before saving may be missing from the
  // version unless it waits a moment.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const version = await figma.saveVersionHistoryAsync(params.title, params.description);
  return {
    versionId: version.id,
    title: params.title,
    hint: "Restore it from File → Show version history in Figma if needed.",
  };
}

async function handleCommand(msg: CommandMessage): Promise<void> {
  const answered = commandReceived(msg.id, msg.client);
  try {
    if (!Object.prototype.hasOwnProperty.call(handlers, msg.command)) {
      throw new Error(`Unknown command: ${msg.command}`);
    }
    if (msg.budgetMs !== undefined && !Number.isFinite(msg.budgetMs)) throw new Error("Invalid command time budget.");
    if (!supportsCancellation(msg) && !isSafeRead(msg.command, msg.params)) {
      throw new Error(UPDATE_BOTH);
    }
    if (!isSafeRead(msg.command, msg.params)) {
      const unseen = unseenEdits(msg.client);
      if (unseen.length) msg = { ...msg, overlaps: [...(msg.overlaps ?? []), ...unseen] };
      editReceived(msg.id, msg.command, msg.client);
      editSent(msg.client);
    }
    const story = tell(msg);
    const handler = handlers[msg.command as CommandName] as (params: unknown, message: CommandMessage) => Promise<unknown>;
    const result = await handler(msg.params || {}, msg);
    toServer({ id: msg.id, ok: true, result });
    story?.answered(result);
  } catch (err) {
    toServer({ id: msg.id, ok: false, error: errorMessage(err) });
    storyOf(msg.id)?.failed(whatIsLeft(msg.id));
  } finally {
    commandFinished(msg.id);
    answered();
  }
}

async function getStyles(params: CommandParams["get_styles"]): Promise<Json> {
  const paintStyles = await figma.getLocalPaintStylesAsync();
  const textStyles = await figma.getLocalTextStylesAsync();
  const effectStyles = await figma.getLocalEffectStylesAsync();

  const out: Json = {
    paintStyles: paintStyles.map((style) => ({ id: style.id, name: style.name, paints: serializePaints(style.paints) })),
    textStyles: textStyles.map((style) => ({
      id: style.id,
      name: style.name,
      fontName: style.fontName,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing.value !== 0 ? style.letterSpacing : undefined,
      textCase: serializeTextCase(style.textCase),
    })),
    effectStyles: effectStyles.map((style) => ({
      id: style.id,
      name: style.name,
      effects: style.effects.map(serializeEffect),
    })),
  };

  if (params.includeVariables !== false) {
    const collections = await figma.variables.getLocalVariableCollectionsAsync();
    const variables = await figma.variables.getLocalVariablesAsync();
    out.variableCollections = collections.map((collection) => ({
      id: collection.id,
      name: collection.name,
      modes: collection.modes,
      variables: variables
        .filter((variable) => variable.variableCollectionId === collection.id)
        .map((variable) => {
          const valuesByMode: Json = {};
          for (const modeId of Object.keys(variable.valuesByMode)) {
            valuesByMode[modeId] = serializeVariableValue(variable.valuesByMode[modeId]);
          }
          return { id: variable.id, name: variable.name, type: variable.resolvedType, valuesByMode };
        }),
    }));
  }
  if (params.includeLibraries) out.libraryVariables = await libraryVariables();
  return out;
}
