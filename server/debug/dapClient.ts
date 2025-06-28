import * as net from 'net';

export const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- DAP wire protocol
export class Dap {
  private seq = 1;
  private buf = Buffer.alloc(0);
  private pending = new Map<number, { res: (b: any) => void; rej: (e: Error) => void; t: NodeJS.Timeout }>();
  closed = false;
  onEvent: (e: any) => void = () => {};
  onRequest: (r: any) => void = () => {};
  onClose: () => void = () => {};

  constructor(private r: NodeJS.ReadableStream, private w: NodeJS.WritableStream) {
    r.on('data', (c: Buffer) => { this.buf = Buffer.concat([this.buf, c]); this.drain(); });
    r.on('close', () => this.shutdown());
    r.on('error', () => this.shutdown());
    w.on('error', () => {});
  }
  private shutdown() {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.pending) { clearTimeout(p.t); p.rej(new Error('Debug adapter closed')); }
    this.pending.clear();
    this.onClose();
  }
  close() {
    this.onClose = () => {};
    this.shutdown();
    (this.r as any).destroy?.();
    (this.w as any).destroy?.();
  }
  private drain() {
    for (;;) {
      const he = this.buf.indexOf('\r\n\r\n');
      if (he < 0) return;
      const m = /Content-Length:\s*(\d+)/i.exec(this.buf.subarray(0, he).toString('ascii'));
      if (!m) { this.buf = this.buf.subarray(he + 4); continue; }
      const len = Number(m[1]);
      if (this.buf.length < he + 4 + len) return;
      const body = this.buf.subarray(he + 4, he + 4 + len).toString('utf8');
      this.buf = this.buf.subarray(he + 4 + len);
      try { this.handle(JSON.parse(body)); } catch {}
    }
  }
  private handle(msg: any) {
    if (msg.type === 'response') {
      const p = this.pending.get(msg.request_seq);
      if (!p) return;
      this.pending.delete(msg.request_seq);
      clearTimeout(p.t);
      msg.success ? p.res(msg.body ?? {}) : p.rej(new Error(msg.message || `${msg.command} failed`));
    } else if (msg.type === 'event') this.onEvent(msg);
    else if (msg.type === 'request') this.onRequest(msg);
  }
  private send(msg: any) {
    const j = JSON.stringify(msg);
    try { this.w.write(`Content-Length: ${Buffer.byteLength(j)}\r\n\r\n${j}`); } catch {}
  }
  req(command: string, args: any = {}, timeout = 30000): Promise<any> {
    if (this.closed) return Promise.reject(new Error('Debug adapter is not running'));
    const seq = this.seq++;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(seq); rej(new Error(`Debug adapter did not answer "${command}"`)); }, timeout);
      this.pending.set(seq, { res, rej, t });
      this.send({ seq, type: 'request', command, arguments: args });
    });
  }
  reply(rq: any, success: boolean, body: any = {}) {
    this.send({ seq: this.seq++, type: 'response', request_seq: rq.seq, success, command: rq.command, ...(success ? { body } : { message: body.message || 'failed' }) });
  }
}

export function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
  });
}

export async function connectTcp(port: number, tries = 80): Promise<net.Socket> {
  for (let i = 0; i < tries; i++) {
    try {
      return await new Promise<net.Socket>((res, rej) => {
        const s = net.connect(port, '127.0.0.1');
        s.setNoDelay(true);
        s.once('connect', () => res(s));
        s.once('error', rej);
      });
    } catch { await delay(250); }
  }
  throw new Error(`Could not connect to the debug adapter on port ${port}`);
}
