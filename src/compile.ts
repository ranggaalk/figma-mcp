import { transform } from "esbuild";

/**
 * Figma's plugin sandbox rejects some newer syntax (optional chaining, object
 * spread, …), so agent-written code is lowered before it is sent. ES2016 rather
 * than ES2017 turns `await` into promise callbacks, which lets the plugin stop
 * code that is still waiting when its call is rolled back (plugin/src/run.ts).
 * The TypeScript loader also strips any type annotations the agent adds.
 */
export async function compileSnippet(code: string): Promise<string> {
  const forbidden = /\b(commitUndo|triggerUndo|closePlugin)\s*\(/.exec(code);
  if (forbidden) {
    throw new Error(
      `The code calls figma.${forbidden[1]}(), which was not run. ` +
        (forbidden[1] === "closePlugin"
          ? "Closing the plugin disconnects this bridge."
          : "The bridge manages undo itself: each call is one undo step and is rolled back automatically if it fails.") +
        " Remove the call and try again.",
    );
  }
  const wrapped = `var __figmaBridgeMain = async function (figma, console, h) {\n${code}\n};`;
  try {
    const { code: compiled } = await transform(wrapped, { loader: "ts", target: "es2016" });
    return compiled;
  } catch (err) {
    const errors = (err as { errors?: Array<{ text: string; location?: { line: number; column: number } | null }> })
      .errors;
    if (!errors?.length) throw err;
    const details = errors
      // Line numbers are shifted by one because of the wrapper's first line.
      .map((e) => (e.location ? `line ${e.location.line - 1}, column ${e.location.column}: ${e.text}` : e.text))
      .join("\n");
    throw new Error(`The code has a syntax error and was not run.\n${details}`);
  }
}
