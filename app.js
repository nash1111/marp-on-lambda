import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MARP_BIN = resolve(MODULE_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'marp.cmd' : 'marp');
const MARP_BIN = process.env.MARP_BIN || DEFAULT_MARP_BIN;

function normaliseHeader(headers = {}, key) {
  if (!headers) return undefined;
  const lowerKey = key.toLowerCase();
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === lowerKey) {
      return value;
    }
  }
  return undefined;
}

function decodeBody(body, isBase64Encoded) {
  if (!body) return '';
  return isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
}

function extractMarkdown(event = {}) {
  const { body, isBase64Encoded, headers } = event;
  if (!body) {
    throw Object.assign(new Error('Request body is required'), { statusCode: 400 });
  }

  const raw = decodeBody(body, Boolean(isBase64Encoded));
  const contentType = normaliseHeader(headers, 'content-type') || 'text/markdown';

  if (contentType.includes('application/json')) {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (error) {
      throw Object.assign(new Error('Body is not valid JSON'), { statusCode: 400, cause: error });
    }
    const markdown = payload?.markdown;
    if (typeof markdown !== 'string') {
      throw Object.assign(new Error('JSON payload must contain a "markdown" field'), { statusCode: 400 });
    }
    return markdown;
  }

  return raw;
}

function runMarp(inputPath, outputPath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const args = ['--pptx', '--pptx-editable', inputPath, '-o', outputPath];
    const child = spawn(MARP_BIN, args, { stdio: ['ignore', 'inherit', 'pipe'] });
    let stderr = '';

    child.stderr?.on('data', chunk => {
      stderr += chunk.toString();
    });

    child.once('error', rejectPromise);
    child.once('close', code => {
      if (code === 0) {
        resolvePromise();
      } else {
        const error = new Error(`Marp CLI exited with code ${code}. ${stderr.trim()}`.trim());
        rejectPromise(error);
      }
    });
  });
}

export async function handler(event) {
  const requestId = event?.requestContext?.requestId || randomUUID();
  const inputPath = join(tmpdir(), `marp-${requestId}.md`);
  const outputPath = join(tmpdir(), `marp-${requestId}.pptx`);

  try {
    const markdown = extractMarkdown(event);
    await fs.writeFile(inputPath, markdown, 'utf8');
    await runMarp(inputPath, outputPath);
    const pptx = await fs.readFile(outputPath);

    return {
      statusCode: 200,
      headers: {
        'content-type': PPTX_MIME,
        'content-disposition': 'attachment; filename="slides.pptx"'
      },
      body: pptx.toString('base64'),
      isBase64Encoded: true
    };
  } catch (error) {
    console.error('Conversion failed', error);
    const statusCode = error?.statusCode || 500;
    return {
      statusCode,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: 'Failed to convert Markdown to PPTX',
        error: error?.message || 'Unknown error'
      })
    };
  } finally {
    await Promise.allSettled([
      fs.rm(inputPath, { force: true }),
      fs.rm(outputPath, { force: true })
    ]);
  }
}

if (import.meta.main) {
  const markdown = `# Hello\n\nThis deck was rendered by Marp.\n`;
  const response = await handler({
    body: markdown,
    isBase64Encoded: false,
    headers: { 'content-type': 'text/markdown' },
    requestContext: { requestId: randomUUID() }
  });
  console.info(JSON.stringify(response, null, 2));
}
