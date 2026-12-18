const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const { hashPassword } = require('../src/auth/password');
const { AuthService } = require('../src/services/authService');
const { SmsAuthService } = require('../src/services/smsAuthService');
const { UserService } = require('../src/services/userService');
const { createAuthRouter } = require('../src/routes/authRoutes');

const PHONE = '18612345659';
const PASSWORD = 'correct horse battery staple';

async function startApp(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-sms-auth-'));
  const userId = 'a'.repeat(32);
  const users = [
    {
      id: userId,
      userName: 'alice',
      password: hashPassword(PASSWORD),
      phone: options.phone === undefined ? PHONE : options.phone,
      roles: [1],
      lastLogin: '',
    },
  ];
  fs.writeFileSync(path.join(dataDir, 'users.json'), JSON.stringify(users), 'utf8');

  const userService = new UserService({ dataDir });
  const authService = new AuthService({ userService });
  const calls = [];
  const smsEnabled = options.smsEnabled !== false;
  const smsAuthService = new SmsAuthService({
    enabled: smsEnabled,
    codeTtlMinutes: 5,
    sender: smsEnabled
      ? {
          async send(payload) {
            calls.push(payload);
            return { requestId: 'fake-request' };
          },
        }
      : null,
    randomInt: () => 427,
    logger: null,
    cleanupIntervalMs: 0,
  });
  const guard = {
    successes: [],
    failures: [],
    assertAllowed() {},
    recordFailure(ip) {
      this.failures.push(ip);
      return null;
    },
    recordSuccess(ip) {
      this.successes.push(ip);
    },
  };
  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      authService,
      loginGuardService: guard,
      smsAuthService,
      userService,
    })
  );
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/api/auth`;

  t.after(async () => {
    authService.stop();
    smsAuthService.stop();
    await new Promise((resolve) => {
      server.close(resolve);
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  return { baseUrl, dataDir, calls, guard, smsAuthService };
}

async function postJson(url, body, headers = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { response, payload: await response.json() };
}

async function login(baseUrl, userName, password) {
  const keyResponse = await fetch(`${baseUrl}/public-key`);
  const keyPayload = await keyResponse.json();
  const encryptedPassword = crypto
    .publicEncrypt(
      {
        key: keyPayload.data.publicKey,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.from(password, 'utf8')
    )
    .toString('base64');
  return postJson(`${baseUrl}/login`, { userName, password: encryptedPassword });
}

function readUsers(dataDir) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8'));
}

test('enabled SMS authentication issues no session until the locally generated code passes', async (t) => {
  const app = await startApp(t);
  const pending = await login(app.baseUrl, 'alice', PASSWORD);

  assert.equal(pending.response.status, 202);
  assert.equal(pending.payload.code, 20201);
  assert.equal(pending.payload.data.twoFactorRequired, true);
  assert.equal(pending.payload.data.maskedPhone, '186******59');
  assert.equal(typeof pending.payload.data.challengeId, 'string');
  assert.equal(pending.payload.data.token, undefined);
  assert.equal(JSON.stringify(pending.payload).includes(PHONE), false);
  assert.equal(JSON.stringify(pending.payload).includes('0427'), false);
  assert.equal(readUsers(app.dataDir)[0].lastLogin, '');
  assert.equal(app.guard.successes.length, 0);
  assert.equal(app.calls.length, 0);
  const { challengeId } = pending.payload.data;

  const beforeSend = await postJson(`${app.baseUrl}/sms/verify`, {
    challengeId,
    code: '0000',
  });
  assert.equal(beforeSend.response.status, 401);
  assert.equal(beforeSend.payload.data.reason, 'SMS_CODE_UNAVAILABLE');
  assert.equal(beforeSend.payload.data.remainingAttempts, 0);
  assert.equal(app.guard.successes.length, 0);
  assert.equal(readUsers(app.dataDir)[0].lastLogin, '');

  const wrongCompletion = await postJson(`${app.baseUrl}/sms/send-code`, {
    challengeId,
    phoneCompletion: '000000',
  });
  assert.equal(wrongCompletion.response.status, 400);
  assert.equal(wrongCompletion.payload.data.reason, 'SMS_PHONE_MISMATCH');
  assert.equal(app.calls.length, 0);

  const sent = await postJson(`${app.baseUrl}/sms/send-code`, {
    challengeId,
    phoneCompletion: '123456',
  });
  assert.equal(sent.response.status, 200);
  assert.equal(sent.payload.code, 200);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].phoneNumber, PHONE);
  assert.equal(app.calls[0].code, '0427');
  assert.equal(app.calls[0].ttlMinutes, 5);
  assert.equal(sent.payload.data.maskedPhone, '186******59');
  assert.equal(sent.payload.data.expiresInSeconds, 300);
  assert.equal(sent.payload.data.retryAfterSeconds, 60);
  assert.equal(JSON.stringify(sent.payload).includes(PHONE), false);
  assert.equal(JSON.stringify(sent.payload).includes('0427'), false);
  assert.equal(sent.response.headers.get('cache-control'), 'no-store');

  const tooSoon = await postJson(`${app.baseUrl}/sms/send-code`, {
    challengeId,
    phoneCompletion: '123456',
  });
  assert.equal(tooSoon.response.status, 429);
  assert.equal(tooSoon.payload.data.reason, 'SMS_SEND_RATE_LIMITED');
  assert.ok(Number(tooSoon.response.headers.get('retry-after')) > 0);
  assert.equal(app.calls.length, 1);

  const wrongCode = await postJson(`${app.baseUrl}/sms/verify`, {
    challengeId,
    code: '0000',
  });
  assert.equal(wrongCode.response.status, 401);
  assert.equal(wrongCode.payload.code, 401);
  assert.equal(wrongCode.payload.data.reason, 'SMS_CODE_INVALID');
  assert.equal(wrongCode.payload.data.remainingAttempts, 4);
  assert.equal(wrongCode.payload.data.token, undefined);
  assert.equal(app.guard.successes.length, 0);
  assert.equal(readUsers(app.dataDir)[0].lastLogin, '');

  const verified = await postJson(`${app.baseUrl}/sms/verify`, {
    challengeId,
    code: '0427',
  });
  assert.equal(verified.response.status, 200);
  assert.equal(verified.payload.code, 200);
  assert.equal(typeof verified.payload.data.token, 'string');
  assert.equal(verified.payload.data.userName, undefined);
  assert.equal(verified.payload.data.user.userName, 'alice');
  assert.equal(verified.payload.data.user.phone, undefined);
  assert.equal(JSON.stringify(verified.payload).includes(PHONE), false);
  assert.equal(app.guard.successes.length, 1);
  assert.equal(app.guard.failures.length, 0);
  assert.notEqual(readUsers(app.dataDir)[0].lastLogin, '');
  assert.equal(readUsers(app.dataDir)[0].phone, PHONE);

  const me = await fetch(`${app.baseUrl}/me`, {
    headers: {
      Authorization: `Bearer ${verified.payload.data.token}`,
      Accept: 'application/json',
    },
  });
  assert.equal(me.status, 200);
  const mePayload = await me.json();
  assert.equal(mePayload.data.userName, 'alice');
  assert.equal(JSON.stringify(mePayload).includes(PHONE), false);

  const replay = await postJson(`${app.baseUrl}/sms/verify`, {
    challengeId,
    code: '0427',
  });
  assert.equal(replay.response.status, 409);
  assert.equal(replay.payload.data.reason, 'SMS_CHALLENGE_INVALID');
  assert.equal(replay.payload.data.token, undefined);
  assert.equal(app.guard.successes.length, 1);
});

test('disabled SMS authentication preserves password login and SMS endpoints fail closed', async (t) => {
  const app = await startApp(t, { smsEnabled: false });

  const invalid = await login(app.baseUrl, 'alice', 'wrong password');
  assert.equal(invalid.response.status, 401);
  assert.equal(invalid.payload.code, 401);
  assert.equal(invalid.payload.message, '用户名或密码错误');
  assert.equal(app.guard.failures.length, 1);
  assert.equal(app.guard.successes.length, 0);
  assert.equal(readUsers(app.dataDir)[0].lastLogin, '');

  const result = await login(app.baseUrl, 'alice', PASSWORD);
  assert.equal(result.response.status, 200);
  assert.equal(result.payload.code, 200);
  assert.equal(typeof result.payload.data.token, 'string');
  assert.equal(result.payload.data.user.phone, undefined);
  assert.equal(app.guard.successes.length, 1);
  assert.equal(app.calls.length, 0);
  assert.notEqual(readUsers(app.dataDir)[0].lastLogin, '');

  const send = await postJson(`${app.baseUrl}/sms/send-code`, {
    challengeId: 'not-a-challenge',
    phoneCompletion: '123456',
  });
  assert.equal(send.response.status, 409);
  assert.equal(send.payload.data.reason, 'SMS_AUTH_DISABLED');
  const verify = await postJson(`${app.baseUrl}/sms/verify`, {
    challengeId: 'not-a-challenge',
    code: '0427',
  });
  assert.equal(verify.response.status, 409);
  assert.equal(verify.payload.data.reason, 'SMS_AUTH_DISABLED');
});

test('enabled SMS authentication fails closed when the account has no valid phone', async (t) => {
  const app = await startApp(t, { phone: '' });
  const result = await login(app.baseUrl, 'alice', PASSWORD);

  assert.equal(result.response.status, 409);
  assert.equal(result.payload.code, 409);
  assert.equal(result.payload.data.reason, 'SMS_PHONE_NOT_CONFIGURED');
  assert.equal(result.payload.data.token, undefined);
  assert.equal(app.guard.successes.length, 0);
  assert.equal(app.calls.length, 0);
  assert.equal(readUsers(app.dataDir)[0].lastLogin, '');
});
