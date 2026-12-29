import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseSync, Visitor } from "oxc-parser";

const SOURCE_FILE = /\.(?:[mc]?[jt]s|[jt]sx)$/;
const SUFFIXES = ["", ".ts", ".mts", ".mjs", ".js", ".cts", ".cjs", "/index.ts", "/index.mjs", "/index.js"];

export function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Every file below a folder, except hidden ones and node_modules; a linked folder is not entered. */
export function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

function canonical(path) {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    if (parent === path) return path;
    return canonical(parent) + path.slice(parent.length);
  }
}

function local(base, text, suffixes = SUFFIXES) {
  const path = resolve(base, text.split(/[?#]/, 1)[0]);
  const candidates = suffixes.map((s) => path + s);
  const target = candidates.find(isFile);
  return target ? { target: realpathSync(target) } : { missing: candidates.map(canonical) };
}

const literal = (node) =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : node?.type === "TemplateLiteral" && !node.expressions.length
      ? node.quasis[0].value.cooked
      : undefined;
const property = (node) => (node?.type === "Identifier" ? node.name : literal(node));

function bindings(pattern) {
  return pattern?.type === "ObjectPattern" ? pattern.properties.map((p) => property(p.key) ?? "*") : ["*"];
}

function parse(file, source, root) {
  const parsed = parseSync(file, source);
  const edges = [],
    calls = [],
    exports = [],
    paths = [],
    meta = [],
    problems = parsed.errors.map((error) => error.message);
  const base = dirname(file);
  const add = (specifier, names, typeOnly = false, range, resolveOnly = false) => {
    if (typeof specifier !== "string") {
      problems.push("Use a literal dynamic import or require so the runtime files are known.");
      return;
    }
    edges.push({
      specifier,
      names,
      typeOnly,
      resolveOnly,
      start: range?.start,
      end: range?.end,
      ...(specifier.startsWith(".") ? local(base, specifier) : {}),
    });
  };
  for (const { moduleRequest, entries } of parsed.module.staticImports)
    add(
      moduleRequest.value,
      entries.map((e) => e.importName.name ?? (e.importName.kind === "Default" ? "default" : "*")),
      entries.length > 0 && entries.every((e) => e.isType),
      moduleRequest,
    );
  for (const { entries } of parsed.module.staticExports) {
    for (const { exportName, importName, moduleRequest, isType } of entries) {
      if (exportName.kind !== "None") exports.push(exportName.name ?? "default");
      if (moduleRequest) add(moduleRequest.value, [importName.name ?? "*"], isType, moduleRequest);
    }
  }
  const bound = new Map();
  const identifiers = new Map();
  new Visitor({
    VariableDeclarator({ id, init }) {
      const value = init?.type === "AwaitExpression" ? init.argument : init;
      if (value) bound.set(value, bindings(id));
      if (id.type === "Identifier" && literal(init) !== undefined) identifiers.set(id.name, literal(init));
    },
    ForOfStatement({ left, right }) {
      const variable = left.declarations?.[0]?.id?.name;
      if (variable && right.type === "ArrayExpression") identifiers.set(variable, right.elements.map(literal));
    },
    ImportExpression(node) {
      add(literal(node.source), bound.get(node) ?? ["*"], false, node.source);
    },
    MemberExpression(node) {
      if (
        node.object.type === "MetaProperty" &&
        node.object.meta.name === "import" &&
        property(node.property) === "url"
      )
        meta.push({ start: node.start, end: node.end });
    },
    CallExpression(node) {
      const { callee, arguments: args } = node;
      const method = property(callee.property ?? callee);
      if (callee.type === "Identifier" && method === "require") add(literal(args[0]), bound.get(node) ?? ["*"]);
      if (callee.object?.type === "MetaProperty" && callee.object.meta.name === "import" && method === "resolve") {
        add(literal(args[0]), [], false, args[0], true);
        meta.push({ start: node.start, end: node.end, resolve: literal(args[0]) });
      }
      const receiver = property(callee.object);
      const first = literal(args[0]) ?? identifiers.get(args[0]?.name);
      for (const value of Array.isArray(first) ? first : [first])
        calls.push({
          method,
          receiver,
          first: value,
          start: node.start,
          end: node.end,
          exercises: args.some((arg) => arg.type !== "Literal" && arg.operator !== "typeof"),
        });
    },
    NewExpression({ callee, arguments: args }) {
      const path = literal(args[0]);
      if (callee.name === "URL" && path && !/^(?:[a-z]+:|\/)/i.test(path) && args[1]?.object?.type === "MetaProperty") {
        const ref = local(base, path);
        paths.push(ref);
        if (SOURCE_FILE.test(path)) edges.push({ specifier: path, names: ["*"], url: true, ...ref });
      }
    },
    Literal(node) {
      const path = literal(node);
      if (path && /^(?:src|test|assets|fixtures)\/[^\n]+\.[\w-]+$/.test(path)) paths.push(local(root, path, [""]));
    },
  }).visit(parsed.program);
  return { edges, calls, exports, paths, meta, problems };
}

export class ModuleGraph {
  #cache = new Map();
  constructor(root) {
    this.root = root;
  }

  read(file) {
    if (!this.#cache.has(file)) {
      const info =
        SOURCE_FILE.test(file) && isFile(file)
          ? parse(file, readFileSync(file, "utf8"), this.root)
          : { edges: [], calls: [], exports: [], paths: [], meta: [], problems: [] };
      this.#cache.set(file, info);
    }
    return this.#cache.get(file);
  }

  imports(file) {
    return this.read(file).edges.flatMap((edge) => edge.target ?? []);
  }

  dependencies(file) {
    const { edges, paths } = this.read(file);
    return [...edges, ...paths].flatMap((edge) => edge.target ?? edge.missing ?? []);
  }
}

/** Everything reachable from some files, those included. */
export function closure(entries, dependencies) {
  const seen = new Set();
  const open = [...entries];
  for (let file = open.pop(); file !== undefined; file = open.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    open.push(...dependencies(file));
  }
  return seen;
}
