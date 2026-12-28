// Text checks on compiled scripts. They run on esbuild output, without
// TypeScript and with a known layout. No text check can settle what JavaScript does,
// so each answer below is chosen for what happens when it is wrong.

const KEYWORD_BEFORE = /(?:^|[^.\w$])(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield)$/;
/** Literals that stay readable, because the checks below look for them. Others are only prose or data. */
const NAMES = /^(?:selection|selectedTextRange|devStatus|(?:add|edit|delete)ComponentProperty)$/;

/**
 * The script with every text and RegExp blanked out, `x["name"]` written as
 * `x.name`, and the code inside templates kept. Returns nothing when a literal
 * cannot be told apart from code. esbuild puts spaces around a division, which
 * a RegExp after an operand would not have.
 */
function executableText(source: string): string | undefined {
  const parts: string[] = [];
  const holes: number[] = [];
  let depth = 0;
  let from = 0;
  let operand = false; // whether what was cut just before `from` is a value
  const cut = (start: number, end: number, instead: string) => {
    parts.push(source.slice(from, start), instead);
    from = next.lastIndex = end;
    operand = true;
  };
  /** Index of the quote, or of the `${`, that ends the text starting at `start`. */
  const textEnd = (start: number, quote: string): number => {
    for (let i = start; i < source.length; i++) {
      if (source[i] === "\\") i++;
      else if (source[i] === quote || (quote === "`" && source[i] === "$" && source[i + 1] === "{")) return i;
    }
    return -1;
  };
  const lastIsOperand = (at: number): boolean => {
    let last = at - 1;
    while (last >= from && /\s/.test(source[last])) last--;
    if (last < from) return operand;
    const word = source.slice(Math.max(from, last - 10), last + 1);
    return /(?:[\w$)\]}]|\+\+|--)$/.test(word) && !KEYWORD_BEFORE.test(word);
  };
  const next = /["'`/{}]/g;
  for (let match; (match = next.exec(source));) {
    const start = match.index;
    const char = match[0];
    if (char === "{") depth++;
    else if (char === "}" && holes[holes.length - 1] !== depth) depth--;
    else if (char === "`" || char === "}") {
      const end = textEnd(start + 1, "`");
      if (end < 0) return;
      const hole = source[end] === "$";
      if (char === "}") holes.pop();
      cut(start, end + (hole ? 2 : 1), (char === "`" ? '(""' : ")") + (hole ? " + (" : ")"));
      if (hole) holes.push(depth);
      operand = !hole;
    } else if (char === "/") {
      // esbuild keeps the comments inside object literals, calls and classes.
      const block = source[start + 1] === "*";
      if (block || source[start + 1] === "/") {
        const end = source.indexOf(block ? "*/" : "\n", start + 2);
        if (end < 0) return;
        // Whether a value came before it, for a `/` that comes after it
        const value: boolean = lastIsOperand(start);
        cut(start, block ? end + 2 : end, "");
        operand = value;
        continue;
      }
      if (lastIsOperand(start)) {
        if (source[start - 1] !== " " || !/[ =]/.test(source[start + 1])) return;
        continue;
      }
      let end = start + 1;
      for (let set = false; set || source[end] !== "/"; end++) {
        if (source[end] === "\\") end++;
        else if (source[end] === "[") set = true;
        else if (source[end] === "]") set = false;
        if (end >= source.length || source[end] === "\n") return;
      }
      do end++; while (/[a-z]/.test(source[end] || ""));
      cut(start, end, '""');
    } else {
      const end = textEnd(start + 1, char);
      if (end < 0) return;
      // esbuild has already resolved escapes such as "\x73election".
      const text = end - start < 80 ? source.slice(start + 1, end) : "";
      if (source[start - 1] === "[" && source[end + 1] === "]" && /[\w$)\]}"'`]/.test(source[start - 2] || "") && /^[A-Za-z_$][\w$]*$/.test(text)) {
        cut(start - 1, end + 2, "." + text);
      } else cut(start, end + 1, NAMES.test(text) ? text : '""');
    }
  }
  return holes.length ? undefined : parts.join("") + source.slice(from);
}

type Kind = "number" | "literal" | "function" | "unknown";
const ARITHMETIC = /^[\w$.]+ [-*%] [\w$.]+$/;

