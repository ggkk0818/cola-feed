const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeChinaMobile,
  maskChinaMobile,
  getMobileMiddleDigits,
  normalizePhoneCompletion,
  isValidPhoneCompletion,
} = require('../src/utils/phone');
const { loadSmsAuthConfig } = require('../src/config/appConfig');

test('normalizes and masks mainland mobile numbers and extracts only the missing middle digits', () => {
  assert.equal(normalizeChinaMobile('18612345659'), '18612345659');
  assert.equal(normalizeChinaMobile(' +86 186-1234-5659 '), '18612345659');
  assert.equal(normalizeChinaMobile('8618612345659'), '18612345659');
  assert.equal(normalizeChinaMobile('186******59'), '');
  assert.equal(normalizeChinaMobile('1861234565'), '');
  assert.equal(normalizeChinaMobile('28612345659'), '');
  assert.equal(normalizeChinaMobile(null), '');

  assert.equal(maskChinaMobile('18612345659'), '186******59');
  assert.equal(getMobileMiddleDigits('18612345659'), '123456');
  assert.equal(normalizePhoneCompletion(' 001234 '), '001234');
  assert.equal(isValidPhoneCompletion('001234'), true);
  assert.equal(isValidPhoneCompletion('12345'), false);
  assert.equal(isValidPhoneCompletion('12345a'), false);
  assert.equal(isValidPhoneCompletion(123456), false);
});

test('SMS configuration is optional when disabled and fails fast when enabled without required settings', () => {
  const keys = [
    'SMS_AUTH_ENABLED',
    'SMS_AUTH_CODE_TTL_MINUTES',
    'SMS_AUTH_ACCESS_KEY_ID',
    'SMS_AUTH_ACCESS_KEY_SECRET',
    'SMS_AUTH_SIGN_NAME',
    'SMS_AUTH_TEMPLATE_CODE',
  ];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const clear = () => {
    for (const key of keys) {
      delete process.env[key];
    }
  };

  try {
    clear();
    assert.equal(loadSmsAuthConfig().enabled, false);
    assert.equal(loadSmsAuthConfig().codeTtlMinutes, 5);

    process.env.SMS_AUTH_ENABLED = 'true';
    assert.throws(
      () => loadSmsAuthConfig(),
      /SMS_AUTH_ACCESS_KEY_ID.*SMS_AUTH_ACCESS_KEY_SECRET.*SMS_AUTH_SIGN_NAME.*SMS_AUTH_TEMPLATE_CODE/
    );

    process.env.SMS_AUTH_ACCESS_KEY_ID = 'test-id';
    process.env.SMS_AUTH_ACCESS_KEY_SECRET = 'test-secret';
    process.env.SMS_AUTH_SIGN_NAME = '测试签名';
    process.env.SMS_AUTH_TEMPLATE_CODE = '100001';
    process.env.SMS_AUTH_CODE_TTL_MINUTES = '5';
    const config = loadSmsAuthConfig();
    assert.deepEqual(config, {
      enabled: true,
      codeTtlMinutes: 5,
      accessKeyId: 'test-id',
      accessKeySecret: 'test-secret',
      signName: '测试签名',
      templateCode: '100001',
    });

    process.env.SMS_AUTH_CODE_TTL_MINUTES = '0';
    assert.throws(() => loadSmsAuthConfig(), /必须是正整数/);
    process.env.SMS_AUTH_CODE_TTL_MINUTES = 'five';
    assert.throws(() => loadSmsAuthConfig(), /必须是正整数/);
    process.env.SMS_AUTH_CODE_TTL_MINUTES = '2.5';
    assert.throws(() => loadSmsAuthConfig(), /必须是正整数/);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
});
