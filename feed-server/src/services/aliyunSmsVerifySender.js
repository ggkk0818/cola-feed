const Dypnsapi20170525 = require('@alicloud/dypnsapi20170525');
const { $OpenApiUtil } = require('@alicloud/openapi-core');

const ALIYUN_SMS_ENDPOINT = 'dypnsapi.aliyuncs.com';
const CODE_LENGTH = 4;
const SEND_INTERVAL_SECONDS = 60;

class SmsDeliveryError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'SmsDeliveryError';
    this.ambiguous = options.ambiguous === true;
    this.providerCode = options.providerCode || '';
    this.requestId = options.requestId || '';
    this.bizId = options.bizId || '';
    this.statusCode = options.statusCode;
  }
}

function firstText() {
  for (const value of arguments) {
    if (typeof value === 'string' && value) {
      return value;
    }
  }
  return '';
}

/**
 * 只封装阿里云号码认证服务的 SendSmsVerifyCode。
 *
 * feed-server 自己生成和校验验证码：TemplateParam 中传具体 4 位值，
 * 不传 ##code##，因此这里不会调用 CheckSmsVerifyCode。
 */
class AliyunSmsVerifySender {
  constructor(options = {}) {
    const {
      accessKeyId,
      accessKeySecret,
      signName,
      templateCode,
      client,
      endpoint = ALIYUN_SMS_ENDPOINT,
      connectTimeout = 3000,
      readTimeout = 5000,
    } = options;

    this.signName = signName;
    this.templateCode = templateCode;
    this.client = client;

    if (!this.client) {
      if (!accessKeyId || !accessKeySecret || !signName || !templateCode) {
        throw new Error('AliyunSmsVerifySender requires credentials and template settings');
      }

      const config = new $OpenApiUtil.Config({
        accessKeyId,
        accessKeySecret,
        endpoint,
        protocol: 'https',
        connectTimeout,
        readTimeout,
      });
      this.client = new Dypnsapi20170525.default(config);
    }
  }

  async send({ phoneNumber, code, ttlMinutes, outId }) {
    const request = new Dypnsapi20170525.SendSmsVerifyCodeRequest({
      phoneNumber,
      signName: this.signName,
      templateCode: this.templateCode,
      templateParam: JSON.stringify({
        code,
        min: String(ttlMinutes),
      }),
      countryCode: '86',
      codeLength: CODE_LENGTH,
      codeType: 1,
      validTime: ttlMinutes * 60,
      interval: SEND_INTERVAL_SECONDS,
      duplicatePolicy: 1,
      returnVerifyCode: false,
      outId,
    });

    let response;
    try {
      response = await this.client.sendSmsVerifyCode(request);
    } catch (error) {
      const statusCode = Number(error && error.statusCode);
      const definiteRejection =
        Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 500;

      throw new SmsDeliveryError('阿里云短信验证码接口调用失败', {
        // 网络异常、超时或服务端错误时，请求可能已经到达阿里云并发出短信。
        // 只有明确的 4xx 才视作“确定未发送”，其余情况保留验证码到有效期结束。
        ambiguous: !definiteRejection,
        providerCode: firstText(
          error && error.code,
          error && error.data && error.data.Code,
          error && error.body && error.body.code
        ),
        requestId: firstText(
          error && error.requestId,
          error && error.data && error.data.RequestId
        ),
        statusCode: Number.isFinite(statusCode) ? statusCode : undefined,
      });
    }

    const body = response && response.body;
    if (!body) {
      throw new SmsDeliveryError('阿里云短信验证码接口未返回响应体', {
        ambiguous: true,
        requestId: firstText(response && response.requestId),
        statusCode: response && response.statusCode,
      });
    }

    if (!(body.success === true && body.code === 'OK')) {
      throw new SmsDeliveryError('阿里云短信验证码发送请求被拒绝', {
        ambiguous: false,
        providerCode: body.code || '',
        requestId: body.requestId || '',
        bizId: body.model && body.model.bizId,
        statusCode: response && response.statusCode,
      });
    }

    // 即使 ReturnVerifyCode=false 未被服务端遵守、响应里意外带有
    // model.verifyCode，也不能以阿里云返回值为准；验证码始终以本地生成的
    // 值为准，且该响应字段不会返回给浏览器或写入日志。
    return {
      requestId: body.requestId || '',
      bizId: (body.model && body.model.bizId) || '',
    };
  }
}

module.exports = {
  AliyunSmsVerifySender,
  SmsDeliveryError,
  ALIYUN_SMS_ENDPOINT,
  CODE_LENGTH,
  SEND_INTERVAL_SECONDS,
};
