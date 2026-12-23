/**
 * HTTP + SSE 客户端
 * ------------------------------------------------------------------
 * 约定：
 *   1. 所有接口走同源相对路径 /api/...，登录态靠 cookie（sid），
 *      所以 fetch 必须带 credentials，XHR 必须 withCredentials。
 *   2. 所有失败统一 throw 一个 Error：
 *        err.message —— 取响应 JSON 的 error 字段，取不到就用状态码兜底
 *        err.status  —— HTTP 状态码（网络错误时为 0）
 *        err.data    —— 响应 JSON 原文（可能是 null）
 *   3. 任何请求拿到 401 都会触发一次「未登录」广播，外壳据此切回登录页。
 */

/* ==================================================================== */
/* 基础请求                                                             */
/* ==================================================================== */

/** 401 时的订阅者（外壳的登录切换逻辑挂在这里） */
const unauthorizedHandlers = new Set();
let unauthorizedFired = false;

/**
 * 订阅「会话失效」事件（401）
 * 同一个会话周期内只会触发一次，避免并发请求同时弹登录页。
 */
export function onUnauthorized(fn) {
  if (typeof fn !== 'function') return () => {};
  unauthorizedHandlers.add(fn);
  return () => unauthorizedHandlers.delete(fn);
}

function fireUnauthorized() {
  if (unauthorizedFired) return;
  unauthorizedFired = true;
  for (const fn of Array.from(unauthorizedHandlers)) {
    try {
      fn();
    } catch (err) {
      console.error('[api] 未登录回调异常', err);
    }
  }
}

/** 登录成功后重新武装 401 广播 */
export function resetUnauthorized() {
  unauthorizedFired = false;
}

/**
 * 把查询参数对象拼成 query string
 * 会跳过 undefined / null / ''，数组用重复 key。
 */
function buildQuery(params) {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v === undefined || v === null || v === '') continue;
        sp.append(key, String(v));
      }
    } else if (typeof value === 'boolean') {
      sp.append(key, value ? '1' : '0');
    } else {
      sp.append(key, String(value));
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/** 从路径里安全地判断是否已是绝对地址 */
function joinPath(path, params) {
  const qs = buildQuery(params);
  if (!qs) return path;
  return path.includes('?') ? `${path}&${qs.slice(1)}` : `${path}${qs}`;
}

/**
 * 读响应体：优先 JSON，其次文本
 * 返回 { data, raw }
 */
async function readBody(res) {
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    try {
      return { data: await res.json(), raw: '' };
    } catch {
      return { data: null, raw: '' };
    }
  }
  const raw = await res.text().catch(() => '');
  return { data: null, raw };
}

