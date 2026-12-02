const fs = require('fs');
const net = require('net');
const path = require('path');
const { formatDateTime } = require('../utils/dateTime');

const HOUR_MS = 60 * 60 * 1000;

// 需求默认值：单 IP 1 小时内 5 次失败封禁 2 小时；
// 所有 IP 1 小时内累计 20 次失败暂停所有登录 2 小时。
// 部署时可通过 LOGIN_GUARD_* 环境变量覆盖（见 src/config/appConfig.js）。
const LOGIN_GUARD_DEFAULTS = Object.freeze({
  ipFailureLimit: 5,
  ipFailureWindowMs: HOUR_MS,
  ipBlockMs: 2 * HOUR_MS,
  globalFailureLimit: 20,
  globalFailureWindowMs: HOUR_MS,
  globalBlockMs: 2 * HOUR_MS,
});

const LOGIN_GUARD_FILE_NAME = 'login-guard.json';
const LOGIN_GUARD_FILE_VERSION = 1;

function readPositiveInteger(value, defaultValue) {
  return Number.isInteger(value) && value > 0 ? value : defaultValue;
}

/**
 * 把 req.ip 归一化为可用于计数的键。Express 在双栈监听时可能返回
 * IPv4-mapped IPv6 地址；无法识别的地址统一归入 unknown，避免把
 * 任意字符串写进状态文件。
 */
function sanitizeIp(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) {
    return '';
  }

  const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return net.isIP(ip) ? ip : '';
}

function normalizeIp(value) {
  return sanitizeIp(value) || 'unknown';
}

class LoginGuardError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'LoginGuardError';
    this.statusCode = 429;
    this.code = 'LOGIN_BLOCKED';
    this.scope = options.scope === 'global' ? 'global' : 'ip';
    this.retryAfterSeconds = Number.isInteger(options.retryAfterSeconds)
      ? options.retryAfterSeconds
      : 0;
    this.blockedUntil = Number.isFinite(options.blockedUntil)
      ? options.blockedUntil
      : 0;
  }
}

class LoginGuardService {
  constructor(options = {}) {
    const { dataDir } = options;
    if (!dataDir) {
      throw new Error('LoginGuardService requires a dataDir');
    }

    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, LOGIN_GUARD_FILE_NAME);
    this.disabled = options.disabled === true;

    this.ipFailureLimit = readPositiveInteger(
      options.ipFailureLimit,
      LOGIN_GUARD_DEFAULTS.ipFailureLimit
    );
    this.ipFailureWindowMs = readPositiveInteger(
      options.ipFailureWindowMs,
      LOGIN_GUARD_DEFAULTS.ipFailureWindowMs
    );
    this.ipBlockMs = readPositiveInteger(
      options.ipBlockMs,
      LOGIN_GUARD_DEFAULTS.ipBlockMs
    );
    this.globalFailureLimit = readPositiveInteger(
      options.globalFailureLimit,
      LOGIN_GUARD_DEFAULTS.globalFailureLimit
    );
    this.globalFailureWindowMs = readPositiveInteger(
      options.globalFailureWindowMs,
      LOGIN_GUARD_DEFAULTS.globalFailureWindowMs
    );
    this.globalBlockMs = readPositiveInteger(
      options.globalBlockMs,
      LOGIN_GUARD_DEFAULTS.globalBlockMs
    );

    this.now =
      typeof options.now === 'function' ? options.now : () => Date.now();

    // ipFailures: ip -> 失败时间戳（毫秒）
    // ipBans: ip -> 解封时间戳（毫秒）
    this.ipFailures = new Map();
    this.ipBans = new Map();
    this.globalFailures = [];
    this.globalBlockedUntil = 0;

    if (this.disabled) {
      return;
    }