/** One pass over code without texts: the partner of every bracket, and what each name can stand for. */
function readNames(code: string): { partner: Map<number, number>; kinds: Map<string, Kind> } | undefined {
  const partner = new Map<number, number>();
  const open: number[] = [];
  const brackets = /[()[\]{}]/g;
  for (let match; (match = brackets.exec(code));) {
    if ("([{".indexOf(match[0]) >= 0) open.push(match.index);
    else {
      const start = open.pop();
      if (start === undefined || "([{".indexOf(code[start]) !== ")]}".indexOf(match[0])) return;
      partner.set(start, match.index);
      partner.set(match.index, start);
    }
  }
  if (open.length) return;

  const kinds = new Map<string, Kind>();
  const bind = (name: string, kind: Kind) => kinds.set(name, kinds.has(name) && kinds.get(name) !== kind ? "unknown" : kind);
  const bindAll = (text: string) => (text.match(/[A-Za-z_$][\w$]*/g) || []).forEach((name) => bind(name, "unknown"));
  const assignments = /(^|[^.\w$])([A-Za-z_$][\w$]*) (=|\+=|\*\*=|[-*/%]=|<<=|>>>?=|[&|^]=|of|in)(?![=>\w$])\s*/g;
  for (let match; (match = assignments.exec(code));) {
    const [, lead, name, operator] = match;
    const at = assignments.lastIndex;
    // Another name can follow directly, as in `a = b = 0`.
    assignments.lastIndex = match.index + lead.length + name.length;
    if (operator === "of" || operator === "in") {
      if (/(?:\b(?:const|let|var) |\bfor \()$/.test(code.slice(Math.max(0, match.index - 6), match.index + 1))) bind(name, "unknown");
      continue;
    }
    const value = /^[^;,()[\]{}\n]*/.exec(code.slice(at, at + 200))![0];
    const isEnd = (index: number) => /^[;,)\n]?$/.test(code[index] || "");
    const number = isEnd(at + value.length) && (/^\d+$/.test(value.trim()) || ARITHMETIC.test(value.trim()));
    const close = partner.get(at);
    if (operator !== "=") {
      // Any other operator but += makes a number of whatever it gets.
      if (operator === "+=" && !number) bind(name, "unknown");
    } else if (number) bind(name, "number");
    else if (/[{[]/.test(code[at]) && close !== undefined && isEnd(close + 1)) bind(name, "literal");
    else if (/^function\b/.test(value) || (code[at] === "(" && close !== undefined && code.slice(close + 1, close + 4) === " =>")) bind(name, "function");
    else bind(name, "unknown");
  }
  const functions = /\bfunction\*? ([\w$]+)\(/g;
  for (let match; (match = functions.exec(code));) bind(match[1], "function");
  // Parameters and caught errors. The second one of an array callback is the index.
  const lists = /\) (?:=>|\{)/g;
  for (let match; (match = lists.exec(code));) {
    const start = partner.get(match.index)!;
    const before = code.slice(Math.max(0, start - 24), start);
    if (match[0] === ") {" && /\b(?:if|for|while|switch|with) $/.test(before)) continue;
    const text = code.slice(start + 1, match.index);
    const index = /\.(?:forEach|map|filter|some|every|find|findIndex|flatMap)\($/.test(before) && !/\b(?:Map|Set)\b/.test(code)
      ? /^([\w$]+), ([\w$]+)$/.exec(text) : null;
    if (index) {
      bind(index[1], "unknown");
      bind(index[2], "number");
    } else bindAll(text);
  }
  // Destructuring, declared or not.
  const patterns = /[\]}] (?:=(?![=>])|of\b|in\b)/g;
  for (let match; (match = patterns.exec(code));) {
    const start = partner.get(match.index)!;
    if (!/[\w$)\]}"]/.test(code[start - 1] || "")) bindAll(code.slice(start + 1, match.index));
  }
  return { partner, kinds };
}

interface Computed {
  /** Where the code after the closing bracket starts. */
  end: number;
  /** A number, or the id or type of a layer, by the look of it. */
  harmless: boolean;
}

/**
 * Every `object[key]` and `{ [key]: … }` whose key is not written out, except
 * on an object or array the script itself wrote out. The `harmless` ones are
 * unlikely to name a property. That is a guess: in data, `type` can be "opacity".
 */
function computedKeys(code: string, names: ReturnType<typeof readNames>): Computed[] {
  const out: Computed[] = [];
  const open: number[] = [];
  const brackets = /[[\]]/g;
  for (let match; (match = brackets.exec(code));) {
    if (match[0] === "[") {
      open.push(match.index);
      continue;
    }
    const start = open.pop();
    if (start === undefined) continue;
    const member = /[\w$)\]}"'`]/.test(code[start - 1] || "");
    if (!member && code[match.index + 1] !== ":") continue;
    const key = code.slice(start + 1, match.index);
    if (/^(?:\d+|"[^"\\]*"|'[^'\\]*'|`[^`\\$]*`)$/.test(key) && !/selec|devStatus|ComponentProperty/.test(key)) continue;
    let harmless = false;
    if (names) {
      const { kinds } = names;
      const counter = /^([\w$]+)(?: \+ \d+)?$/.exec(key);
      harmless = ARITHMETIC.test(key) || /^[\w$.]+\.(?:id|type|length)$/.test(key) || (!!counter && kinds.get(counter[1]) === "number");
      const receiver = member ? /(?:^|[^.\w$])([A-Za-z_$][\w$]*)$/.exec(code.slice(Math.max(0, start - 60), start)) : null;
      if (receiver && kinds.get(receiver[1]) === "literal") continue;
    }
    out.push({ end: match.index + 1, harmless });
  }
  return out;
}

