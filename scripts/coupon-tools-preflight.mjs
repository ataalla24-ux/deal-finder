import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function inspectCouponTools(run = spawnSync, { includePdf = true, retryProbe = false } = {}) {
  const packages = new Set();
  const tools = {};
  function probe(tool, args) {
    const check = () => run(tool, args, { timeout: 3000, encoding: 'utf8', stdio: 'pipe' });
    const first = check();
    // A cold runner may time out on first shared-library load. Retry only
    // transient local process failures and never infer success from stdout.
    return retryProbe && ['ETIMEDOUT', 'EAGAIN', 'EINTR'].includes(first.error?.code) ? check() : first;
  }
  for (const [tool, args, pkg] of [
    ['ffmpeg', ['-version'], 'ffmpeg'], ['ffprobe', ['-version'], 'ffmpeg'], ['pdfimages', ['-v'], 'poppler-utils'],
    ['pdfinfo', ['-v'], 'poppler-utils'], ['pdftotext', ['-v'], 'poppler-utils'], ['pdftoppm', ['-v'], 'poppler-utils'],
    ['tesseract', ['--version'], 'tesseract-ocr'],
  ]) {
    if (!includePdf && pkg === 'poppler-utils') continue;
    tools[tool] = probe(tool, args).status === 0;
    if (!tools[tool]) packages.add(pkg);
  }
  const listing = tools.tesseract && probe('tesseract', ['--list-langs']);
  const langs = listing?.status === 0 ? [listing.stdout, listing.stderr].join('\n').split(/\r?\n/).map(s => s.trim()) : [];
  for (const lang of ['deu', 'eng']) if (!langs.includes(lang)) packages.add(`tesseract-ocr-${lang}`);
  return { available: packages.size === 0, packages: [...packages], tools };
}

// Exercise the actual pipeline on a synthetic, in-memory page. Neither an
// installed package nor a listed but unreadable language file proves readiness.
function samplePage() {
  const stream = 'BT /F1 30 Tf 20 85 Td (Wien Gratis Kaffee) Tj 0 -50 Td (Free Coffee) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 140] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let page = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const offset = page.length;
    page += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const size = objects.length + 1;
  return Buffer.from(page + `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${page.length}\n%%EOF\n`);
}

export function inspectCouponRuntime(run = spawnSync) {
  const inventory = inspectCouponTools(run, { retryProbe: true });
  if (!inventory.available) return { ...inventory, stage: 'packages' };
  let stage;
  const check = (tool, args, input, pattern) => {
    stage = tool;
    const { status, stdout } = run(tool, args, { input, stdio: 'pipe', timeout: 8000, maxBuffer: 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', OMP_THREAD_LIMIT: '1' } });
    if (status !== 0 || !stdout?.length || (pattern && !pattern.test(String(stdout)))) throw new Error(tool);
    return stdout;
  };
  try {
    const pdf = samplePage();
    check('pdfinfo', ['-'], pdf, /Pages:\s+1\b/);
    check('pdfimages', ['-list', '-'], pdf, /page\s+num/i);
    check('pdftotext', ['-', '-'], pdf, /Gratis Kaffee/);
    const png = check('pdftoppm', ['-png', '-singlefile', '-r', '144', '-'], pdf);
    check('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', 'pipe:0'], png, /720x280/);
    const gray = check('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vf', 'format=gray', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'], png);
    // Test separately. With deu+eng, one working language can hide the other's failure.
    for (const [lang, word] of [['deu', /Kaffee/i], ['eng', /Coffee/i]]) {
      check('tesseract', ['stdin', 'stdout', '-l', lang, '--psm', '6'], gray, word);
    }
    return { ...inventory, stage: 'ready' };
  } catch {
    return { ...inventory, available: false, stage };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const social = process.argv.some(arg => ['--instagram', '--social-media'].includes(arg));
  const result = social ? inspectCouponTools(spawnSync, { includePdf: false }) : inspectCouponRuntime();
  console.log(JSON.stringify(result));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT,
    `available=${result.available}\npackages=${result.packages.join(' ')}\n`);
  if (process.argv.includes('--require') && !result.available) process.exitCode = 1;
}
