import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIST = join(ROOT, 'dist');
const CHECK_MODE = process.argv.includes('--check');
const MAX_APP_HTML_BYTES = 10 * 1024 * 1024;

function writeOrCheck(filePath, content) {
  if (CHECK_MODE) {
    if (!existsSync(filePath)) {
      throw new Error(`Missing built artifact: ${filePath}`);
    }
    const existing = readFileSync(filePath, 'utf8');
    if (existing !== content) {
      throw new Error(`Out-of-date built artifact (run npm run build): ${filePath}`);
    }
    return;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

async function buildBundle() {
  const serverRes = await esbuild.build({
    entryPoints: [join(ROOT, 'src', 'server', 'index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    write: false,
    legalComments: 'none',
  });
  const serverCode = serverRes.outputFiles[0].text;
  writeOrCheck(join(DIST, 'mcp-server.mjs'), serverCode);

  const cliRes = await esbuild.build({
    entryPoints: [join(ROOT, 'src', 'cli', 'statusline.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    write: false,
    legalComments: 'none',
  });
  const cliCode = cliRes.outputFiles[0].text;
  writeOrCheck(join(DIST, 'cli-statusline.mjs'), cliCode);

  const uiJsRes = await esbuild.build({
    entryPoints: [join(ROOT, 'src', 'ui', 'app.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: true,
    write: false,
    legalComments: 'none',
  });
  const uiJs = uiJsRes.outputFiles[0].text;

  const uiCssRes = await esbuild.build({
    entryPoints: [join(ROOT, 'src', 'ui', 'styles.css')],
    bundle: true,
    minify: true,
    write: false,
  });
  const uiCss = uiCssRes.outputFiles[0].text;

  const safeJs = uiJs.replace(/<\/script>/gi, '<\\/script>');
  const safeCss = uiCss.replace(/<\/style>/gi, '<\\/style>');
  const appHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>AGY Usage Monitor</title>
<style>${safeCss}</style>
</head>
<body>
<div id="app"></div>
<script>${safeJs}</script>
</body>
</html>
`;

  const htmlBytes = Buffer.byteLength(appHtml, 'utf8');
  if (htmlBytes === 0 || htmlBytes >= MAX_APP_HTML_BYTES) {
    throw new Error(`Invalid app.html size: ${htmlBytes} bytes`);
  }

  writeOrCheck(join(DIST, 'app.html'), appHtml);
  process.stdout.write(
    `${CHECK_MODE ? 'Verified' : 'Built'} dist artifacts: mcp-server.mjs (${serverCode.length} B), cli-statusline.mjs (${cliCode.length} B), app.html (${htmlBytes} B)\n`
  );
}

buildBundle().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
