const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SmsAuthService,
  SMS_AUTH_DEFAULTS,
} = require('../src/services/smsAuthService');

const PHONE = '18612345659';
const COMPLETION = '123456';
const USER = { id: 'user-1', phone: PHONE };

function createHarness(options = {}) {
  let now = Date.UTC(2026, 0, 1, 0, 0, 0);
  const codes = options.codes || [427];
  let codeIndex = 0;
  const calls = [];
  const errors = [];
  const defaultSender = {
    async send(payload) {
      calls.push(payload);
      return { requestId: 'request-id' };
    },
  };

  const service = new SmsAuthService({
    enabled: true,
    sender: options.sender || defaultSender,
    now: () => now,
    randomInt: () => {
      const value = codes[Math.min(codeIndex, codes.length - 1)];
      codeIndex += 1;
      return value;
    },
    logger: options.captureLogs
      ? {
          error(...args) {
            errors.push(args);
          },
        }
      : null,
    cleanupIntervalMs: 0,
    ...options.serviceOptions,
  });

  return {
    service,
    calls,
    errors,
    get codeIndex() {
      return codeIndex;
    },
    advance(milliseconds) {
      now += milliseconds;
    },
    now() {
      return now;
    },
  };
}

async function issueCode(harness, challenge = harness.service.createChallenge(USER)) {
  await harness.service.sendCode({
    challengeId: challenge.challengeId,
    phoneCompletion: COMPLETION,
  });
  return challenge;
}

function hasReason(reason, extra) {
  return (error) => {
    assert.equal(error.name, 'SmsAuthError');
    assert.equal(error.reason, reason);
    if (extra) {
      extra(error);
    }
    return true;
  };
}

test('generates a zero-padded four-digit code, sends to the stored phone and consumes it once', async () => {
  const harness = createHarness({ codes: [7] });
  const challenge = harness.service.createChallenge(USER);

  assert.equal(challenge.twoFactorRequired, true);
  assert.equal(challenge.maskedPhone, '186******59');
  assert.match(challenge.challengeId, /^[A-Za-z0-9_-]{40,}$/);

  const sent = await harness.service.sendCode({
    challengeId: challenge.challengeId,
    phoneCompletion: COMPLETION,
  });

  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].phoneNumber, PHONE);
  assert.equal(harness.calls[0].code, '0007');
  assert.equal(harness.calls[0].ttlMinutes, 5);
  assert.match(harness.calls[0].outId, /^[0-9a-f]{32}$/);
  assert.equal(sent.maskedPhone, '186******59');
  assert.equal(sent.expiresInSeconds, 300);
  assert.equal(sent.retryAfterSeconds, 60);
  assert.equal(sent.deliveryUnknown, false);
  assert.equal(JSON.stringify(sent).includes('0007'), false);
  assert.equal(JSON.stringify(sent).includes(PHONE), false);

  harness.advance(299999);
  assert.deepEqual(
    harness.service.verifyCode({ challengeId: challenge.challengeId, code: '0007' }),
    { userId: USER.id }
  );

  assert.throws(
    () =>
      harness.service.verifyCode({
        challengeId: challenge.challengeId,
        code: '0007',
      }),
    hasReason('SMS_CHALLENGE_INVALID')
  );
});

test('expires the code five minutes after the send attempt starts', async () => {
  const harness = createHarness();
  const challenge = await issueCode(harness);

  harness.advance(5 * 60 * 1000);
  assert.throws(
    () =>
      harness.service.verifyCode({
        challengeId: challenge.challengeId,
        code: '0427',
      }),
    hasReason('SMS_CODE_EXPIRED', (error) => {
      assert.equal(error.statusCode, 401);
      assert.equal(error.data.restartRequired, true);
    })
  );
});

test('honours the configured validity period in minutes', async () => {
  const harness = createHarness({ serviceOptions: { codeTtlMinutes: 7 } });
  const challenge = harness.service.createChallenge(USER);
  const sent = await harness.service.sendCode({
    challengeId: challenge.challengeId,
    phoneCompletion: COMPLETION,
  });

  assert.equal(harness.calls[0].ttlMinutes, 7);
  assert.equal(sent.expiresInSeconds, 420);
  harness.advance(419999);
  assert.deepEqual(
    harness.service.verifyCode({ challengeId: challenge.challengeId, code: '0427' }),
    { userId: USER.id }
  );
});

