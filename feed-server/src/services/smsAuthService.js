const crypto = require('crypto');
const {
  normalizeChinaMobile,
  maskChinaMobile,
  getMobileMiddleDigits,
  normalizePhoneCompletion,
  isValidPhoneCompletion,
} = require('../utils/phone');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

const SMS_AUTH_DEFAULTS = Object.freeze({
  codeTtlMinutes: 5,
  challengeTtlMs: 10 * MINUTE_MS,
  sendIntervalMs: MINUTE_MS,
  maxCodeAttempts: 5,
  abuseWindowMs: HOUR_MS,
  abuseFailureLimit: 10,
  abusePauseMs: 2 * HOUR_MS,
  codeLength: 4,
});

const SMS_AUTH_REQUIRED_CODE = 20201;
const SMS_CODE_CLEANUP_INTERVAL_MS = 10 * MINUTE_MS;

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return (
    leftBuffer.length === rightBuffer.length &&
    crypto.timingSafeEqual(leftBuffer, rightBuffer)
  );
}

class SmsAuthError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'SmsAuthError';
    this.statusCode = options.statusCode || 400;
    this.reason = options.reason || 'SMS_AUTH_ERROR';
    this.data = options.data || {};
    this.retryAfterSeconds = Number.isInteger(options.retryAfterSeconds)
      ? options.retryAfterSeconds
      : 0;
  }
}

/**
 * 登录短信验证码状态机。
 *
 * 验证码、失败次数与短时待认证凭据都保存在单进程内存中；服务重启后
 * 未完成的登录全部失效。阿里云只负责发短信，生成、比对和销毁都在这里。
 */
class SmsAuthService {
  constructor(options = {}) {
    this.enabled = options.enabled === true;
    this.codeTtlMinutes =
      options.codeTtlMinutes === undefined
        ? SMS_AUTH_DEFAULTS.codeTtlMinutes
        : options.codeTtlMinutes;

    if (!Number.isInteger(this.codeTtlMinutes) || this.codeTtlMinutes <= 0) {
      throw new Error('SMS code TTL must be a positive integer number of minutes');
    }

    this.codeTtlMs = this.codeTtlMinutes * MINUTE_MS;
    this.challengeTtlMs =
      options.challengeTtlMs || SMS_AUTH_DEFAULTS.challengeTtlMs;
    this.sendIntervalMs =
      options.sendIntervalMs || SMS_AUTH_DEFAULTS.sendIntervalMs;
    this.maxCodeAttempts =
      options.maxCodeAttempts || SMS_AUTH_DEFAULTS.maxCodeAttempts;
    this.abuseWindowMs =
      options.abuseWindowMs || SMS_AUTH_DEFAULTS.abuseWindowMs;
    this.abuseFailureLimit =
      options.abuseFailureLimit || SMS_AUTH_DEFAULTS.abuseFailureLimit;
    this.abusePauseMs =
      options.abusePauseMs || SMS_AUTH_DEFAULTS.abusePauseMs;

    this.now =
      typeof options.now === 'function' ? options.now : () => Date.now();
    this.randomInt =
      typeof options.randomInt === 'function'
        ? options.randomInt
        : (min, max) => crypto.randomInt(min, max);
    this.sender = options.sender || null;
    this.logger = options.logger === undefined ? console : options.logger;
    this.digestKey = crypto.randomBytes(32);

    if (this.enabled && (!this.sender || typeof this.sender.send !== 'function')) {
      throw new Error('enabled SmsAuthService requires a sender');
    }

    this.challenges = new Map();
    this.activeChallengeByUserId = new Map();
    this.lastSendByUserId = new Map();
    this.lastSendByPhone = new Map();
    this.abuseByUserId = new Map();

    const cleanupIntervalMs =
      options.cleanupIntervalMs === undefined
        ? SMS_CODE_CLEANUP_INTERVAL_MS
        : options.cleanupIntervalMs;
    this.cleanupTimer = null;
    if (Number.isFinite(cleanupIntervalMs) && cleanupIntervalMs > 0) {
      this.cleanupTimer = setInterval(() => this.prune(), cleanupIntervalMs);
      if (typeof this.cleanupTimer.unref === 'function') {
        this.cleanupTimer.unref();
      }
    }
  }

