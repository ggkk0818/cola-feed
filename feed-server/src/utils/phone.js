const CHINA_MOBILE_PATTERN = /^1[3-9]\d{9}$/;

/**
 * 将用户填写的手机号规范化为中国大陆 11 位手机号。
 * 接受首尾空白、常见分隔符和可选的 +86/86 前缀；无效时返回空字符串。
 */
function normalizeChinaMobile(value) {
  if (typeof value !== 'string') {
    return '';
  }

  const compact = value.trim().replace(/[\s-]/g, '');
  const match = compact.match(/^(?:\+?86)?(1[3-9]\d{9})$/);
  return match && CHINA_MOBILE_PATTERN.test(match[1]) ? match[1] : '';
}

function maskChinaMobile(value) {
  const phone = normalizeChinaMobile(value);
  if (!phone) {
    return '';
  }

  return `${phone.slice(0, 3)}******${phone.slice(-2)}`;
}

/**
 * 脱敏手机号中间需要用户补全的 6 位数字。手机号在存储和发码时始终
 * 使用完整值，补全值只用于确认用户知道自己的号码，不能被当作收件号码。
 */
function getMobileMiddleDigits(value) {
  const phone = normalizeChinaMobile(value);
  return phone ? phone.slice(3, 9) : '';
}

function normalizePhoneCompletion(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isValidPhoneCompletion(value) {
  return /^\d{6}$/.test(normalizePhoneCompletion(value));
}

module.exports = {
  CHINA_MOBILE_PATTERN,
  normalizeChinaMobile,
  maskChinaMobile,
  getMobileMiddleDigits,
  normalizePhoneCompletion,
  isValidPhoneCompletion,
};
