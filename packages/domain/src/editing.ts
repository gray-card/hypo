import {
  assertRecord,
  type AppGraycardEditOperationStep as Step,
  type AppGraycardEditSequenceMain as Sequence,
  type AppGraycardEditSelectionSnapshot as Selection,
} from "@hypo/lexicon";

export function checkSelection(selection: Selection) {
  const { x, y, w, h } = selection.bbox;
  if (
    !selection.basis ||
    ![x, y, w, h].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    w <= 0 ||
    h <= 0 ||
    x + w > 1_000_000 ||
    y + h > 1_000_000
  )
    throw new Error("Selection must fit inside its reference image.");
}

export function checkSteps(steps: Step[]) {
  const ids = new Set<string>();
  let session = false;
  for (const [index, step] of steps.entries()) {
    if (step.kind === "graycard.session" || step.kind === "graycard.operator") {
      if (step.selection || step.selectionSnapshot || step.model || step.modelDigest || step.parameters.length)
        throw Error("Native parameters belong in engineData.");
      const data = step.engineData as { state?: string; operator?: string; params?: string };
      if (step.kind === "graycard.session") {
        if (index !== 0 || step.id !== "session" || step.enabled === false || typeof data?.state !== "string")
          throw Error("Keep the native session first.");
        const state = JSON.parse(data.state);
        if (!state || typeof state !== "object" || Array.isArray(state) || "settings" in state)
          throw Error("Settings belong in the operator steps.");
        session = true;
      } else {
        if (
          !session ||
          typeof data?.operator !== "string" ||
          !/^(0|[1-9]\d*)$/.test(data.operator) ||
          step.id !== "operator-" + data.operator ||
          typeof data.params !== "string" ||
          !JSON.parse(data.params)?.values
        )
          throw Error("Expected a native operator after its session.");
      }
    } else session = false;
    if (!step.id.trim() || !step.kind.trim() || ids.has(step.id))
      throw new Error("Each edit needs a distinct ID and an operation.");
    if (step.dependsOn?.some((id) => !ids.has(id))) throw new Error("An edit can depend only on earlier steps.");
    const names = new Set<string>();
    for (const p of step.parameters) {
      if (
        !p.name.trim() ||
        names.has(p.name) ||
        !Number.isSafeInteger(p.value) ||
        !Number.isSafeInteger(p.scale) ||
        p.scale < 1
      )
        throw new Error("Provide a unique name and scaled integer for each parameter.");
      names.add(p.name);
    }
    if (step.selectionSnapshot) checkSelection(step.selectionSnapshot);
    ids.add(step.id);
  }
}

export function readSequence(input: unknown): Sequence {
  assertRecord<Sequence>("app.graycard.edit.sequence", input);
  if (input.$type && input.$type !== "app.graycard.edit.sequence") throw new Error("Expected an edit sequence.");
  checkSteps(input.steps);
  return structuredClone(input);
}

export function createSequence(subject: string, steps: Step[], createdAt = new Date().toISOString()) {
  return readSequence({
    $type: "app.graycard.edit.sequence",
    subject,
    steps,
    createdAt,
    software: "Gray Card",
    softwareVersion: "0.1.0",
  });
}

export function branchSequence(source: Sequence, parentRevision: string, createdAt = new Date().toISOString()) {
  return readSequence({
    ...createSequence(source.subject, source.steps, createdAt),
    baseArtifact: source.baseArtifact,
    parentRevision,
  });
}

export function editDifference(a: Sequence, b: Sequence) {
  const before = readSequence(a).steps;
  const after = readSequence(b).steps;
  const byId = new Map(before.map((s, i) => [s.id, { s, i }]));
  const stable = (value: unknown): string =>
    JSON.stringify(value, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => x.localeCompare(y)))
        : v,
    );
  return {
    added: after.filter((s) => !byId.has(s.id)).map((s) => s.id),
    removed: before.filter((s) => !after.some((t) => t.id === s.id)).map((s) => s.id),
    changed: after.filter((s) => byId.has(s.id) && stable(byId.get(s.id)?.s) !== stable(s)).map((s) => s.id),
    moved: after.filter((s, i) => byId.has(s.id) && byId.get(s.id)?.i !== i).map((s) => s.id),
  };
}
