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
  const text = new Map(photos.map((photo) => [photo.uri, photo.text]));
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
    async search(query, preset, serializedLookups, mode, serializedScores) {
      const { terms, ancestors } = JSON.parse(serializedLookups);
      const relevance = new Map(Object.entries(JSON.parse(serializedScores)));
      let candidates = [];
      const scores = await rankScenes(index, query, {
        preset,
        textIndex,
        tokenizer,
        captionIdf,
        resolveTerm: (label) => (Object.hasOwn(terms, label) ? { qids: terms[label] } : null),
        ancestorsOf: () => new Map(Object.entries(ancestors).map(([qid, values]) => [qid, new Set(values)])),
        llmRerank:
          mode === "local"
            ? undefined
            : (_, uris) => {
                candidates = uris.map((uri) => ({
                  uri,
                  text: [text.get(uri), ...(index.photos.get(uri)?.nodes ?? []).map((node) => node.label)]
                    .filter(Boolean)
                    .join(" ")
                    .slice(0, 500),
                }));
                return new Map(uris.filter((uri) => relevance.has(uri)).map((uri) => [uri, relevance.get(uri)]));
              },
      });
      return JSON.stringify({ hits: scores.map(({ uri, band }) => ({ uri, band })), candidates });
    },
  };
}