    this.load();
    if (this.prune(this.now())) {
      this.persist();
    }
  }

  ensureDataFile() {
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  load() {
    this.ensureDataFile();

    if (!fs.existsSync(this.filePath)) {
      this.persist();
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      // 与其它数据服务保持一致：文件损坏时从空状态启动，不覆盖原文件，
      // 待下一次状态变化时再写入。
      // eslint-disable-next-line no-console
      console.error('load login guard error:', error.message);
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      // eslint-disable-next-line no-console
      console.error(
        'load login guard error: login-guard.json must contain an object'
      );
      return;
    }

    this.applyLoadedState(parsed);
  }

  applyLoadedState(parsed) {
    if (Array.isArray(parsed.ipFailures)) {
      for (const entry of parsed.ipFailures) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }

        const ip = sanitizeIp(entry.ip);
        if (!ip || !Array.isArray(entry.failures)) {
          continue;
        }

        const timestamps = entry.failures
          .filter((value) => Number.isFinite(value) && value > 0)
          .map((value) => Math.trunc(value));
        if (timestamps.length === 0) {
          continue;
        }

        const existing = this.ipFailures.get(ip) || [];
        this.ipFailures.set(ip, existing.concat(timestamps));
      }
    }

    if (Array.isArray(parsed.ipBans)) {
      for (const entry of parsed.ipBans) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }

        const ip = sanitizeIp(entry.ip);
        const blockedUntil = Number(entry.blockedUntil);
        if (!ip || !Number.isFinite(blockedUntil) || blockedUntil <= 0) {
          continue;
        }

        this.ipBans.set(
          ip,
          Math.max(this.ipBans.get(ip) || 0, Math.trunc(blockedUntil))
        );
      }
    }

    if (Array.isArray(parsed.globalFailures)) {
      this.globalFailures = parsed.globalFailures
        .filter((value) => Number.isFinite(value) && value > 0)
        .map((value) => Math.trunc(value));
    }

    const globalBlockedUntil = Number(parsed.globalBlockedUntil);
    if (Number.isFinite(globalBlockedUntil) && globalBlockedUntil > 0) {
      this.globalBlockedUntil = Math.trunc(globalBlockedUntil);
    }
  }

  /**
   * 清理超出统计窗口的失败记录和已到期的封禁，返回状态是否发生变化。
   * 由每个入口惰性调用，避免额外的定时器。
   */
  prune(now) {
    let changed = false;
    const ipCutoff = now - this.ipFailureWindowMs;

    for (const [ip, timestamps] of this.ipFailures) {
      const kept = timestamps.filter((value) => value > ipCutoff);
      if (kept.length === timestamps.length) {
        continue;
      }

      changed = true;
      if (kept.length > 0) {
        this.ipFailures.set(ip, kept);
      } else {
        this.ipFailures.delete(ip);
      }
    }

    for (const [ip, blockedUntil] of this.ipBans) {
      if (blockedUntil <= now) {
        this.ipBans.delete(ip);
        changed = true;
      }
    }

    const globalCutoff = now - this.globalFailureWindowMs;
    const keptGlobal = this.globalFailures.filter(
      (value) => value > globalCutoff
    );
    if (keptGlobal.length !== this.globalFailures.length) {
      this.globalFailures = keptGlobal;
      changed = true;
    }

    if (this.globalBlockedUntil > 0 && this.globalBlockedUntil <= now) {
      this.globalBlockedUntil = 0;
      changed = true;
    }

    return changed;
  }

  /**
   * 登录前调用。全局封禁或该 IP 被封禁时抛出 LoginGuardError（429）。
   */
  assertAllowed(ip) {
    if (this.disabled) {
      return;
    }

    const now = this.now();
    if (this.prune(now)) {
      this.persist();
    }

    if (this.globalBlockedUntil > now) {
      throw this.createBlockedError('global', this.globalBlockedUntil, now);
    }

    const blockedUntil = this.ipBans.get(normalizeIp(ip)) || 0;
    if (blockedUntil > now) {
      throw this.createBlockedError('ip', blockedUntil, now);
    }
  }

  /**
   * 记录一次“用户名或密码错误”。达到阈值时写入封禁并返回对应的
   * LoginGuardError，调用方可直接抛出；未封禁时返回 null。
   */
  recordFailure(ip) {
    if (this.disabled) {
      return null;
    }

    const now = this.now();
    this.prune(now);

    const key = normalizeIp(ip);
    const failures = (this.ipFailures.get(key) || []).filter(
      (value) => value > now - this.ipFailureWindowMs
    );
    failures.push(now);
    this.ipFailures.set(key, failures);

    this.globalFailures.push(now);
    this.globalFailures = this.globalFailures.filter(
      (value) => value > now - this.globalFailureWindowMs
    );

    let scope = '';
    let blockedUntil = 0;

    if (failures.length >= this.ipFailureLimit) {
      // 封禁期间该 IP 的请求会被直接拒绝，不再累计；清空失败记录，
      // 解封后从零开始。
      this.ipFailures.delete(key);
      blockedUntil = now + this.ipBlockMs;
      this.ipBans.set(key, blockedUntil);
      scope = 'ip';
    }

    if (this.globalFailures.length >= this.globalFailureLimit) {
      this.globalFailures = [];
      blockedUntil = now + this.globalBlockMs;
      this.globalBlockedUntil = blockedUntil;
      scope = 'global';
    }

    this.persist();

    if (!scope) {
      return null;
    }

    // eslint-disable-next-line no-console
    console.warn(
      `login guard: ${scope === 'global' ? 'all ips' : key} blocked until ${formatDateTime(new Date(blockedUntil))}`
    );

    return this.createBlockedError(scope, blockedUntil, now);
  }

  /**
   * 登录成功后清除该 IP 的失败记录（全局累计失败数不受影响）。
   */
  recordSuccess(ip) {
    if (this.disabled) {
      return;
    }

    if (this.ipFailures.delete(normalizeIp(ip))) {
      this.persist();
    }
  }

  createBlockedError(scope, blockedUntil, now) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((blockedUntil - now) / 1000)
    );
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    const message =
      scope === 'global'
        ? `累计登录失败次数过多，已暂停所有登录，请在约 ${minutes} 分钟后重试`
        : `该 IP 登录失败次数过多，已被禁止登录，请在约 ${minutes} 分钟后重试`;

    return new LoginGuardError(message, {
      scope,
      retryAfterSeconds,
      blockedUntil,
    });
  }

  /**
   * 原子写入状态文件（先写临时文件再重命名）。持久化失败不阻断登录，
   * 仅记录错误；内存中的封禁仍然生效。
   */
  persist() {
    if (this.disabled) {
      return;
    }

    const payload = {
      version: LOGIN_GUARD_FILE_VERSION,
      savedAt: formatDateTime(new Date(this.now())),
      ipFailures: [...this.ipFailures].map(([ip, failures]) => ({
        ip,
        failures: [...failures],
      })),
      ipBans: [...this.ipBans].map(([ip, blockedUntil]) => ({
        ip,
        blockedUntil,
      })),
      globalFailures: [...this.globalFailures],
      globalBlockedUntil: this.globalBlockedUntil,
    };

    try {
      this.ensureDataFile();
      const tempPath = `${this.filePath}.tmp`;
      fs.writeFileSync(
        tempPath,
        `${JSON.stringify(payload, null, 2)}\n`,
        'utf8'
      );
      fs.renameSync(tempPath, this.filePath);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('persist login guard error:', error.message);
    }
  }
}

module.exports = {
  LoginGuardService,
  LoginGuardError,
  LOGIN_GUARD_DEFAULTS,
  LOGIN_GUARD_FILE_NAME,
};