  assertEnabled() {
    if (!this.enabled) {
      throw new SmsAuthError('短信验证码认证未启用', {
        statusCode: 409,
        reason: 'SMS_AUTH_DISABLED',
      });
    }
  }

  digestCode(code) {
    return crypto
      .createHmac('sha256', this.digestKey)
      .update(String(code))
      .digest();
  }

  generateCode() {
    const value = this.randomInt(0, 10000);
    if (!Number.isInteger(value) || value < 0 || value > 9999) {
      throw new Error('verification code generator returned an invalid value');
    }
    return String(value).padStart(SMS_AUTH_DEFAULTS.codeLength, '0');
  }

  getPauseError(entry, now) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((entry.pausedUntil - now) / 1000)
    );
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    return new SmsAuthError(
      `短信登录尝试次数过多，已暂停短信认证，请在约 ${minutes} 分钟后重试`,
      {
        statusCode: 429,
        reason: 'SMS_AUTH_PAUSED',
        data: { pauseReason: entry.pauseReason },
        retryAfterSeconds,
      }
    );
  }

  assertNotPaused(userId, now) {
    const entry = this.abuseByUserId.get(userId);
    if (entry && entry.pausedUntil > now) {
      throw this.getPauseError(entry, now);
    }
  }

  recordAbuseFailure(userId, kind, now) {
    const entry = this.abuseByUserId.get(userId) || {
      codeFailures: [],
      completionFailures: [],
      pausedUntil: 0,
      pauseReason: '',
    };
    const cutoff = now - this.abuseWindowMs;
    entry.codeFailures = entry.codeFailures.filter((value) => value > cutoff);
    entry.completionFailures = entry.completionFailures.filter(
      (value) => value > cutoff
    );

    const key = kind === 'code' ? 'codeFailures' : 'completionFailures';
    entry[key].push(now);

    if (entry[key].length >= this.abuseFailureLimit) {
      entry.pausedUntil = Math.max(entry.pausedUntil, now + this.abusePauseMs);
      entry.pauseReason =
        kind === 'code'
          ? 'SMS_CODE_VERIFY_FAILURES'
          : 'SMS_PHONE_COMPLETION_FAILURES';
      // 暂停时间远长于滑动窗口，清掉旧计数；暂停结束后从零重新统计。
      entry.codeFailures = [];
      entry.completionFailures = [];
      this.abuseByUserId.set(userId, entry);
      return entry;
    }

    this.abuseByUserId.set(userId, entry);
    return null;
  }

  getSendRetryAfterSeconds(userId, phone, now) {
    const lastSentAt = Math.max(
      this.lastSendByUserId.get(userId) || 0,
      this.lastSendByPhone.get(phone) || 0
    );
    const remainingMs = lastSentAt + this.sendIntervalMs - now;
    return remainingMs > 0 ? Math.max(1, Math.ceil(remainingMs / 1000)) : 0;
  }

  getRateLimitError(retryAfterSeconds) {
    return new SmsAuthError(
      `短信发送过于频繁，请在 ${retryAfterSeconds} 秒后重试`,
      {
        statusCode: 429,
        reason: 'SMS_SEND_RATE_LIMITED',
        data: { retryAfterSeconds },
        retryAfterSeconds,
      }
    );
  }

  invalidateChallenge(challengeId) {
    const challenge = this.challenges.get(challengeId);
    if (!challenge) {
      return;
    }

    this.challenges.delete(challengeId);
    if (this.activeChallengeByUserId.get(challenge.userId) === challengeId) {
      this.activeChallengeByUserId.delete(challenge.userId);
    }
  }

  invalidateUserChallenges(userId) {
    const challengeId = this.activeChallengeByUserId.get(userId);
    if (challengeId) {
      this.invalidateChallenge(challengeId);
    }
  }

  getChallengeOrThrow(challengeId, now) {
    const challenge =
      typeof challengeId === 'string' ? this.challenges.get(challengeId) : null;
    if (!challenge) {
      throw new SmsAuthError('本次认证已失效，请重新输入用户名和密码', {
        statusCode: 409,
        reason: 'SMS_CHALLENGE_INVALID',
        data: { restartRequired: true },
      });
    }

    if (challenge.expiresAt <= now) {
      const codeWasIssued = Boolean(challenge.codeDigest);
      this.invalidateChallenge(challenge.id);
      throw new SmsAuthError(
        codeWasIssued ? '验证码已过期，请重新登录' : '本次认证已过期，请重新登录',
        {
          statusCode: 401,
          reason: codeWasIssued ? 'SMS_CODE_EXPIRED' : 'SMS_CHALLENGE_INVALID',
          data: { restartRequired: true, remainingAttempts: 0 },
        }
      );
    }

    return challenge;
  }

  /**
   * 密码验证成功后调用。新流程会作废该账号之前的待认证流程，但不会清除
   * 发送间隔；重新登录不能绕过“每 60 秒最多调用一次发送接口”的限制。
   */
  createChallenge(user) {
    this.assertEnabled();
    const now = this.now();
    this.prune(now);
    if (!user || typeof user.id !== 'string' || !user.id) {
      throw new Error('createChallenge requires a user');
    }

    this.assertNotPaused(user.id, now);

    const phone = normalizeChinaMobile(user.phone);
    if (!phone) {
      throw new SmsAuthError(
        '该账号未配置有效的短信认证手机号，请联系管理员',
        {
          statusCode: 409,
          reason: 'SMS_PHONE_NOT_CONFIGURED',
        }
      );
    }

    const previousChallengeId = this.activeChallengeByUserId.get(user.id);
    if (previousChallengeId) {
      this.invalidateChallenge(previousChallengeId);
    }

    const challengeId = crypto.randomBytes(32).toString('base64url');
    const challenge = {
      id: challengeId,
      userId: user.id,
      phone,
      maskedPhone: maskChinaMobile(phone),
      createdAt: now,
      // 发码前必须在短时间内补全手机号；开始发码后重置为验证码到期时间。
      expiresAt: now + this.challengeTtlMs,
      codeDigest: null,
      codeExpiresAt: 0,
      failedCodeAttempts: 0,
      sendAttemptId: null,
      sending: false,
    };

    this.challenges.set(challengeId, challenge);
    this.activeChallengeByUserId.set(user.id, challengeId);

    return {
      twoFactorRequired: true,
      challengeId,
      maskedPhone: challenge.maskedPhone,
    };
  }

  logSendFailure(error, attemptId) {
    if (!this.logger || typeof this.logger.error !== 'function') {
      return;
    }

    this.logger.error('SMS verification send failed', {
      outId: attemptId,
      ambiguous: Boolean(error && error.ambiguous === true),
      providerCode: (error && error.providerCode) || '',
      requestId: (error && error.requestId) || '',
      statusCode: error && error.statusCode,
    });
  }

  /**
   * 核对补全手机号并发送验证码。调用阿里云前同步占用账号与手机号的
   * 发送额度，因此即使调用失败/超时，下一次调用也必须等到 60 秒以后。
   */
  async sendCode(options = {}) {
    this.assertEnabled();
    const { challengeId, phoneCompletion } = options;
    const now = this.now();
    const challenge = this.getChallengeOrThrow(challengeId, now);
    this.prune(now);
    this.assertNotPaused(challenge.userId, now);

    const completion = normalizePhoneCompletion(phoneCompletion);
    if (!isValidPhoneCompletion(completion)) {
      throw new SmsAuthError('请输入脱敏手机号中缺少的 6 位数字', {
        statusCode: 400,
        reason: 'SMS_PHONE_COMPLETION_INVALID',
      });
    }

    if (!safeEqual(completion, getMobileMiddleDigits(challenge.phone))) {
      const paused = this.recordAbuseFailure(
        challenge.userId,
        'completion',
        now
      );
      if (paused) {
        this.invalidateUserChallenges(challenge.userId);
        throw this.getPauseError(paused, now);
      }

      throw new SmsAuthError('手机号补全信息不正确', {
        statusCode: 400,
        reason: 'SMS_PHONE_MISMATCH',
      });
    }

    const retryAfterSeconds = this.getSendRetryAfterSeconds(
      challenge.userId,
      challenge.phone,
      now
    );
    if (retryAfterSeconds > 0) {
      throw this.getRateLimitError(retryAfterSeconds);
    }

    const code = this.generateCode();
    const attemptId = crypto.randomBytes(16).toString('hex');

    // 从这里开始到调用阿里云之前全部是同步操作。先占额度、作废旧码并安装
    // 新码，保证并发请求只有一个能调用供应商。
    this.lastSendByUserId.set(challenge.userId, now);
    this.lastSendByPhone.set(challenge.phone, now);
    challenge.codeDigest = this.digestCode(code);
    challenge.codeExpiresAt = now + this.codeTtlMs;
    challenge.failedCodeAttempts = 0;
    challenge.sendAttemptId = attemptId;
    challenge.sending = true;
    challenge.expiresAt = challenge.codeExpiresAt;

    let delivery;
    try {
      delivery = await this.sender.send({
        phoneNumber: challenge.phone,
        code,
        ttlMinutes: this.codeTtlMinutes,
        outId: attemptId,
      });
    } catch (error) {
      const failedAt = this.now();
      if (
        this.challenges.get(challengeId) !== challenge ||
        challenge.sendAttemptId !== attemptId
      ) {
        throw new SmsAuthError('本次认证已失效，请重新登录', {
          statusCode: 409,
          reason: 'SMS_CHALLENGE_INVALID',
          data: { restartRequired: true },
        });
      }

      challenge.sending = false;
      this.logSendFailure(error, attemptId);

      if (error && error.ambiguous === true) {
        // 可能已经送达：不能立即重发，也不能把可能已到达用户的验证码销毁。
        return {
          maskedPhone: challenge.maskedPhone,
          expiresInSeconds: Math.max(
            0,
            Math.ceil((challenge.codeExpiresAt - failedAt) / 1000)
          ),
          retryAfterSeconds: this.getSendRetryAfterSeconds(
            challenge.userId,
            challenge.phone,
            failedAt
          ),
          deliveryUnknown: true,
        };
      }

      // 供应商明确拒绝，销毁本次验证码；60 秒发送额度仍保持已占用。
      challenge.codeDigest = null;
      challenge.codeExpiresAt = 0;
      challenge.failedCodeAttempts = 0;
      const retryAfterSeconds = this.getSendRetryAfterSeconds(
        challenge.userId,
        challenge.phone,
        failedAt
      );
      throw new SmsAuthError('短信发送失败，请稍后重试', {
        statusCode: 502,
        reason: 'SMS_SEND_FAILED',
        data: { retryAfterSeconds },
        retryAfterSeconds,
      });
    }

    const finishedAt = this.now();
    if (
      this.challenges.get(challengeId) !== challenge ||
      challenge.sendAttemptId !== attemptId
    ) {
      throw new SmsAuthError('本次认证已失效，请重新登录', {
        statusCode: 409,
        reason: 'SMS_CHALLENGE_INVALID',
        data: { restartRequired: true },
      });
    }

    challenge.sending = false;
    // 解析消息仅用于确认调用成功；验证码只使用本地生成的 code。
    void delivery;

    return {
      maskedPhone: challenge.maskedPhone,
      expiresInSeconds: Math.max(
        0,
        Math.ceil((challenge.codeExpiresAt - finishedAt) / 1000)
      ),
      retryAfterSeconds: this.getSendRetryAfterSeconds(
        challenge.userId,
        challenge.phone,
        finishedAt
      ),
      deliveryUnknown: false,
    };
  }

  verifyCode(options = {}) {
    this.assertEnabled();
    const { challengeId, code } = options;
    const now = this.now();
    const challenge = this.getChallengeOrThrow(challengeId, now);
    this.prune(now);
    this.assertNotPaused(challenge.userId, now);

    if (!challenge.codeDigest) {
      // 还没发码或供应商已明确拒绝时，不销毁仍可等待重发的待认证流程。
      throw new SmsAuthError('验证码尚未发送，请先获取验证码', {
        statusCode: 401,
        reason: 'SMS_CODE_UNAVAILABLE',
        data: { remainingAttempts: 0 },
      });
    }

    if (challenge.codeExpiresAt <= now) {
      this.invalidateChallenge(challenge.id);
      throw new SmsAuthError('验证码已过期或尚未发送，请重新获取', {
        statusCode: 401,
        reason: 'SMS_CODE_EXPIRED',
        data: { restartRequired: true, remainingAttempts: 0 },
      });
    }

    const normalizedCode = typeof code === 'string' ? code.trim() : '';
    if (!/^\d{4}$/.test(normalizedCode)) {
      throw new SmsAuthError('请输入 4 位数字验证码', {
        statusCode: 400,
        reason: 'SMS_CODE_FORMAT_INVALID',
      });
    }

    if (safeEqual(this.digestCode(normalizedCode), challenge.codeDigest)) {
      const userId = challenge.userId;
      this.invalidateChallenge(challenge.id);
      return { userId };
    }

    challenge.failedCodeAttempts += 1;
    const remainingAttempts = Math.max(
      0,
      this.maxCodeAttempts - challenge.failedCodeAttempts
    );
    const paused = this.recordAbuseFailure(challenge.userId, 'code', now);

    if (paused) {
      this.invalidateUserChallenges(challenge.userId);
      const error = this.getPauseError(paused, now);
      error.data.remainingAttempts = 0;
      error.data.restartRequired = true;
      throw error;
    }

    if (remainingAttempts === 0) {
      this.invalidateUserChallenges(challenge.userId);
      throw new SmsAuthError(
        '验证码错误次数过多，本次验证码已失效，请重新登录',
        {
          statusCode: 401,
          reason: 'SMS_CODE_DESTROYED',
          data: { remainingAttempts: 0, restartRequired: true },
        }
      );
    }

    throw new SmsAuthError('验证码错误', {
      statusCode: 401,
      reason: 'SMS_CODE_INVALID',
      data: { remainingAttempts },
    });
  }

  prune(now = this.now()) {
    for (const [challengeId, challenge] of this.challenges) {
      if (challenge.expiresAt <= now) {
        this.invalidateChallenge(challengeId);
      }
    }

    for (const [userId, sentAt] of this.lastSendByUserId) {
      if (sentAt + this.sendIntervalMs <= now) {
        this.lastSendByUserId.delete(userId);
      }
    }
    for (const [phone, sentAt] of this.lastSendByPhone) {
      if (sentAt + this.sendIntervalMs <= now) {
        this.lastSendByPhone.delete(phone);
      }
    }

    const cutoff = now - this.abuseWindowMs;
    for (const [userId, entry] of this.abuseByUserId) {
      entry.codeFailures = entry.codeFailures.filter((value) => value > cutoff);
      entry.completionFailures = entry.completionFailures.filter(
        (value) => value > cutoff
      );

      if (entry.pausedUntil && entry.pausedUntil <= now) {
        entry.pausedUntil = 0;
        entry.pauseReason = '';
      }

      if (
        entry.pausedUntil === 0 &&
        entry.codeFailures.length === 0 &&
        entry.completionFailures.length === 0
      ) {
        this.abuseByUserId.delete(userId);
      }
    }
  }

  stop() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }
}

module.exports = {
  SmsAuthService,
  SmsAuthError,
  SMS_AUTH_DEFAULTS,
  SMS_AUTH_REQUIRED_CODE,
};
