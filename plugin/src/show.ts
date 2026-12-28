// show_in_figma: pointing the user at the layers being talked about.

import type { CommandParams } from "../../src/protocol";
import { HIDDEN_WINDOW_HELP, isWindowHidden } from "./export";
import { pageNodeOf } from "./layers";
import { whenSettled } from "./run";
import { summarize } from "./serialize";
import { requireNode, withTimeout, type Json } from "./util";

const PAGE_SWITCH_LIMIT_MS = 15000;

/**
 * Page switches Figma has not finished. A switch cannot be taken back, so it can
 * still land after its call was cancelled or gave up. Nothing that depends on
 * the current page may start before that.
 */
export const pageSwitches = new Set<Promise<void>>();

function switchPage(page: PageNode): Promise<void> {
  const switching = figma.setCurrentPageAsync(page);
  pageSwitches.add(switching);
  whenSettled(switching, () => pageSwitches.delete(switching));
  return switching;
}

export async function showInFigma(params: CommandParams["show_in_figma"]): Promise<Json> {
  const nodes: BaseNode[] = [];
  for (const id of params.nodeIds) nodes.push(await requireNode(id));
  const page = pageNodeOf(nodes[0]);
  if (!page) throw new Error("The document itself cannot be selected; pass a layer or a page.");
  const elsewhere = nodes.filter((node) => pageNodeOf(node) !== page)[0];
  if (elsewhere) throw new Error(`"${elsewhere.name}" is on another page than "${nodes[0].name}". Show one page at a time.`);
  if (page !== figma.currentPage) {
    // Figma waits with switching pages until its window can be seen.
    if (isWindowHidden()) throw new Error(`"${nodes[0].name}" is on page "${page.name}", and the page cannot be switched now. ${HIDDEN_WINDOW_HELP}`);
    await withTimeout(switchPage(page), PAGE_SWITCH_LIMIT_MS, () => new Error(`Figma did not switch to page "${page.name}". ${HIDDEN_WINDOW_HELP}`));
  }
  const layers = nodes.filter((node) => node.type !== "PAGE") as SceneNode[];
  page.selection = layers;
  figma.viewport.scrollAndZoomIntoView(layers.length ? layers : page.children);
  return { page: page.name, selected: layers.map(summarize) };
}
