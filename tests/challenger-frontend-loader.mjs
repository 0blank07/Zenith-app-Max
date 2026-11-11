import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import swc from 'next/dist/build/swc/index.js';

/**
 * Custom ESM loader hook for Challenger Milestone 3 Frontend Testing.
 * Transforms JSX in React components, mocks CSS modules, and mocks next/image & next/link.
 */
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'next/server') {
    return nextResolve('next/server.js', context);
  }
  if (specifier === 'next/image') {
    return nextResolve(new URL('./mocks/next-image.mjs', import.meta.url).href, context);
  }
  if (specifier === 'next/link') {
    return nextResolve(new URL('./mocks/next-link.mjs', import.meta.url).href, context);
  }
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    try {
      return await nextResolve(specifier, context);
    } catch (err) {
      if (err.code === 'ERR_MODULE_NOT_FOUND') {
        const extensions = ['.js', '.jsx', '.mjs', '.json'];
        for (const ext of extensions) {
          try {
            return await nextResolve(specifier + ext, context);
          } catch {
            // try next extension
          }
        }
      }
      throw err;
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {

  if (url.endsWith('.css') || url.includes('.module.css')) {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'const proxy = new Proxy({}, { get: (t, p) => String(p) }); export default proxy;'
    };
  }

  if (url.startsWith('file:') && (url.includes('/app/components/auth/') || url.includes('\\app\\components\\auth\\'))) {
    const filePath = fileURLToPath(url);
    const code = fs.readFileSync(filePath, 'utf8');
    const transformed = swc.transformSync(code, {
      jsc: {
        parser: {
          syntax: 'ecmascript',
          jsx: true
        },
        transform: {
          react: {
            runtime: 'automatic'
          }
        }
      }
    });

    return {
      format: 'module',
      shortCircuit: true,
      source: transformed.code
    };
  }

  return nextLoad(url, context);
}
