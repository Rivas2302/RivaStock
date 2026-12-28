import type { FeatureExtractionPipeline } from '@huggingface/transformers';

export const EMBEDDING_MODEL = 'Xenova/multilingual-e5-small';
export const EMBEDDING_DIMENSIONS = 384;
export const QUERY_PREFIX = 'query: ';
export const PASSAGE_PREFIX = 'passage: ';

let extractor: Promise<FeatureExtractionPipeline> | null = null;
let modelCacheDirectory: string | undefined;
let transformerEnv: typeof import('@huggingface/transformers').env | undefined;
type FeaturePipelineFactory = (
  task: 'feature-extraction',
  model: string,
  options: { dtype: 'q8' },
) => Promise<FeatureExtractionPipeline>;

export function configureModelCache(directory: string): void {
  modelCacheDirectory = directory;
  if (transformerEnv) transformerEnv.cacheDir = directory;
}

export async function prepareModelCache(): Promise<void> {
  const { env } = await import('@huggingface/transformers');
  transformerEnv = env;
  if (modelCacheDirectory) env.cacheDir = modelCacheDirectory;
}

function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractor) {
    extractor = import('@huggingface/transformers').then(({ env, pipeline }) => {
      transformerEnv = env;
      if (modelCacheDirectory) env.cacheDir = modelCacheDirectory;
      const createPipeline = pipeline as unknown as FeaturePipelineFactory;
      return createPipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8' });
    })
      .catch((error: unknown) => {
        extractor = null;
        throw error;
      });
  }
  return extractor;
}

export function resourceBatchSize(profile = process.env.AI_BRIDGE_RESOURCE_PROFILE): number {
  return profile === 'savings' ? 4 : profile === 'performance' ? 32 : 16;
}

export async function embedTexts(texts: string[], batchSize = resourceBatchSize()): Promise<number[][]> {
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError('El lote de embeddings debe ser positivo.');
  if (texts.some((text) => typeof text !== 'string')) throw new TypeError('El texto para embeddings debe ser válido.');
  const fx = await getExtractor();
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const output = await fx(batch, { pooling: 'mean', normalize: true });
    const rows = output.tolist() as number[][];
    if (!Array.isArray(rows) || rows.length !== batch.length) throw new Error('Embedding inválido.');
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== EMBEDDING_DIMENSIONS || row.some((value) => !Number.isFinite(value))) {
        throw new Error('Embedding inválido.');
      }
      vectors.push(row.map((value) => Math.round(value * 1e6) / 1e6));
    }
  }
  return vectors;
}

export async function embedQuery(query: string): Promise<number[]> {
  const [embedding] = await embedTexts([`${QUERY_PREFIX}${query}`]);
  if (!embedding) throw new Error('Embedding inválido.');
  return embedding;
}
