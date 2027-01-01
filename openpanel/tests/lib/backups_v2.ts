import { expect, type APIRequestContext, type Page } from '@playwright/test';
import tls from 'tls';
import { panelFetch } from './panel';

// shared bits of the backups_v2 specs, e2e-baseline.sh sets the server up for them

export type Backup = { id: string; old: boolean; time: string; bytes: number; has: string[]; databases?: string[]; mailboxes?: string[]; incomplete: boolean };
export type Job = { id: string; target: string; items?: string[]; status: string; message: string };
export type Jobs = { queue: Job[] | null; logs: Job[] | null };

// why the specs can't run here, empty when they can
export async function noBackups(page: Page): Promise<string> {
  const r = await panelFetch(page, 'GET', '/backups-v2/list');
  if (r.status === 404) return 'this server has no backups_v2';
  if (r.status === 403) return 'backups are not turned on for this account, run e2e-baseline.sh on the server';
  expect(r.status, r.text).toBe(200);
  if (!r.json.backups?.some((b: Backup) => !b.old)) return 'this account has no backup yet';
  return '';
}

export async function listBackups(page: Page): Promise<Backup[]> {
  const r = await panelFetch(page, 'GET', '/backups-v2/list');
  expect(r.status, r.text).toBe(200);
  return r.json.backups ?? [];
}

// the restored jobs end up in the logs, newest first
export async function jobDone(api: APIRequestContext, id: string, timeout = 8 * 60_000): Promise<Job> {
  let job: Job | undefined;
  await expect.poll(async () => {
    const res = await api.get('/api/backups-v2/jobs');
    expect(res.status()).toBe(200);
    const jobs: Jobs = await res.json();
    job = jobs.logs?.find(j => j.id === id);
    return !!job;
  }, { timeout, intervals: [2_000], message: `restore ${id} finishes` }).toBe(true);
  return job!;
}

// one IMAP session: runs the commands in order and gives back what the server said to each
export function imap(user: string, password: string, commands: (string | { append: string })[]): Promise<string[]> {
  const host = new URL(process.env.BASE_URL!).hostname;
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port: 993, rejectUnauthorized: false });
    const all = [`LOGIN "${user}" "${password}"`, 'SELECT INBOX', ...commands];
    const out: string[] = [];
    let buf = '';
    let n = -1;
    const fail = (why: string) => { socket.destroy(); reject(new Error(why)); };
    const next = () => {
      n++;
      buf = '';
      if (n === all.length) { socket.end(); resolve(out.slice(2)); return; }
      const c = all[n];
      socket.write(typeof c === 'string' ? `a${n} ${c}\r\n` : `a${n} APPEND INBOX {${Buffer.byteLength(c.append)}}\r\n`);
    };
    socket.setTimeout(30_000, () => fail('the mail server did not answer'));
    socket.on('error', e => fail(e.message));
    socket.on('data', d => {
      buf += d;
      if (n < 0) { if (buf.includes('\r\n')) next(); return; }
      const c = all[n];
      if (typeof c !== 'string' && /^\+/m.test(buf)) { buf = ''; socket.write(`${c.append}\r\n`); return; }
      const answer = buf.match(new RegExp(`^a${n} (OK|NO|BAD).*\\r\\n`, 'm'));
      if (!answer) return;
      // the login line has the password, so it isn't printed
      if (answer[1] !== 'OK') { fail(`IMAP ${n === 0 ? 'login' : all[n]}: ${answer[0].trim()}`); return; }
      out.push(buf);
      next();
    });
  });
}
