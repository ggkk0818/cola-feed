const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AliyunSmsVerifySender,
  SmsDeliveryError,
} = require('../src/services/aliyunSmsVerifySender');

function createSender(result) {
  const requests = [];
  const client = {
    async sendSmsVerifyCode(request) {
      requests.push(request);
      if (result instanceof Error) {
        throw result;
      }
      return result;
    },
  };
  const sender = new AliyunSmsVerifySender({
    client,
    signName: '测试签名',
    templateCode: '100001',
  });
  return { requests, sender };
}

test('calls SendSmsVerifyCode with a literal generated code and never trusts a returned code', async () => {
  const requests = [];
  const client = {
    async sendSmsVerifyCode(request) {
      requests.push(request);
      return {
        statusCode: 200,
        body: {
          success: true,
          code: 'OK',
          requestId: 'request-1',
          model: {
            bizId: 'biz-1',
            requestId: 'model-request-1',
            verifyCode: '9999',
          },
        },
      };
    },
  };
  const sender = new AliyunSmsVerifySender({
    client,
    signName: '测试签名',
    templateCode: '100001',
  });

  const result = await sender.send({
    phoneNumber: '18612345659',
    code: '0427',
    ttlMinutes: 5,
    outId: 'attempt-1',
  });

  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request.phoneNumber, '18612345659');
  assert.equal(request.signName, '测试签名');
  assert.equal(request.templateCode, '100001');
  assert.deepEqual(JSON.parse(request.templateParam), {
    code: '0427',
    min: '5',
  });
  assert.equal(request.templateParam.includes('##code##'), false);
  assert.equal(request.codeLength, 4);
  assert.equal(request.codeType, 1);
  assert.equal(request.validTime, 300);
  assert.equal(request.interval, 60);
  assert.equal(request.duplicatePolicy, 1);
  assert.equal(request.returnVerifyCode, false);
  assert.equal(request.outId, 'attempt-1');
  assert.deepEqual(result, { requestId: 'request-1', bizId: 'biz-1' });
  assert.equal(JSON.stringify(result).includes('9999'), false);
});

test('treats a non-OK response as a definite rejection with sanitized diagnostics', async () => {
  const { sender } = createSender({
    statusCode: 200,
    body: {
      success: false,
      code: 'FREQUENCY_FAIL',
      requestId: 'provider-request',
      message: 'sensitive provider detail',
    },
  });

  await assert.rejects(
    sender.send({
      phoneNumber: '18612345659',
      code: '0427',
      ttlMinutes: 5,
      outId: 'attempt-1',
    }),
    (error) => {
      assert.ok(error instanceof SmsDeliveryError);
      assert.equal(error.ambiguous, false);
      assert.equal(error.providerCode, 'FREQUENCY_FAIL');
      assert.equal(error.requestId, 'provider-request');
      assert.equal(error.message.includes('sensitive'), false);
      return true;
    }
  );
});

test('classifies SDK exceptions as definite only for explicit 4xx rejections', async () => {
  for (const statusCode of [400, 403, 429]) {
    const error = new Error('sdk failure');
    error.statusCode = statusCode;
    error.code = 'AccessDenied';
    const { sender } = createSender(error);
    await assert.rejects(
      sender.send({
        phoneNumber: '18612345659',
        code: '0427',
        ttlMinutes: 5,
        outId: 'attempt-1',
      }),
      (deliveryError) => {
        assert.equal(deliveryError.ambiguous, false);
        assert.equal(deliveryError.providerCode, 'AccessDenied');
        return true;
      }
    );
  }

  for (const statusCode of [500, 503, undefined]) {
    const error = new Error('network failure');
    error.statusCode = statusCode;
    const { sender } = createSender(error);
    await assert.rejects(
      sender.send({
        phoneNumber: '18612345659',
        code: '0427',
        ttlMinutes: 5,
        outId: 'attempt-1',
      }),
      (deliveryError) => {
        assert.equal(deliveryError.ambiguous, true);
        return true;
      }
    );
  }
});

test('treats a response without a body as ambiguous so a possibly delivered code is retained', async () => {
  const { sender } = createSender({ statusCode: 200 });
  await assert.rejects(
    sender.send({
      phoneNumber: '18612345659',
      code: '0427',
      ttlMinutes: 5,
      outId: 'attempt-1',
    }),
    (error) => {
      assert.equal(error.ambiguous, true);
      return true;
    }
  );
});
