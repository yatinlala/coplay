// Replies to STUN binding requests with the sender's address, and to every DNS query
// with the address of this server.
import dgram from 'node:dgram';

const socket = dgram.createSocket('udp4', (request, {address, port}) => {
  if (request.length < 20 || request.readUInt16BE(0) !== 1) return;
  const reply = Buffer.alloc(32);
  reply.writeUInt16BE(0x0101, 0);
  reply.writeUInt16BE(12, 2);
  request.copy(reply, 4, 4, 20); // cookie and transaction
  reply.writeUInt16BE(0x0020, 20); // XOR-MAPPED-ADDRESS
  reply.writeUInt16BE(8, 22);
  reply.writeUInt8(1, 25);
  reply.writeUInt16BE(port ^ 0x2112, 26);
  address.split('.').forEach((part, i) => reply.writeUInt8(Number(part) ^ request[4 + i], 28 + i));
  socket.send(reply, port, address);
});
socket.bind(19302, '100.64.0.1');

const dns = dgram.createSocket('udp4', (query, {address, port}) => {
  let end = 12;
  while (query[end]) end += query[end] + 1;
  const ipv4 = query.readUInt16BE(end + 1) === 1;
  const reply = Buffer.concat([query.subarray(0, end + 5),
    ipv4 ? Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 100, 64, 0, 1]) : Buffer.alloc(0)]);
  reply.writeUInt16BE(0x8180, 2);
  reply.writeUInt16BE(ipv4 ? 1 : 0, 6);
  reply.writeUInt32BE(0, 8);
  dns.send(reply, port, address);
});
dns.bind(53, '100.64.0.1');