test('allows only one Alibaba call per account and target phone per 60 seconds, even after a new login', async () => {
  const harness = createHarness();
  const challenge = await issueCode(harness);

  await assert.rejects(
    harness.service.sendCode({
      challengeId: challenge.challengeId,
      phoneCompletion: COMPLETION,
    }),
    hasReason('SMS_SEND_RATE_LIMITED', (error) => {
      assert.equal(error.statusCode, 429);
      assert.equal(error.retryAfterSeconds, 60);
    })
  );
  assert.equal(harness.calls.length, 1);

  const replacement = harness.service.createChallenge(USER);
  assert.throws(
    () =>
      harness.service.verifyCode({
        challengeId: challenge.challengeId,
        code: '0427',
      }),
    hasReason('SMS_CHALLENGE_INVALID')
  );
  await assert.rejects(
    harness.service.sendCode({
      challengeId: replacement.challengeId,
      phoneCompletion: COMPLETION,
    }),
    hasReason('SMS_SEND_RATE_LIMITED', (error) => {
      assert.equal(error.retryAfterSeconds, 60);
    })
  );

  const otherAccount = { id: 'user-2', phone: PHONE };
  const otherChallenge = harness.service.createChallenge(otherAccount);
  await assert.rejects(
    harness.service.sendCode({
      challengeId: otherChallenge.challengeId,
      phoneCompletion: COMPLETION,
    }),
    hasReason('SMS_SEND_RATE_LIMITED', (error) => {
      assert.equal(error.retryAfterSeconds, 60);
    })
  );
  assert.equal(harness.calls.length, 1);

  harness.advance(59999);
  await assert.rejects(
    harness.service.sendCode({
      challengeId: replacement.challengeId,
      phoneCompletion: COMPLETION,
    }),
    hasReason('SMS_SEND_RATE_LIMITED', (error) => {
      assert.equal(error.retryAfterSeconds, 1);
    })
  );
  harness.advance(1);
  const sent = await harness.service.sendCode({
    challengeId: replacement.challengeId,
    phoneCompletion: COMPLETION,
  });
  assert.equal(harness.calls.length, 2);
  assert.equal(sent.retryAfterSeconds, 60);
});

test('reserves the send interval before awaiting the provider, so concurrent calls cannot both send', async () => {
  let release;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const calls = [];
  const harness = createHarness({
    sender: {
      send(payload) {
        calls.push(payload);
        startedResolve();
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    },
  });
  const challenge = harness.service.createChallenge(USER);

  const first = harness.service.sendCode({
    challengeId: challenge.challengeId,
    phoneCompletion: COMPLETION,
  });
  await started;

  await assert.rejects(
    harness.service.sendCode({
      challengeId: challenge.challengeId,
      phoneCompletion: COMPLETION,
    }),
    hasReason('SMS_SEND_RATE_LIMITED')
  );
  assert.equal(calls.length, 1);

  release({ requestId: 'ok' });
  assert.equal((await first).deliveryUnknown, false);
  assert.equal(calls.length, 1);
});

test('a resend replaces the old code immediately, and the old code counts as one failed attempt', async () => {
  const harness = createHarness({ codes: [1111, 2222] });
  const challenge = await issueCode(harness);
  harness.advance(60000);
  await harness.service.sendCode({
    challengeId: challenge.challengeId,
    phoneCompletion: COMPLETION,
  });

  assert.throws(
    () =>
      harness.service.verifyCode({
        challengeId: challenge.challengeId,
        code: '1111',
      }),
    hasReason('SMS_CODE_INVALID', (error) => {
      assert.equal(error.data.remainingAttempts, 4);
    })
  );
  assert.deepEqual(
    harness.service.verifyCode({
      challengeId: challenge.challengeId,
      code: '2222',
    }),
    { userId: USER.id }
  );
});

test('destroys one code after five wrong attempts and pauses the account for two hours after ten failures in an hour', async () => {
  const harness = createHarness({ codes: [1111, 1111] });
  const first = await issueCode(harness);

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    assert.throws(
      () =>
        harness.service.verifyCode({
          challengeId: first.challengeId,
          code: '0000',
        }),
      hasReason('SMS_CODE_INVALID', (error) => {
        assert.equal(error.data.remainingAttempts, 5 - attempt);
      })
    );
  }
  assert.throws(
    () =>
      harness.service.verifyCode({
        challengeId: first.challengeId,
        code: '0000',
      }),
    hasReason('SMS_CODE_DESTROYED', (error) => {
      assert.equal(error.statusCode, 401);
      assert.equal(error.data.remainingAttempts, 0);
      assert.equal(error.data.restartRequired, true);
    })
  );

  // 验证码销毁后，即使提交正确值也不能继续使用该流程。
  assert.throws(
    () =>
      harness.service.verifyCode({
        challengeId: first.challengeId,
        code: '1111',
      }),
    hasReason('SMS_CHALLENGE_INVALID')
  );

  harness.advance(60000);
  const second = harness.service.createChallenge(USER);
  await harness.service.sendCode({
    challengeId: second.challengeId,
    phoneCompletion: COMPLETION,
  });

  for (let attempt = 6; attempt <= 9; attempt += 1) {
    assert.throws(
      () =>
        harness.service.verifyCode({
          challengeId: second.challengeId,
          code: '0000',
        }),
      hasReason('SMS_CODE_INVALID', (error) => {
        assert.equal(error.data.remainingAttempts, 10 - attempt);
      })
    );
  }
  assert.throws(
    () =>
      harness.service.verifyCode({
        challengeId: second.challengeId,
        code: '0000',
      }),
    hasReason('SMS_AUTH_PAUSED', (error) => {
      assert.equal(error.statusCode, 429);
      assert.equal(error.retryAfterSeconds, 7200);
      assert.equal(error.data.pauseReason, 'SMS_CODE_VERIFY_FAILURES');
      assert.equal(error.data.remainingAttempts, 0);
    })
  );

  assert.throws(
    () => harness.service.createChallenge(USER),
    hasReason('SMS_AUTH_PAUSED', (error) => {
      assert.equal(error.statusCode, 429);
      assert.equal(error.retryAfterSeconds, 7200);
    })
  );
  harness.advance(2 * 60 * 60 * 1000 - 1);
  assert.throws(
    () => harness.service.createChallenge(USER),
    hasReason('SMS_AUTH_PAUSED', (error) => {
      assert.equal(error.retryAfterSeconds, 1);
    })
  );
  harness.advance(1);
  assert.doesNotThrow(() => harness.service.createChallenge(USER));
});

