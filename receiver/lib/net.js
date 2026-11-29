/*
 * Who is asking: the visitor's IP, read from Cloudflare's CF-Connecting-IP header only when the connection really
 * comes from one of Cloudflare's ranges. Someone connecting straight to the receiver's port can't fake it.
 */
'use strict';

const net = require('net');

// Cloudflare's proxy ranges, from https://www.cloudflare.com/ips/ (they change rarely; check there if the admin panel
// stops seeing your IP)
const CLOUDFLARE = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29',
  '2c0f:f248::/32',
];

// IPs and CIDR ranges ("203.0.113.7", "203.0.113.0/24") as a net.BlockList; throws on anything else
function blockList(entries) {
  const list = new net.BlockList();
  for (const e of entries) {
    const [addr, bits] = String(e).split('/');
    if (!net.isIP(addr)) throw new Error(`not an IP: ${e}`);
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    if (bits === undefined) list.addAddress(addr, type);
    else list.addSubnet(addr, Number(bits), type);
  }
  return list;
}

function has(list, ip) {
  if (!ip || !net.isIP(ip)) return false;
  return list.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
}

const cloudflare = blockList(CLOUDFLARE);

function visitorIp(req) {
  const sock = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const cf = String(req.headers['cf-connecting-ip'] || '').trim();
  return has(cloudflare, sock) && net.isIP(cf) ? cf.replace(/^::ffff:/, '') : sock;
}

module.exports = { blockList, has, visitorIp };
