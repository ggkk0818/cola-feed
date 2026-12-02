const net = require('net');

// Express 在 IPv6 监听时会把 IPv4 对端表示为 "::ffff:192.168.1.2"，
// 少数代理会写成 "::ffff:c0a8:102"，两种形式都需要还原为 IPv4。
const IPV4_MAPPED_PATTERN = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_MAPPED_HEX_PATTERN = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

function normalizeIp(value) {
  if (typeof value !== 'string') {
    return '';
  }

  let ip = value.trim();
  if (!ip) {
    return '';
  }

  // 链路本地地址可能带 zone id，例如 "fe80::1%eth0"。
  const zoneIndex = ip.indexOf('%');
  if (zoneIndex !== -1) {
    ip = ip.slice(0, zoneIndex);
  }

  const dottedMapped = ip.match(IPV4_MAPPED_PATTERN);
  if (dottedMapped) {
    return dottedMapped[1];
  }

  const hexMapped = ip.match(IPV4_MAPPED_HEX_PATTERN);
  if (hexMapped) {
    const high = parseInt(hexMapped[1], 16);
    const low = parseInt(hexMapped[2], 16);
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  }

  return ip;
}

function parseIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }

  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }

    const value = Number(part);
    if (value > 255) {
      return null;
    }

    octets.push(value);
  }

  return octets;
}

function isInternalIpv4(octets) {
  const [first, second] = octets;

  // 10.0.0.0/8
  if (first === 10) {
    return true;
  }

  // 172.16.0.0/12
  if (first === 172 && second >= 16 && second <= 31) {
    return true;
  }

  // 192.168.0.0/16
  if (first === 192 && second === 168) {
    return true;
  }

  // 127.0.0.0/8，本机回环。
  if (first === 127) {
    return true;
  }

  // 169.254.0.0/16，IPv4 链路本地。
  if (first === 169 && second === 254) {
    return true;
  }

  return false;
}

function firstIpv6Hextet(ip) {
  if (ip.startsWith('::')) {
    return 0;
  }

  const separator = ip.indexOf(':');
  const head = separator === -1 ? ip : ip.slice(0, separator);
  if (!/^[0-9a-f]{1,4}$/i.test(head)) {
    return null;
  }

  return parseInt(head, 16);
}

function isInternalIpv6(ip) {
  const lower = ip.toLowerCase();

  // 同时接受压缩形式与完整形式的本机回环地址。
  if (lower === '::1' || lower === '0:0:0:0:0:0:0:1') {
    return true;
  }

  const head = firstIpv6Hextet(lower);
  if (head === null) {
    return false;
  }

  // fc00::/7，IPv6 唯一本地地址（含 fd00::/8）。
  if ((head & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10，IPv6 链路本地。
  if ((head & 0xffc0) === 0xfe80) {
    return true;
  }

  return false;
}

/**
 * 判断地址是否属于内网或本机：IPv4 私有地址、回环、链路本地，
 * 以及 IPv6 回环、唯一本地地址、链路本地地址。
 * 无法识别或为空时按外网处理（返回 false），让调用方默认要求鉴权。
 */
function isInternalAddress(value) {
  const ip = normalizeIp(value);
  if (!ip) {
    return false;
  }

  const version = net.isIP(ip);
  if (version === 4) {
    const octets = parseIpv4(ip);
    return octets ? isInternalIpv4(octets) : false;
  }

  if (version === 6) {
    return isInternalIpv6(ip);
  }

  return false;
}

function isLoopbackAddress(value) {
  const ip = normalizeIp(value);
  if (!ip) {
    return false;
  }

  const version = net.isIP(ip);
  if (version === 4) {
    const octets = parseIpv4(ip);
    return Boolean(octets) && octets[0] === 127;
  }

  if (version === 6) {
    return ip.toLowerCase() === '::1' || ip === '0:0:0:0:0:0:0:1';
  }

  return false;
}

module.exports = {
  isInternalAddress,
  isLoopbackAddress,
  normalizeIp,
};