test('separately pauses for two hours after ten wrong phone completions in an hour, without calling Alibaba', async () => {
  const harness = createHarness();
  const challenge = harness.service.createChallenge(USER);

  for (let attempt = 1; attempt <= 9; attempt += 1) {
    await assert.rejects(
      harness.service.sendCode({
        challengeId: challenge.challengeId,
        phoneCompletion: '000000',
      }),
      hasReason('SMS_PHONE_MISMATCH', (error) => {
        assert.equal(error.statusCode, 400);
      })
    );
  }

  await assert.rejects(
    harness.service.sendCode({
      challengeId: challenge.challengeId,
      phoneCompletion: '000000',
    }),
    hasReason('SMS_AUTH_PAUSED', (error) => {
      assert.equal(error.statusCode, 429);
      assert.equal(error.retryAfterSeconds, 7200);
      assert.equal(error.data.pauseReason, 'SMS_PHONE_COMPLETION_FAILURES');
    })
  );
  assert.equal(harness.calls.length, 0);
  assert.throws(
    () => harness.service.createChallenge(USER),
    hasReason('SMS_AUTH_PAUSED')
  );

  harness.advance(2 * 60 * 60 * 1000);
  const next = harness.service.createChallenge(USER);
  await harness.service.sendCode({
    challengeId: next.challengeId,
    phoneCompletion: COMPLETION,
  });
  assert.equal(harness.calls.length, 1);
});

test('malformed codes and malformed phone completions are rejected without consuming a failure', async () => {
  const harness = createHarness();
  const challenge = harness.service.createChallenge(USER);

  for (let attempt = 0; attempt < 12; attempt += 1) {
    await assert.rejects(
      harness.service.sendCode({
        challengeId: challenge.challengeId,
        phoneCompletion: '123',
      }),
      hasReason('SMS_PHONE_COMPLETION_INVALID', (error) => {
        assert.equal(error.statusCode, 400);
      })
    );
  }
  await harness.service.sendCode({
    challengeId: challenge.challengeId,
    phoneCompletion: COMPLETION,
  });

  for (let attempt = 0; attempt < 12; attempt += 1) {
    assert.throws(
      () =>
        harness.service.verifyCode({
          challengeId: challenge.challengeId,
          code: '12',
        }),
      hasReason('SMS_CODE_FORMAT_INVALID', (error) => {
        assert.equal(error.statusCode, 400);
      })
    );
  }
  assert.deepEqual(
    harness.service.verifyCode({ challengeId: challenge.challengeId, code: '0427' }),
    { userId: USER.id }
  );
});

