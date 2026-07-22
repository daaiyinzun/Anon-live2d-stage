import type {
  ModelRegistryDefinition,
  ModelRegistryEntry,
  ModelResourceBundle,
} from "../protocol/types";

export class ModelRegistry {
  private readonly entries = new Map<string, ModelRegistryEntry>();

  constructor(private readonly definition: ModelRegistryDefinition) {
    if (definition.schemaVersion !== "anon.model-registry/v1") {
      throw new Error(`不支持的模型注册表版本：${definition.schemaVersion}`);
    }
    for (const entry of definition.models) {
      if (!entry.modelId || this.entries.has(entry.modelId)) throw new Error(`模型 ID 重复或为空：${entry.modelId}`);
      this.entries.set(entry.modelId, Object.freeze({ ...entry }));
    }
    if (!this.entries.has(definition.defaultModelId)) {
      throw new Error(`默认模型不存在：${definition.defaultModelId}`);
    }
  }

  get defaultModelId(): string {
    return this.definition.defaultModelId;
  }

  get(modelId: string): ModelRegistryEntry | undefined {
    return this.entries.get(modelId);
  }

  list(): ModelRegistryEntry[] {
    return [...this.entries.values()].map((entry) => ({ ...entry, capabilities: { ...entry.capabilities } }));
  }
}

export interface ModelResourceLoader {
  load(entry: ModelRegistryEntry, signal?: AbortSignal): Promise<ModelResourceBundle>;
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
  try {
    return await response.json() as T;
  } catch (error) {
    throw new Error(`JSON 解析失败：${url}；${String(error)}`);
  }
}

export class HttpModelResourceLoader implements ModelResourceLoader {
  async load(entry: ModelRegistryEntry, signal?: AbortSignal): Promise<ModelResourceBundle> {
    const [manifest, semanticMap, inventory, hitAreas, capabilityMatrix, audit] = await Promise.all([
      fetchJson<ModelResourceBundle["manifest"]>(entry.manifestUrl, signal),
      fetchJson<ModelResourceBundle["semanticMap"]>(entry.semanticMapUrl, signal),
      fetchJson<ModelResourceBundle["inventory"]>(entry.inventoryUrl, signal),
      fetchJson<ModelResourceBundle["hitAreas"]>(entry.hitAreasUrl, signal),
      fetchJson<ModelResourceBundle["capabilityMatrix"]>(entry.capabilityMatrixUrl, signal),
      fetchJson<ModelResourceBundle["audit"]>(entry.auditUrl, signal),
    ]);
    if (!Array.isArray(semanticMap.actions)) throw new Error(`${entry.modelId} 语义映射缺少 actions`);
    manifest.modelId = entry.modelId;
    manifest.runtimeFamily = entry.runtimeFamily;
    manifest.hitAreas = hitAreas;
    return { entry, manifest, semanticMap, inventory, hitAreas, capabilityMatrix, audit };
  }
}
