import captionModel from "../../../src/data/caption-idf.json";
import phraseModel from "../../../src/data/tokenizer-model.json";
import { buildIdfLookup } from "../../../src/data/captionIdf.js";
import {
  buildSceneIndex,
  buildTextIndex,
  makeTokenizer,
  parseQueryToIR,
  rankScenes,
} from "../../../src/sceneSearch.js";

const tokenizer = makeTokenizer({ phrases: phraseModel.phrases });
const captionIdf = buildIdfLookup(captionModel);

export function create(serialized) {
  const { photos, scenes, sceneNodes, sceneEdges } = JSON.parse(serialized);
  const index = buildSceneIndex({ scenes, sceneNodes, sceneEdges });
  const textIndex = buildTextIndex(photos, tokenizer);
  return {
    prepare(query) {
      const ir = parseQueryToIR(query, { relationForms: index.relationForms, objectForms: index.objectForms });
      const terms = new Set();
      function visit(clauses) {
        for (const clause of clauses) {
          if (clause.kind === "group") visit(clause.clauses);
          else for (const label of [clause.concept, clause.subject, clause.object]) if (label) terms.add(label);
        }
      }
      visit(ir.clauses);
      return JSON.stringify({ terms: [...terms], nodeQIDs: index.allNodeQids });
    },
    async search(query, preset, serializedLookups) {
      const { terms, ancestors } = JSON.parse(serializedLookups);
      const scores = await rankScenes(index, query, {
        preset,
        textIndex,
        tokenizer,
        captionIdf,
        resolveTerm: (label) => (Object.hasOwn(terms, label) ? { qids: terms[label] } : null),
        ancestorsOf: () => new Map(Object.entries(ancestors).map(([qid, values]) => [qid, new Set(values)])),
      });
      return JSON.stringify(scores.map(({ uri, band }) => ({ uri, band })));
    },
  };
}
