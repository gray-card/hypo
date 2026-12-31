import type { Panproto } from "@panproto/core";
import { assertRecord, NS } from "@hypo/lexicon";
import { readSequence } from "./editing.ts";

type Body = Record<string, unknown>;
const root = NS.edit.recipe + ":body";
const version = "graycard.recipe-projection.v1";
export const recipeSchema = "graycard.edit.v1";

// Keep the variable-length operation list in one JSON scalar. Its node identity
// stays fixed across insertion and reordering in the projected view.
function lens(engine: Panproto) {
  using schema = engine.parseSchemaBundle("atproto", [
    {
      lexicon: 1,
      id: NS.edit.recipe,
      defs: {
        main: {
          type: "record",
          key: "tid",
          record: {
            type: "object",
            properties: { steps: { type: "string" }, source: { type: "string" } },
          },
        },
      },
    },
  ]);
  using chain = engine.compileLensDocument(
    {
      id: version,
      source: NS.edit.recipe,
      target: NS.edit.recipe,
      steps: [{ remove_field: "source" }],
    },
    root,
  );
  return chain.instantiate(schema);
}

export function projectRecipe(engine: Panproto, recipe: Body, subject = recipe.subject) {
  assertRecord(NS.edit.recipe, recipe);
  if (
    recipe.engine !== "graycard" ||
    (recipe.$type && recipe.$type !== NS.edit.recipe) ||
    (recipe.subject && recipe.subject !== subject) ||
    !subject
  )
    throw Error("Expected a Gray Card recipe for this photo.");
  const graph = recipe.graph as Body;
  if (!graph || recipe.schemaVersion !== recipeSchema || !Array.isArray(graph.steps))
    throw Error("Expected a current Gray Card recipe.");
  const operations = graph.steps;
  using transform = lens(engine);
  const { view, complement } = transform.getJson(
    { steps: JSON.stringify(operations), source: JSON.stringify(recipe) },
    root,
  );
  const steps = JSON.parse((view as { steps: string }).steps);
  return readSequence({
    $type: NS.edit.sequence,
    subject,
    createdAt: recipe.createdAt,
    steps,
    ...(recipe.baseArtifact ? { baseArtifact: recipe.baseArtifact } : {}),
    recipeProjection: {
      version,
      subject,
      complement: btoa(Array.from(complement, (b) => String.fromCharCode(b)).join("")),
    },
  });
}

export function restoreRecipe(engine: Panproto, input: unknown) {
  const sequence = readSequence(input);
  const projection = (sequence as Body).recipeProjection as
    { version: string; subject: string; complement: string } | undefined;
  let recipe: Body = {
    $type: NS.edit.recipe,
    engine: "graycard",
    subject: sequence.subject,
    createdAt: sequence.createdAt,
  };
  if (projection) {
    if (projection.version !== version || projection.subject !== sequence.subject)
      throw Error("Incompatible recipe projection.");
    using transform = lens(engine);
    const restored = transform.putJson(
      { steps: JSON.stringify(sequence.steps) },
      Uint8Array.from(atob(projection.complement), (x) => x.charCodeAt(0)),
      root,
    ) as { source: string; steps: string };
    recipe = JSON.parse(restored.source);
    if (recipe.engine !== "graycard" || (recipe.subject && recipe.subject !== sequence.subject))
      throw Error("Recipe subject mismatch.");
    assertRecord(NS.edit.recipe, recipe);
    if (JSON.stringify(JSON.parse(restored.steps)) !== JSON.stringify(sequence.steps))
      throw Error("Invalid restored operations.");
  }
  const graph = recipe.graph as Body | undefined;
  if (projection && (recipe.schemaVersion !== recipeSchema || !Array.isArray(graph?.steps)))
    throw Error("Unexpected recipe schema.");
  if (JSON.stringify(graph?.steps) !== JSON.stringify(sequence.steps)) delete recipe.paramsHash;
  const result = { ...recipe, schemaVersion: recipeSchema, graph: { ...graph, steps: sequence.steps } };
  assertRecord(NS.edit.recipe, result);
  return result;
}
