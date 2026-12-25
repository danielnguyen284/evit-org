import nodemailer from 'nodemailer';
import type { NextRequest } from 'next/server';

/**
 * Receives the website contact form and delivers it to two places in parallel:
 *   1. HubSpot (Forms API), so the visitor becomes a contact in the CRM.
 *   2. Email (SMTP), so the team is notified immediately.
 * The request succeeds when at least one channel accepted the message. If both
 * fail, or neither is configured, it returns an error so the visitor is never
 * told "sent" when nothing was delivered.
 *
 * Runtime configuration (server environment, never exposed to the browser):
 *   HUBSPOT_PORTAL_ID, HUBSPOT_FORM_GUID
 *   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS
 *   CONTACT_MAIL_TO (comma separated), CONTACT_MAIL_FROM (optional)
 */

type ChannelResult = { channel: 'hubspot' | 'email'; status: 'ok' | 'skipped' | 'failed' };

interface ContactInput {
  name: string;
  email: string;
  phone: string;
  message: string;
  pageUrl: string;
}

const MAX = { name: 100, email: 254, phone: 30, message: 5000, pageUrl: 500 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[0-9+()\-.\s]{5,30}$/;

// Basic per-IP rate limit, kept in memory (single server process).
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 5;
const hits = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [key, times] of hits) {
      if (times.every((t) => now - t >= WINDOW_MS)) hits.delete(key);
    }
  }
  return recent.length > MAX_REQUESTS;
}

function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return request.headers.get('x-real-ip') ?? 'unknown';
}

function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // Remove control characters and line breaks (prevents header injection)
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function multiLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseInput(body: unknown): ContactInput | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;
  const input: ContactInput = {
    name: oneLine(raw.name, MAX.name),
    email: oneLine(raw.email, MAX.email),
    phone: oneLine(raw.phone, MAX.phone),
    message: multiLine(raw.message, MAX.message),
    pageUrl: oneLine(raw.pageUrl, MAX.pageUrl),
  };
  if (!input.name || !input.message) return null;
  if (!EMAIL_RE.test(input.email)) return null;
  if (!PHONE_RE.test(input.phone)) return null;
  return input;
}

async function sendToHubSpot(input: ContactInput, hubspotUtk: string | undefined): Promise<ChannelResult> {
  const portalId = process.env.HUBSPOT_PORTAL_ID;
  const formGuid = process.env.HUBSPOT_FORM_GUID;
  if (!portalId || !formGuid) return { channel: 'hubspot', status: 'skipped' };

  try {
    const res = await fetch(
      `https://api.hsforms.com/submissions/v3/integration/submit/${encodeURIComponent(portalId)}/${encodeURIComponent(formGuid)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: [
            { name: 'firstname', value: input.name },
            { name: 'email', value: input.email },
            { name: 'phone', value: input.phone },
            { name: 'message', value: input.message },
          ],
          context: {
            pageUri: input.pageUrl || undefined,
            pageName: 'EVIT website contact form',
            ...(hubspotUtk ? { hutk: hubspotUtk } : {}),
          },
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      console.error(`[contact] HubSpot rejected the submission: HTTP ${res.status} ${detail}`);
      return { channel: 'hubspot', status: 'failed' };
    }
    return { channel: 'hubspot', status: 'ok' };
  } catch (error) {
    console.error('[contact] HubSpot request failed:', error instanceof Error ? error.message : error);
    return { channel: 'hubspot', status: 'failed' };
  }
}

async function sendEmail(input: ContactInput): Promise<ChannelResult> {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const to = (process.env.CONTACT_MAIL_TO ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean);
  if (!host || !user || !pass || to.length === 0) return { channel: 'email', status: 'skipped' };

  const port = Number(process.env.SMTP_PORT ?? 465);
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
  const from = process.env.CONTACT_MAIL_FROM || user;

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });

    const text = [
      'New enquiry from the EVIT website contact form',
      '',
      `Name: ${input.name}`,
      `Email: ${input.email}`,
      `Phone: ${input.phone}`,
      input.pageUrl ? `Page: ${input.pageUrl}` : '',
      '',
      'Message:',
      input.message,
    ]
      .filter((line, index, all) => !(line === '' && all[index - 1] === ''))
      .join('\n');

    const html = `
      <h2>New enquiry from the EVIT website contact form</h2>
      <table cellpadding="6" style="border-collapse:collapse">
        <tr><td><strong>Name</strong></td><td>${escapeHtml(input.name)}</td></tr>
        <tr><td><strong>Email</strong></td><td><a href="mailto:${escapeHtml(input.email)}">${escapeHtml(input.email)}</a></td></tr>
        <tr><td><strong>Phone</strong></td><td>${escapeHtml(input.phone)}</td></tr>
        ${input.pageUrl ? `<tr><td><strong>Page</strong></td><td>${escapeHtml(input.pageUrl)}</td></tr>` : ''}
      </table>
      <h3>Message</h3>
      <p style="white-space:pre-wrap">${escapeHtml(input.message)}</p>`;

    await transporter.sendMail({
      from,
      to,
      replyTo: input.email,
      subject: `New website enquiry from ${input.name}`,
      text,
      html,
    });
    return { channel: 'email', status: 'ok' };
  } catch (error) {
    console.error('[contact] Email delivery failed:', error instanceof Error ? error.message : error);
    return { channel: 'email', status: 'failed' };
  }
}

export async function POST(request: NextRequest) {
  // JSON only. A cross-site form post cannot send this content type without CORS.
  if (!request.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    return Response.json({ error: 'unsupported_media_type' }, { status: 415 });
  }

  if (isRateLimited(clientIp(request))) {
    return Response.json({ error: 'too_many_requests' }, { status: 429 });
  }

  const body = await request.json().catch(() => null);

  // Honeypot: real visitors never see or fill this field. Pretend success to bots.
  if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).website === 'string'
      && (body as Record<string, unknown>).website !== '') {
    return Response.json({ ok: true });
  }

  const input = parseInput(body);
  if (!input) {
    return Response.json({ error: 'invalid_input' }, { status: 400 });
  }

  const results = await Promise.all([
    sendToHubSpot(input, request.cookies.get('hubspotutk')?.value),
    sendEmail(input),
  ]);

  const delivered = results.filter((r) => r.status === 'ok');
  if (delivered.length > 0) {
    const failed = results.filter((r) => r.status === 'failed');
    if (failed.length > 0) {
      console.warn(`[contact] Delivered via ${delivered.map((r) => r.channel).join(', ')} but failed on ${failed.map((r) => r.channel).join(', ')}`);
    }
    return Response.json({ ok: true });
  }

  if (results.every((r) => r.status === 'skipped')) {
    console.error('[contact] No delivery channel is configured (HubSpot and SMTP settings are both missing).');
    return Response.json({ error: 'not_configured' }, { status: 503 });
  }

  return Response.json({ error: 'delivery_failed' }, { status: 502 });
}
