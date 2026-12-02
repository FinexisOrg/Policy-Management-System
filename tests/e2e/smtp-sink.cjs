// Test-only mail catcher: a tiny SMTP server for Supabase Auth (GoTrue) in the e2e stack (gotrue.env points at it).
// Keeps every message in memory so run.cjs can open the password-reset link. Never use outside tests.
const net = require('net')

function decodeQP(s) {
  return s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
}

function start(port = 2500) {
  const mails = []
  const server = net.createServer((sock) => {
    let buf = '', inData = false, cur = { to: [], data: '' }
    sock.write('220 sink ready\r\n')
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n')
          if (end < 0) return
          cur.data += buf.slice(0, end); buf = buf.slice(end + 5); inData = false
          const raw = cur.data
          const body = /quoted-printable/i.test(raw) ? decodeQP(raw) : raw
          mails.push({ to: cur.to, raw, body })
          cur = { to: [], data: '' }
          sock.write('250 OK\r\n')
          continue
        }
        const nl = buf.indexOf('\r\n')
        if (nl < 0) return
        const line = buf.slice(0, nl); buf = buf.slice(nl + 2)
        const cmd = line.slice(0, 4).toUpperCase()
        if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 sink\r\n')
        else if (cmd === 'RCPT') { cur.to.push((line.match(/<([^>]+)>/) || [])[1]); sock.write('250 OK\r\n') }
        else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n') }
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end() }
        else sock.write('250 OK\r\n')   // MAIL, RSET, NOOP
      }
    })
    sock.on('error', () => {})
  })
  server.listen(port, '127.0.0.1')
  return { mails, close: () => server.close() }
}

module.exports = { start }
