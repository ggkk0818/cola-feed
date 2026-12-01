const path = require('path');

// 经反向代理或隧道（Caddy、Nginx、frp 等）访问时，客户端真实 IP 由
// X-Forwarded-For 携带。只有信任代理地址后，Express 的 req.ip 才会采用它。
// 取值语法与 Express `trust proxy` 一致，另外支持 "false" 关闭：
//   "loopback"                 只信任回环（默认，适用于 frpc 与容器同机）
//   "loopback, 172.16.0.0/12"  额外信任 Docker bridge 网关
//   "1"                        信任 1 跳（代理地址不固定但跳数固定时使用）
//   "false"                    关闭，req.ip 取 TCP 对端地址
// 不要使用 true：它会信任任意对端，使 X-Forwarded-For 可被客户端伪造。
const DEFAULT_TRUST_PROXY = 'loopback';

function parseNumber(value, defaultValue) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

function parseTrustProxy(value, defaultValue = DEFAULT_TRUST_PROXY) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) {
    return defaultValue;
  }

  const lower = raw.toLowerCase();
  if (lower === 'false') {
    return false;
  }

  if (lower === 'true') {
    throw new Error(
      'TRUST_PROXY=true 会信任任意对端，X-Forwarded-For 可被客户端伪造；' +
        '请改用 CIDR 列表，例如 "loopback" 或 "loopback, 172.16.0.0/12"。'
    );
  }

  // Express 只把数字类型当作"跳数"，因此数字字符串需要转成 number。
  if (/^\d+$/.test(raw)) {
    return Number(raw);
  }

  return raw;
}

function loadConfig() {
  return {
    port: parseNumber(process.env.PORT, 3000),
    udpPort: parseNumber(process.env.UDP_PORT, 6113),
    dataDir: process.env.DATA_DIR
      ? path.resolve(process.env.DATA_DIR)
      : path.join(__dirname, '../../data'),
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    weather: {
      apiBaseUrl:
        process.env.WEATHER_API_BASE_URL || '',
      weatherApiKey: process.env.WEATHER_API_KEY || '',
      locationId: process.env.WEATHER_LOCATION_ID || process.env.WEATHER_LOCATION || '',
      refreshIntervalMs: parseNumber(process.env.WEATHER_REFRESH_INTERVAL_MS, 60 * 60 * 1000),
      requestTimeoutMs: parseNumber(process.env.WEATHER_REQUEST_TIMEOUT_MS, 5000),
    },
  };
}

module.exports = {
  loadConfig,
  parseTrustProxy,
  DEFAULT_TRUST_PROXY,
};