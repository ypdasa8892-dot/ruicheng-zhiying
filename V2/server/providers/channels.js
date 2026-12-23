/** 通道解析：从 DB 读取启用通道，按 id 或默认取 */

export function getChannel(store, id, kind) {
  if (id) {
    const row = store.get('SELECT * FROM channels WHERE id = ?', id);
    if (row) return normalize(row);
  }
  const row = store.get(
    'SELECT * FROM channels WHERE kind = ? AND enabled = 1 ORDER BY is_default DESC, created_at ASC LIMIT 1',
    kind,
  );
  return row ? normalize(row) : null;
}

export function normalize(row) {
  let models = [];
  try {
    models = JSON.parse(row.models || '[]');
  } catch {
    models = [];
  }
  let options = {};
  try {
    options = JSON.parse(row.options || '{}');
  } catch {
    options = {};
  }
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    provider: row.provider,
    baseUrl: (row.base_url || '').replace(/\/+$/, ''),
    apiKey: row.api_key || '',
    model: row.model || '',
    models,
    options,
    enabled: !!row.enabled,
    isDefault: !!row.is_default,
  };
}

export function publicChannel(ch) {
  if (!ch) return null;
  return {
    id: ch.id,
    name: ch.name,
    kind: ch.kind,
    provider: ch.provider,
    baseUrl: ch.baseUrl,
    model: ch.model,
    models: ch.models,
    options: ch.options,
    enabled: ch.enabled,
    isDefault: ch.isDefault,
    hasKey: !!ch.apiKey,
    keyPreview: ch.apiKey ? `${ch.apiKey.slice(0, 4)}••••${ch.apiKey.slice(-4)}` : '',
  };
}

export const PROVIDERS = {
  llm: [
    { id: 'openai-chat', label: 'OpenAI 兼容 /chat/completions', needKey: true },
    { id: 'mock', label: 'Mock（不调用外部）', needKey: false },
  ],
  image: [
    { id: 'openai-image', label: 'OpenAI 兼容 /images/edits（GPT-Image / Seedream 兼容网关）', needKey: true },
    { id: 'ark', label: '火山方舟 ARK（Seedream / SeedEdit）', needKey: true },
    { id: 'gemini', label: 'Google Gemini 图像', needKey: true },
    { id: 'mock', label: 'Mock（本地生成占位图）', needKey: false },
  ],
};