/** Whether some `object[key]` that could name any property is assigned, called or bound. */
function writesComputedKey(code: string, keys: Computed[]): boolean {
  const write = /\s*(?:\(|\+\+|--|\.(?:bind|apply|call)\b|(?:[+*/%&|?^-]*|<<|>>>?)=(?!=|>)|(?:of|in)\b|(?:[\]}]\s*){1,64}=(?!=|>))/y;
  return keys.some(({ end }) => {
    write.lastIndex = end;
    return write.test(code);
  });
}

// Calls that cannot change the document. Everything else counts as a write.
const list = (text: string) => new Set(text.split(" "));
const READ_CALLS = list(
  "getNodeByIdAsync getNodeById loadAsync loadAllPagesAsync loadFontAsync listAvailableFontsAsync getMainComponentAsync getInstancesAsync getPublishStatusAsync " +
  "getLocalPaintStylesAsync getLocalTextStylesAsync getLocalEffectStylesAsync getLocalGridStylesAsync getStyleByIdAsync " +
  "getLocalVariablesAsync getLocalVariableCollectionsAsync getVariableByIdAsync getVariableCollectionByIdAsync resolveForConsumer " +
  "findAll findOne findChild findChildren findAllWithCriteria getStyledTextSegments getPluginData getPluginDataKeys getSharedPluginData exportAsync getCSSAsync " +
  "getRangeFills getRangeFontName getRangeFontSize getRangeAllFontNames getRangeTextStyleId getRangeFillStyleId getRangeLineHeight getRangeLetterSpacing " +
  "map filter forEach reduce reduceRight some every find findIndex findLast flatMap flat includes indexOf lastIndexOf join slice concat push pop shift unshift sort reverse splice " +
  "get has add set keys values entries fromEntries from isArray of is freeze split replace replaceAll trim toLowerCase toUpperCase startsWith endsWith padStart padEnd test match exec search repeat " +
  "charAt charCodeAt codePointAt fromCharCode substring substr toFixed toString localeCompare round floor ceil max min abs sqrt pow hypot sign trunc log2 log10 parse stringify isFinite isNaN isInteger " +
  "log info warn error debug then catch finally all allSettled race resolve reject now paint color",
);
const READ_FUNCTIONS = list(
  "if for while switch catch return typeof await function async of in yield throw void new else do case __async " +
  "Array Boolean Date Error Map Number Object Promise RangeError RegExp Set String Symbol TypeError WeakMap WeakSet parseInt parseFloat isNaN isFinite setTimeout clearTimeout",
);
const WRITERS =
  /\b(?!(?:removed|setTimeout|clearTimeout|replaceAll|__async)\b)(?:remove|append|insert|set[A-Z]|create|clone|detach|swap|reset|add[A-Z]|edit|delete|group|ungroup|flatten|union|subtract|intersect|exclude|combine|import|rescale|resize|clear[A-Z]|apply|call|bind|assign|define|Reflect|eval|Function|constructor|commit|trigger|save|replace[A-Z]|relaunch|lock|unlock|move|expand|notify|show|open|on\b|once\b|build|annotate|refresh|__)/;