test('a definite provider rejection destroys the code and consumes the cooldown; an ambiguous result keeps the code usable', async () => {
  const definiteErrors = [];
  const definite = createHarness({
    captureLogs: true,
    sender: {
      async send() {
        const error = new Error('provider rejected');
        error.ambiguous = false;
        error.providerCode = 'FREQUENCY_FAIL';
        error.requestId = 'request-1';
        error.statusCode = 400;
        throw error;
      },
    },
  });
  const rejectedChallenge = definite.service.createChallenge(USER);
  await assert.rejects(
    definite.service.sendCode({
      challengeId: rejectedChallenge.challengeId,
      phoneCompletion: COMPLETION,
    }),
    hasReason('SMS_SEND_FAILED', (error) => {
      assert.equal(error.statusCode, 502);
      assert.equal(error.retryAfterSeconds, 60);
      assert.equal(error.data.retryAfterSeconds, 60);
    })
  );
  assert.equal(definite.errors.length, 1);
  assert.equal(JSON.stringify(definite.errors).includes(PHONE), false);
  assert.equal(JSON.stringify(definite.errors).includes('0427'), false);
  await assert.rejects(
    definite.service.sendCode({
      challengeId: rejectedChallenge.challengeId,
      phoneCompletion: COMPLETION,
    }),
    hasReason('SMS_SEND_RATE_LIMITED')
  );
  assert.throws(
    () =>
      definite.service.verifyCode({
        challengeId: rejectedChallenge.challengeId,
        code: '0427',
      }),
    hasReason('SMS_CODE_UNAVAILABLE')
  );
  definite.advance(60000);
  // 使用不抛错的发送器验证额度到期后可重试；正常的成功路径已由其它用例覆盖。
  definite.service.sender = {
    async send(payload) {
      definite.calls.push(payload);
      return {};
    },
  };
  await definite.service.sendCode({
    challengeId: rejectedChallenge.challengeId,
    phoneCompletion: COMPLETION,
  });
  assert.equal(definite.calls.length, 1);

  const ambiguous = createHarness({
    captureLogs: true,
    sender: {
      async send() {
        const error = new Error('timeout');
        error.ambiguous = true;
        throw error;
      },
    },
  });
  const uncertainChallenge = ambiguous.service.createChallenge(USER);
  const sent = await ambiguous.service.sendCode({
    challengeId: uncertainChallenge.challengeId,
    phoneCompletion: COMPLETION,
  });
  assert.equal(sent.deliveryUnknown, true);
  assert.equal(sent.retryAfterSeconds, 60);
  assert.equal(ambiguous.errors.length, 1);
  assert.deepEqual(
    ambiguous.service.verifyCode({
      challengeId: uncertainChallenge.challengeId,
      code: '0427',
    }),
    { userId: USER.id }
  );
});

test('fails closed for missing phone configuration and for disabled SMS authentication', async () => {
  const missingPhone = createHarness({ codes: [1] });
  assert.throws(
    () => missingPhone.service.createChallenge({ id: 'no-phone' }),
    hasReason('SMS_PHONE_NOT_CONFIGURED', (error) => {
      assert.equal(error.statusCode, 409);
    })
  );
  assert.throws(
    () =>
      missingPhone.service.createChallenge({
        id: 'invalid-phone',
        phone: '186******59',
      }),
    hasReason('SMS_PHONE_NOT_CONFIGURED')
  );

  const disabled = new SmsAuthService({
    enabled: false,
    cleanupIntervalMs: 0,
    logger: null,
  });
  assert.throws(
    () => disabled.createChallenge(USER),
    hasReason('SMS_AUTH_DISABLED')
  );
  await assert.rejects(
    disabled.sendCode({ challengeId: 'x', phoneCompletion: COMPLETION }),
    hasReason('SMS_AUTH_DISABLED')
  );

  assert.equal(SMS_AUTH_DEFAULTS.codeTtlMinutes, 5);
  assert.equal(SMS_AUTH_DEFAULTS.sendIntervalMs, 60000);
  assert.equal(SMS_AUTH_DEFAULTS.maxCodeAttempts, 5);
});