/** 把响应统一成「成功返回 data / 失败 throw Error」 */
async function finalize(res, method, path) {
  const { data, raw } = await readBody(res);

  if (res.status === 401) {
    fireUnauthorized();
  }

  if (!res.ok) {
    const message =
      (data && (data.error || data.message)) ||
      (raw && raw.trim().slice(0, 200)) ||
      `${method} ${path} 请求失败（HTTP ${res.status}）`;
    const err = new Error(String(message));
    err.status = res.status;
    err.data = data;
    throw err;
  }

  // 204 / 空响应体
  if (data !== null) return data;
  if (raw) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/**
 * 核心请求方法
 * @param {string} method
 * @param {string} path
 * @param {object} [options]
 * @param {object} [options.body]    JSON 请求体
 * @param {object} [options.params]  查询参数
 * @param {object} [options.headers]
 * @param {number} [options.timeout] 毫秒，默认 120 秒
 * @param {boolean} [options.raw]    为 true 时返回 Response 本身
 */
async function request(method, path, options = {}) {
  const { body, params, headers = {}, timeout = 120000, raw = false, signal } = options;

  const finalPath = joinPath(path, params);
  const init = {
    method,
    credentials: 'same-origin',
    headers: { accept: 'application/json', ...headers },
    cache: 'no-store',
  };

  if (body !== undefined && body !== null) {
    // FormData 交给浏览器自己设 content-type（带 boundary）
    if (body instanceof FormData) {
      init.body = body;
    } else {
      init.headers['content-type'] = 'application/json; charset=utf-8';
      init.body = JSON.stringify(body);
    }
  }

  // 超时控制：把外部 signal 与内部定时器合并
  const controller = new AbortController();
  let timer = null;
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  if (timeout > 0) {
    timer = setTimeout(() => controller.abort(new Error('timeout')), timeout);
  }
  init.signal = controller.signal;

  let res;
  try {
    res = await fetch(finalPath, init);
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    // 用户主动取消：原样抛出，交给调用方识别
    if (err && err.name === 'AbortError') {
      const e = new Error(timeout > 0 && !signal?.aborted ? '请求超时，请稍后重试' : '请求已取消');
      e.status = 0;
      e.aborted = true;
      throw e;
    }
    const e = new Error(`网络错误：${err?.message || '无法连接服务器'}`);
    e.status = 0;
    throw e;
  }

  if (timer) clearTimeout(timer);
  if (signal) signal.removeEventListener('abort', onAbort);

  if (raw) return res;
  return finalize(res, method.toUpperCase(), finalPath);
}

/* ==================================================================== */
/* SSE：实时事件流                                                       */
/* ==================================================================== */

const stream = {
  es: null,               // EventSource 实例
  state: 'idle',          // idle | connecting | open | reconnecting | closed
  retry: 0,               // 当前重连次数
  timer: null,            // 重连定时器
  manualClose: false,     // 主动关闭（登出/离开页面）时不重连
  jobHandlers: new Set(),
  queueHandlers: new Set(),
  eventHandlers: new Set(),
  stateHandlers: new Set(),
};

const MAX_RETRY_DELAY = 30000;

function emit(set, ...args) {
  for (const fn of Array.from(set)) {
    try {
      fn(...args);
    } catch (err) {
      console.error('[api] 事件回调异常', err);
    }
  }
}

function setStreamState(state) {
  stream.state = state;
  emit(stream.stateHandlers, state);
}

/** 订阅连接状态：connecting / open / reconnecting / closed */
export function onStreamState(fn) {
  if (typeof fn !== 'function') return () => {};
  stream.stateHandlers.add(fn);
  fn(stream.state);
  return () => stream.stateHandlers.delete(fn);
}

/** 当前 SSE 连接状态 */
export function streamState() {
  return stream.state;
}

function scheduleReconnect() {
  if (stream.manualClose) return;
  if (stream.timer) return;

  // 指数退避：1s, 2s, 4s, 8s, 16s, 30s 封顶
  const delay = Math.min(MAX_RETRY_DELAY, 1000 * 2 ** Math.min(stream.retry, 5));
  stream.retry += 1;
  setStreamState('reconnecting');
  stream.timer = setTimeout(() => {
    stream.timer = null;
    openStream();
  }, delay);
}

function parsePayload(event) {
  try {
    return event.data ? JSON.parse(event.data) : null;
  } catch {
    return null;
  }
}

function openStream() {
  if (stream.manualClose) return;
  if (stream.es) return;

  // 浏览器不支持 / 不在安全上下文时兜底
  if (typeof EventSource === 'undefined') {
    setStreamState('closed');
    return;
  }

  setStreamState(stream.retry > 0 ? 'reconnecting' : 'connecting');

  let es;
  try {
    es = new EventSource('/api/events/stream', { withCredentials: true });
  } catch (err) {
    console.error('[api] 无法建立事件流', err);
    scheduleReconnect();
    return;
  }
  stream.es = es;

  es.addEventListener('open', () => {
    stream.retry = 0;
    setStreamState('open');
  });

  // 握手事件：带上当前队列计数
  es.addEventListener('hello', (event) => {
    const data = parsePayload(event) || {};
    if (data.counts) emit(stream.queueHandlers, data.counts);
    emit(stream.eventHandlers, { type: 'hello', data });
  });

  // 队列变化
  es.addEventListener('queue', (event) => {
    const data = parsePayload(event) || {};
    emit(stream.queueHandlers, data);
    emit(stream.eventHandlers, { type: 'queue', data });
  });

  // 任务状态（done / failed / retry）
  es.addEventListener('job', (event) => {
    const data = parsePayload(event) || {};
    emit(stream.jobHandlers, data);
    emit(stream.eventHandlers, { type: 'job', data });
  });

  // 兜底：未命名 message 及未来新增的事件类型都透传
  es.onmessage = (event) => {
    const data = parsePayload(event);
    emit(stream.eventHandlers, { type: 'message', data });
  };

  es.onerror = () => {
    // EventSource 自身会重连，但服务端 401 / 容器重启时它可能永久卡住，
    // 所以这里主动关掉、按自己的退避节奏重建。
    try {
      es.close();
    } catch {
      /* ignore */
    }
    if (stream.es === es) stream.es = null;
    scheduleReconnect();
  };
}

/** 关闭事件流（登出时调用） */
export function disconnectEvents() {
  stream.manualClose = true;
  if (stream.timer) {
    clearTimeout(stream.timer);
    stream.timer = null;
  }
  if (stream.es) {
    try {
      stream.es.close();
    } catch {
      /* ignore */
    }
    stream.es = null;
  }
  stream.retry = 0;
  setStreamState('closed');
}

/* ==================================================================== */
/* 对外 API                                                             */
/* ==================================================================== */

export const api = {
  /* ---------------- 通用请求 ---------------- */

  /**
   * GET
   * @param {string} path
   * @param {object} [params] 查询参数对象（可选）
   */
  get(path, params) {
    return request('GET', path, { params });
  },

  /**
   * POST
   * @param {string} path
   * @param {object|FormData} [body]
   * @param {object} [options] { params, headers, timeout }
   */
  post(path, body, options = {}) {
    return request('POST', path, { ...options, body });
  },

  /** PATCH */
  patch(path, body, options = {}) {
    return request('PATCH', path, { ...options, body });
  },

  /** PUT */
  put(path, body, options = {}) {
    return request('PUT', path, { ...options, body });
  },

  /** DELETE（后端用 DELETE 方法，路径风格 /api/skus/:id） */
  del(path, body, options = {}) {
    return request('DELETE', path, { ...options, body });
  },

  /**
   * 文件上传（XHR，支持进度）
   * @param {string} path
   * @param {FormData} formData
   * @param {(ratio:number, loaded:number, total:number) => void} [onProgress]
   *        ratio 为 0~1 的浮点数（不是 0-100）
   * @returns {Promise<any>} 后端返回的 JSON
   */
  upload(path, formData, onProgress) {
    return new Promise((resolve, reject) => {
      if (!(formData instanceof FormData)) {
        const err = new Error('upload 需要传入 FormData');
        err.status = 0;
        reject(err);
        return;
      }

      const xhr = new XMLHttpRequest();
      xhr.open('POST', path, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('accept', 'application/json');

      if (typeof onProgress === 'function') {
        xhr.upload.onprogress = (event) => {
          if (!event.lengthComputable) return;
          const total = event.total || 0;
          const loaded = event.loaded || 0;
          const ratio = total > 0 ? Math.min(1, loaded / total) : 0;
          try {
            onProgress(ratio, loaded, total);
          } catch (err) {
            console.error('[api] 上传进度回调异常', err);
          }
        };
      }

      xhr.onload = () => {
        const status = xhr.status;
        const text = xhr.responseText || '';
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }

        if (status === 401) fireUnauthorized();

        if (status >= 200 && status < 300) {
          if (typeof onProgress === 'function') {
            try {
              onProgress(1, 1, 1);
            } catch {
              /* ignore */
            }
          }
          if (data !== null) resolve(data);
          else resolve(text);
          return;
        }

        const err = new Error(
          (data && (data.error || data.message)) || text.trim().slice(0, 200) || `上传失败（HTTP ${status}）`,
        );
        err.status = status;
        err.data = data;
        reject(err);
      };

      xhr.onerror = () => {
        const err = new Error('上传失败：网络错误');
        err.status = 0;
        reject(err);
      };

      xhr.onabort = () => {
        const err = new Error('上传已取消');
        err.status = 0;
        err.aborted = true;
        reject(err);
      };

      xhr.ontimeout = () => {
        const err = new Error('上传超时，请检查网络后重试');
        err.status = 0;
        reject(err);
      };

      xhr.send(formData);
    });
  },

  /**
   * 下载二进制内容（导出 zip 等）
   * @param {string} path
   * @returns {Promise<Blob>}
   */
  async getBlob(path) {
    const res = await request('GET', path, { raw: true, timeout: 300000 });
    if (!res.ok) {
      if (res.status === 401) fireUnauthorized();
      let message = `下载失败（HTTP ${res.status}）`;
      try {
        const data = await res.json();
        if (data && data.error) message = data.error;
      } catch {
        /* ignore */
      }
      const err = new Error(message);
      err.status = res.status;
      throw err;
    }
    return res.blob();
  },

  /* ---------------- 登录 ---------------- */

  /** 登录 @returns {Promise<{user: object}>} */
  async login(username, password) {
    const out = await request('POST', '/api/auth/login', { body: { username, password } });
    resetUnauthorized();
    return out;
  },

  /** 退出登录 */
  logout() {
    disconnectEvents();
    return request('POST', '/api/auth/logout', { body: {} }).catch((err) => {
      // 已过期也算退出成功
      if (err.status === 401) return { ok: true };
      throw err;
    });
  },

  /** 当前登录用户 @returns {Promise<{user: object, settings: object}>} */
  me() {
    return request('GET', '/api/auth/me');
  },

  /** 修改密码 */
  changePassword(oldPassword, newPassword) {
    return request('POST', '/api/auth/password', { body: { oldPassword, newPassword } });
  },

  /* ---------------- SSE（实时事件） ---------------- */

  /** 建立 /api/events/stream 连接（幂等，重复调用不会重复连） */
  connectEvents() {
    stream.manualClose = false;
    resetUnauthorized();
    openStream();
  },

  /** 关闭连接 */
  disconnectEvents,

  /**
   * 订阅任务完成/失败事件
   * payload: { state:'done'|'failed'|'retry', id, lane, type, ms?, message?, attempts? }
   * @returns {() => void} 取消订阅
   */
  onJob(fn) {
    if (typeof fn !== 'function') return () => {};
    stream.jobHandlers.add(fn);
    return () => stream.jobHandlers.delete(fn);
  },

  /**
   * 订阅队列计数变化
   * payload: { llm:{queued,running}, image:{queued,running} }
   * @returns {() => void}
   */
  onQueue(fn) {
    if (typeof fn !== 'function') return () => {};
    stream.queueHandlers.add(fn);
    return () => stream.queueHandlers.delete(fn);
  },

  /**
   * 订阅所有事件（含 hello / queue / job）
   * payload: { type, data }
   * @returns {() => void}
   */
  onEvent(fn) {
    if (typeof fn !== 'function') return () => {};
    stream.eventHandlers.add(fn);
    return () => stream.eventHandlers.delete(fn);
  },
};

/* ---------------- 顺手的小工具（页面里常用） ---------------- */

/**
 * 触发浏览器下载一个 Blob
 * @param {Blob} blob
 * @param {string} filename
 */
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 给浏览器一点时间发起下载再回收
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * 从响应头里解析建议文件名（download 时用），拿不到就用兜底
 * @param {Response} res
 * @param {string} fallback
 */
export function filenameFromResponse(res, fallback = 'export.zip') {
  const cd = res.headers.get('content-disposition') || '';
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
  if (!m) return fallback;
  try {
    return decodeURIComponent(m[1].trim());
  } catch {
    return m[1].trim();
  }
}

export default api;
