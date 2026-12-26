import {
  parseExpr,
  evalExpr,
  type Literal,
  type Panproto,
  type BuiltSchema,
  type ProtolensChainHandle,
} from "@panproto/core";

function literal(value: unknown): Literal {
  if (value == null) return { type: "null" };
  if (typeof value === "boolean") return { type: "bool", value };
  if (typeof value === "number") return Number.isSafeInteger(value) ? { type: "int", value } : { type: "float", value };
  if (typeof value === "string") return { type: "str", value };
  if (Array.isArray(value)) return { type: "list", items: value.map(literal) };
  if (typeof value === "object")
    return { type: "record", fields: Object.entries(value).map(([key, x]) => [key, literal(x)]) };
  throw Error("Expected JSON data");
}
function json(value: Literal): unknown {
  switch (value.type) {
    case "null":
      return null;
    case "list":
      return value.items.map(json);
    case "record":
      return Object.fromEntries(value.fields.map(([key, x]) => [key, json(x)]));
    case "int":
    case "str":
    case "bool":
    case "float":
      return value.value;
    default:
      throw Error("Expected a JSON expression result");
  }
}

/** ATProto properties are edges. Panproto 0.79 checks ComputeField against
 * attributes instead, so run the document's value expressions with the Panproto
 * evaluator. Structural documents still instantiate as bidirectional lenses. */
export function instantiateProjection(
  engine: Panproto,
  schema: BuiltSchema,
  chain: ProtolensChainHandle,
  doc: unknown,
  root: string,
) {
  const steps = (doc as { steps: { compute_field?: { target: string; expr: string } }[] }).steps;
  if (!steps.some((s) => s.compute_field)) return chain.instantiate(schema);
  const vertices = Object.keys(schema.vertices);
  if (!vertices.includes(root) || chain.fieldTransforms()[root]?.length !== steps.length)
    throw Error("Incomplete Panproto projection.");
  const fields = vertices.filter((v) => v.startsWith(root + ".")).map((v) => v.slice(root.length + 1));
  const expressions = steps.map((step) => {
    if (!step.compute_field) throw Error("Split structural and computed stages before projection.");
    return { key: step.compute_field.target, expr: parseExpr(step.compute_field.expr, engine._wasm) };
  });
  return {
    [Symbol.dispose]() {},
    getJson(record: unknown, vertex: string) {
      if (vertex !== root) throw Error("Unexpected Panproto root");
      const view = { ...(record as Record<string, unknown>) };
      const env = Object.fromEntries(fields.map((key) => [key, literal(view[key])]));
      for (const { key, expr } of expressions) {
        env[key] = evalExpr(expr, env, engine._wasm);
        view[key] = json(env[key]);
      }
      return { view };
    },
  };
}
export type Projection = ReturnType<typeof instantiateProjection>;