function onlyReads(text: string, names: NonNullable<ReturnType<typeof readNames>>, keys: Computed[]): boolean {
  const code = text.replace(/\bfigma\.skipInvisibleInstanceChildren = (?:true|false);/g, "");
  if (WRITERS.test(code) || writesComputedKey(text, keys)) return false;
  // Assignment to a property, also as the target of a pattern or a loop
  if (/\.[\w$]+\s*(?:(?:[-+*/%&|?^]*|<<|>>>?)=(?!=|>)|\+\+|--|(?:of|in)\b)|(?:\+\+|--)[\w$]+\s*[.[(]/.test(code)) return false;
  const patterns = /[\]}] (?:=(?![=>])|of\b)/g;
  for (let match; (match = patterns.exec(text));) {
    const start = names.partner.get(match.index)!;
    // Not `a[b.c] = …`, which writesComputedKey has judged.
    if (!/[\w$)\]}"]/.test(text[start - 1] || "") && /[.[(]/.test(text.slice(start + 1, match.index))) return false;
  }
  const calls = /(\.?)([\w$]+|[)\]])\s*\(/g;
  for (let match; (match = calls.exec(code));) {
    const [, dot, name] = match;
    if (dot ? !READ_CALLS.has(name) : !READ_FUNCTIONS.has(name) && names.kinds.get(name) !== "function") return false;
  }
  return true;
}

export interface ScriptEffects {
  selection: boolean;
  page: boolean;
  splitUndo: boolean;
  writes: boolean;
}

/**
 * `selection`: the script may read the selection. This only matters once the
 * selection really changed under it (plugin/src/view.ts), so every key that may
 * be a property name, and everything that can list or copy an object's
 * properties, counts. A wrong yes costs a refusal; a wrong no, the wrong layer.
 *
 * `page`: it may use or change the current page or the view, also by creating
 * or cloning a layer there. Decides whether show_in_figma waits for the script,
 * and the script for a page switch. A wrong yes costs a wait.
 *
 * `splitUndo`: the script names an API that ends Figma's undo step and seems to
 * write through it. A wrong yes leaves a failed script's layers behind; a wrong
 * no still gets the usual single undo, for what came after the split.
 * Unnamed computed writes, as in most loops, are therefore not evidence.
 *
 * `writes`: it may change the document. No only if every call and assignment is
 * known to be harmless: a wrong no leaves a failed script's changes behind, a
 * wrong yes only means that a failure undoes the last step, as for any edit.
 */
export function scriptEffects(compiled: string): ScriptEffects {
  // esbuild hoists its spread/rest helpers before our wrapper. Their own
  // computed writes target fresh objects; calls to them stay in the body.
  const wrapper = /^var __figmaBridgeMain = function\(figma, console, h\) \{/m.exec(compiled);
  const body = wrapper ? compiled.slice(wrapper.index + wrapper[0].length, compiled.lastIndexOf("}")) : compiled;
  const text = executableText(body);
  const code = text ?? body;
  const names = text === undefined ? undefined : readNames(text);
  const computed = computedKeys(code, names);
  const keys = computed.filter((key) => !key.harmless);

  const selection = /selec/i.test(code) || keys.length > 0
    || /\b(?:eval|Function|constructor|Reflect|stringify|structuredClone|__lookupGetter__|__spreadValues|__spreadProps|__objRest)\b/.test(code)
    || /\bObject\b(?!\.(?:keys|fromEntries|freeze|is)\b)/.test(code)
    || (/\bfor \(/.test(code) && / in /.test(code));

  const page = selection || /[cC]urrentPage|\b(?:create\w+|clone|flatten|viewport|h)\b/.test(code);

  // Reads such as n.devStatus === null do not end an undo step.
  const method = code.search(/\b(?:add|edit|delete)ComponentProperty\b/);
  const splitUndo = /\.devStatus\s*(?:[+*/%&|?^-]*=(?!=|>)|\+\+|--|(?:of|in)\b|(?:,[^;\n]{0,2000})?(?:[\]}]\s*){1,64}=(?!=))/.test(code)
    || (method >= 0 && (/\b(?:add|edit|delete)ComponentProperty\s*\(/.test(code)
      || /\.(?:call|apply|bind)\s*\(/.test(code.slice(method)) || /\bReflect\.apply\b/.test(code)))
    // The name as a key, a property of a literal or an alias, with a write that could use it
    || (/(?:^|[^.\w$])(?:devStatus|(?:add|edit|delete)ComponentProperty)\b/.test(code)
      && (/\b(?:Reflect|definePropert(?:y|ies))\b|\bassign\b(?!\(\{)/.test(code) || writesComputedKey(code, keys)));

  // A guess about the key is not enough here: the failure would not be undone.
  const writes = !names || !onlyReads(text!, names, computed);
  return { selection, page, splitUndo, writes };
}
